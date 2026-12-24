import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clearAuthSession, saveAuthSession } from "../utils/authSession.js";
import { executePermissionRefresh } from "../utils/authRefresh.js";

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function makeJwt({ tenantId = "tenant_acme", expOffsetSeconds = 3600 } = {}) {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const payload = btoa(
    JSON.stringify({
      sub: "user_1",
      tenantId,
      exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
    })
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${header}.${payload}.sig`;
}

function createHarness({ tenantId = "tenant_acme", token = makeJwt({ tenantId }), user = null } = {}) {
  const storage = createStorage();
  if (token) {
    saveAuthSession(user, token, tenantId, storage);
  }

  let currentUser = user;
  let authError = null;
  const authOperationRef = { current: 1 };
  const currentTenantRef = { current: tenantId };
  const refreshSeqRef = { current: 0 };
  const refreshAbortRef = { current: null };
  const isMountedRef = { current: true };

  const simulateLogout = () => {
    authOperationRef.current += 1;
    refreshSeqRef.current += 1;
    refreshAbortRef.current?.abort();
    clearAuthSession(storage);
    currentUser = null;
    authError = null;
  };

  const simulateNewLogin = ({ nextUser, nextToken, nextTenantId = tenantId }) => {
    authOperationRef.current += 1;
    refreshSeqRef.current += 1;
    refreshAbortRef.current?.abort();
    currentTenantRef.current = nextTenantId;
    saveAuthSession(nextUser, nextToken, nextTenantId, storage);
    currentUser = nextUser;
    authError = null;
  };

  const runRefresh = (getCurrentUser) =>
    executePermissionRefresh({
      tenantId: currentTenantRef.current,
      tenantLoading: false,
      getCurrentUser,
      storage,
      authOperationRef,
      currentTenantRef,
      refreshSeqRef,
      refreshAbortRef,
      isMountedRef,
      setUser: (value) => {
        currentUser = value;
      },
      setAuthError: (value) => {
        authError = value;
      },
    });

  return {
    storage,
    refreshAbortRef,
    getState: () => ({ currentUser, authError }),
    simulateLogout,
    simulateNewLogin,
    runRefresh,
  };
}

describe("AuthProvider permission refresh race condition protection", () => {
  it("normal permission refresh succeeds and updates user state + sessionStorage", async () => {
    const initialUser = { id: "u1", email: "a@acme.com", role: "viewer", permissions: ["dashboard.view"] };
    const updatedUser = {
      id: "u1",
      email: "a@acme.com",
      tenantId: "tenant_acme",
      role: "manager",
      permissions: ["dashboard.view", "users.view"],
    };
    const harness = createHarness({ user: initialUser });

    const result = await harness.runRefresh(async ({ signal }) => {
      assert.equal(signal.aborted, false);
      return { data: { user: updatedUser } };
    });

    assert.deepEqual(result, updatedUser);
    assert.deepEqual(harness.getState().currentUser, updatedUser);
    assert.equal(harness.getState().authError, null);
    assert.deepEqual(JSON.parse(harness.storage.getItem("user")), updatedUser);
  });

  it("aborts in-flight refresh on logout while /api/auth/me is pending", async () => {
    const user = { id: "u1", email: "a@acme.com", permissions: ["roles.view"] };
    const harness = createHarness({ user });
    let capturedSignal = null;
    let resolveFetch;

    const pending = harness.runRefresh(
      ({ signal }) =>
        new Promise((resolve) => {
          capturedSignal = signal;
          resolveFetch = resolve;
        })
    );

    assert.equal(capturedSignal.aborted, false);
    harness.simulateLogout();
    assert.equal(capturedSignal.aborted, true);

    // Even if underlying HTTP client resolves later despite abort, stale state must remain cleared.
    resolveFetch({ data: { user: { ...user, tenantId: "tenant_acme" } } });
    const result = await pending;

    assert.equal(result, null);
    assert.equal(harness.getState().currentUser, null);
    assert.equal(harness.storage.getItem("accessToken"), null);
    assert.equal(harness.storage.getItem("user"), null);
  });

  it("ignores stale response arriving after logout without restoring stale user", async () => {
    const staleUser = { id: "u1", tenantId: "tenant_acme", permissions: ["roles.view", "users.invite"] };
    const harness = createHarness({ user: staleUser });
    let resolveFetch;

    const pending = harness.runRefresh(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    harness.simulateLogout();
    resolveFetch({ data: { user: staleUser } });
    const outcome = await pending;

    assert.equal(outcome, null);
    assert.equal(harness.getState().currentUser, null);
    assert.equal(harness.storage.getItem("accessToken"), null);
    assert.equal(harness.storage.getItem("user"), null);
  });

  it("prevents old refresh response from overwriting a newer login session", async () => {
    const oldAdmin = { id: "u_admin", tenantId: "tenant_acme", role: "admin", permissions: ["roles.delete"] };
    const newViewer = { id: "u_viewer", tenantId: "tenant_acme", role: "viewer", permissions: ["dashboard.view"] };
    const oldToken = makeJwt({ tenantId: "tenant_acme" });
    const newToken = `${makeJwt({ tenantId: "tenant_acme" })}2`;

    const harness = createHarness({ user: oldAdmin, token: oldToken });
    let resolveOldRefresh;

    const oldRefreshPromise = harness.runRefresh(
      () =>
        new Promise((resolve) => {
          resolveOldRefresh = resolve;
        })
    );

    // New user logs in while old refresh is still pending
    harness.simulateNewLogin({ nextUser: newViewer, nextToken: newToken });

    // Old refresh finally responds with Admin privileges
    resolveOldRefresh({ data: { user: oldAdmin } });
    const oldResult = await oldRefreshPromise;

    assert.equal(oldResult, null);
    assert.deepEqual(harness.getState().currentUser, newViewer);
    assert.equal(harness.storage.getItem("accessToken"), newToken);
    assert.deepEqual(JSON.parse(harness.storage.getItem("user")), newViewer);
  });

  it("does not restore stale permissions on network failure (active or logged-out)", async () => {
    const initialUser = { id: "u1", tenantId: "tenant_acme", permissions: ["dashboard.view"] };
    const harness = createHarness({ user: initialUser });

    // Simulate pre-existing stale cache being manually replaced in storage vs in-memory user
    harness.storage.setItem("user", JSON.stringify({ id: "u1", permissions: ["stale.admin"] }));

    await assert.rejects(
      () =>
        harness.runRefresh(async () => {
          const err = new Error("Network Error");
          err.code = "ERR_NETWORK";
          throw err;
        }),
      /Network Error/
    );

    assert.equal(harness.getState().authError, "PERMISSION_REFRESH_FAILED");
    assert.deepEqual(harness.getState().currentUser, initialUser);

    // Post-logout network error must also not mutate cleared session or set error
    let rejectLate;
    const harness2 = createHarness({ user: initialUser });
    const latePending = harness2.runRefresh(
      () =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        })
    );
    harness2.simulateLogout();
    const err = new Error("Network Error");
    err.code = "ERR_NETWORK";
    rejectLate(err);

    const lateRes = await latePending;
    assert.equal(lateRes, null);
    assert.equal(harness2.getState().currentUser, null);
    assert.equal(harness2.getState().authError, null);
    assert.equal(harness2.storage.getItem("accessToken"), null);
  });

  it("clears session and sets SESSION_INVALID on 401 and FORBIDDEN on 403", async () => {
    const harness401 = createHarness({ user: { id: "u1", permissions: ["roles.view"] } });
    await assert.rejects(() =>
      harness401.runRefresh(async () => {
        const err = new Error("Unauthorized");
        err.response = { status: 401, data: { code: "INVALID_TOKEN" } };
        throw err;
      })
    );
    assert.equal(harness401.getState().currentUser, null);
    assert.equal(harness401.getState().authError, "SESSION_INVALID");
    assert.equal(harness401.storage.getItem("accessToken"), null);

    const harness403 = createHarness({ user: { id: "u1", permissions: ["roles.view"] } });
    await assert.rejects(() =>
      harness403.runRefresh(async () => {
        const err = new Error("Forbidden");
        err.response = { status: 403, data: { code: "FORBIDDEN" } };
        throw err;
      })
    );
    assert.equal(harness403.getState().currentUser, null);
    assert.equal(harness403.getState().authError, "FORBIDDEN");
    assert.equal(harness403.storage.getItem("accessToken"), null);
  });

  it("executes exactly one request per refresh and aborts overlapping calls without looping", async () => {
    const harness = createHarness({ user: { id: "u1", permissions: [] } });
    let requestCount = 0;
    let resolveFirst;
    let firstSignal;

    const first = harness.runRefresh(
      ({ signal }) =>
        new Promise((resolve) => {
          requestCount += 1;
          firstSignal = signal;
          resolveFirst = resolve;
        })
    );

    const second = harness.runRefresh(async ({ signal }) => {
      requestCount += 1;
      assert.equal(signal.aborted, false);
      return {
        data: {
          user: { id: "u1", tenantId: "tenant_acme", permissions: ["dashboard.view"] },
        },
      };
    });

    assert.equal(firstSignal.aborted, true);
    resolveFirst({
      data: {
        user: { id: "u1", tenantId: "tenant_acme", permissions: ["stale.first"] },
      },
    });

    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(requestCount, 2);
    assert.equal(firstResult, null);
    assert.deepEqual(secondResult.permissions, ["dashboard.view"]);
    assert.deepEqual(harness.getState().currentUser.permissions, ["dashboard.view"]);
  });
});
