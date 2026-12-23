import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearAuthSession,
  isSessionForTenant,
  saveAuthSession,
} from "../utils/authSession.js";

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));

  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

describe("Authentication session utilities", () => {
  it("saves user, token and tenant ID", () => {
    const storage = createStorage();
    const user = { id: "user-1", email: "admin@acme.com" };

    saveAuthSession(user, "acme-token", "tenant_acme", storage);

    assert.deepEqual(JSON.parse(storage.getItem("user")), user);
    assert.equal(storage.getItem("accessToken"), "acme-token");
    assert.equal(storage.getItem("tenantId"), "tenant_acme");
  });

  it("accepts only the matching tenant session", () => {
    const storage = createStorage({
      accessToken: "acme-token",
      tenantId: "tenant_acme",
    });

    assert.equal(isSessionForTenant("tenant_acme", storage), true);
    assert.equal(isSessionForTenant("tenant_globex", storage), false);
  });

  it("rejects missing token or tenant ID", () => {
    assert.equal(isSessionForTenant("tenant_acme", createStorage()), false);

    assert.equal(
      isSessionForTenant(
        "tenant_acme",
        createStorage({ tenantId: "tenant_acme" })
      ),
      false
    );

    assert.equal(
      isSessionForTenant(
        "tenant_acme",
        createStorage({ accessToken: "token" })
      ),
      false
    );
  });

  it("clears all authentication session keys", () => {
    const storage = createStorage({
      user: '{"id":"user-1"}',
      accessToken: "secret-token",
      tenantId: "tenant_acme",
    });

    clearAuthSession(storage);

    assert.equal(storage.getItem("user"), null);
    assert.equal(storage.getItem("accessToken"), null);
    assert.equal(storage.getItem("tenantId"), null);
  });
});
