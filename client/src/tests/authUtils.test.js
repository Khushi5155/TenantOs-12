import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUser, getErrorCode, isTenantSessionMatch, getAuthFailureState } from "../utils/authUtils.js";

test("login response normalizes user and role", () => {
  const result = normalizeUser({ data: { user: { id: "u1", name: "Admin", role: "admin" }, accessToken: "token" } });
  assert.equal(result.id, "u1");
  assert.equal(result.role, "admin");
  assert.deepEqual(result.permissions, []);
});

test("/auth/me response restores user and permissions", () => {
  const result = normalizeUser({ data: { user: { id: "u1", tenantId: "tenant_acme", role: "admin", permissions: ["users.read"] } } });
  assert.equal(result.tenantId, "tenant_acme");
  assert.deepEqual(result.permissions, ["users.read"]);
});

test("tenant switching rejects a previous tenant session", () => {
  assert.equal(isTenantSessionMatch("tenant_acme", "tenant_acme", "tenant_globex"), false);
  assert.equal(isTenantSessionMatch("tenant_acme", "tenant_acme", "tenant_acme"), true);
});

test("tenant session rejects mismatched token claims", () => {
  assert.equal(isTenantSessionMatch("tenant_acme", "tenant_globex", "tenant_acme"), false);
});

test("permission refresh failure invalidates stale permissions on 403", () => {
  assert.equal(getAuthFailureState(403, ""), "FORBIDDEN");
  assert.equal(getAuthFailureState(500, ""), "PERMISSION_REFRESH_FAILED");
});

test("failed authentication maps 401 and tenant mismatch correctly", () => {
  assert.equal(getAuthFailureState(401, ""), "SESSION_INVALID");
  assert.equal(getAuthFailureState(500, "TENANT_MISMATCH"), "TENANT_MISMATCH");
});

test("API error codes are normalized", () => {
  assert.equal(getErrorCode({ response: { data: { code: "tenant_mismatch" } } }), "TENANT_MISMATCH");
});
