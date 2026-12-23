import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  acceptInvitation,
  assignUserRole,
  createInvitation,
  createRole,
  deleteRole,
  extractRbacError,
  getFeatures,
  getInvitations,
  getPermissions,
  getRoles,
  getUsers,
  revokeInvitation,
  updateFeature,
  updateRole,
} from "../services/rbacService.js";

function createMockClient() {
  const calls = [];
  const client = {
    async get(url, config) {
      calls.push({ method: "GET", url, config });
      return { data: { success: true, data: {} } };
    },
    async post(url, body) {
      calls.push({ method: "POST", url, body });
      return { data: { success: true, data: {} } };
    },
    async patch(url, body) {
      calls.push({ method: "PATCH", url, body });
      return { data: { success: true, data: {} } };
    },
    async delete(url) {
      calls.push({ method: "DELETE", url });
      return { data: { success: true, data: {} } };
    },
  };
  return { client, calls };
}

describe("Phase 8 Frontend RBAC API service & error handling", () => {
  it("dispatches correct RBAC endpoints, methods, and payloads", async () => {
    const { client, calls } = createMockClient();

    await getPermissions(client);
    await getRoles({ limit: 50 }, client);
    await createRole({ name: "Support", permissions: ["dashboard.view"] }, client);
    await updateRole("r1", { description: "Updated" }, client);
    await deleteRole("r1", client);
    await getUsers({ page: 2, search: "alex" }, client);
    await assignUserRole("u1", "r2", client);
    await getInvitations({ limit: 20 }, client);
    await createInvitation({ email: "a@acme.com", roleId: "r2" }, client);
    await revokeInvitation("inv1", client);
    await acceptInvitation({ token: "tok", email: "a@acme.com", name: "Alex", password: "Password123!" }, client);
    await getFeatures(client);
    await updateFeature("custom_roles", false, client);

    assert.equal(calls.length, 13);
    assert.deepEqual(calls[0], { method: "GET", url: "/permissions", config: undefined });
    assert.deepEqual(calls[1], { method: "GET", url: "/roles", config: { params: { limit: 50 } } });
    assert.deepEqual(calls[2], { method: "POST", url: "/roles", body: { name: "Support", permissions: ["dashboard.view"] } });
    assert.deepEqual(calls[3], { method: "PATCH", url: "/roles/r1", body: { description: "Updated" } });
    assert.deepEqual(calls[4], { method: "DELETE", url: "/roles/r1" });
    assert.deepEqual(calls[5], { method: "GET", url: "/users", config: { params: { page: 2, search: "alex" } } });
    assert.deepEqual(calls[6], { method: "PATCH", url: "/users/u1/role", body: { roleId: "r2" } });
    assert.deepEqual(calls[7], { method: "GET", url: "/invitations", config: { params: { limit: 20 } } });
    assert.deepEqual(calls[8], { method: "POST", url: "/invitations", body: { email: "a@acme.com", roleId: "r2" } });
    assert.deepEqual(calls[9], { method: "DELETE", url: "/invitations/inv1" });
    assert.equal(calls[10].url, "/invitations/accept");
    assert.deepEqual(calls[11], { method: "GET", url: "/features", config: undefined });
    assert.deepEqual(calls[12], { method: "PATCH", url: "/features/custom_roles", body: { enabled: false } });
  });

  it("maps 401, 403, conflict codes, and network failures safely", () => {
    const unauth = extractRbacError({ response: { status: 401, data: { code: "INVALID_TOKEN" } } });
    assert.equal(unauth.isUnauthorized, true);
    assert.equal(unauth.isForbidden, false);

    const disabled = extractRbacError({ response: { status: 403, data: { code: "FEATURE_DISABLED" } } });
    assert.equal(disabled.isForbidden, true);
    assert.match(disabled.message, /disabled/i);

    const lastAdmin = extractRbacError({ response: { status: 409, data: { code: "LAST_ADMIN_PROTECTED" } } });
    assert.equal(lastAdmin.code, "LAST_ADMIN_PROTECTED");
    assert.match(lastAdmin.message, /active Admin/i);

    const network = extractRbacError({ code: "ERR_NETWORK" });
    assert.match(network.message, /connect/i);
  });
});
