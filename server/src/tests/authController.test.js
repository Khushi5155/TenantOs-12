const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
    resolveCurrentUserRole
} = require("../controllers/auth.controller");

const createRoleModel = (role) => {
    const calls = [];

    return {
        calls,
        findOne(query) {
            calls.push(query);

            return {
                select(fields) {
                    assert.equal(fields, "name slug permissions");
                    return Promise.resolve(role);
                }
            };
        }
    };
};

test("resolves an explicitly assigned active role by roleId", async () => {
    const role = {
        _id: "role123",
        slug: "custom-role",
        permissions: ["projects.view"]
    };
    const Role = createRoleModel(role);

    const result = await resolveCurrentUserRole({
        Role,
        user: { roleId: "role123", role: "viewer" }
    });

    assert.equal(result, role);
    assert.deepEqual(Role.calls, [{
        _id: "role123",
        status: "active"
    }]);
});

test("resolves legacy system roles by normalized slug", async () => {
    const role = {
        slug: "manager",
        permissions: ["projects.view"]
    };
    const Role = createRoleModel(role);

    const result = await resolveCurrentUserRole({
        Role,
        user: { role: " Manager " }
    });

    assert.equal(result, role);
    assert.deepEqual(Role.calls, [{
        slug: "manager",
        status: "active"
    }]);
});

test("does not resolve custom roles by their legacy role name", async () => {
    const Role = createRoleModel(null);

    const result = await resolveCurrentUserRole({
        Role,
        user: { role: "custom-admin" }
    });

    assert.equal(result, null);
    assert.equal(Role.calls.length, 0);
});

test("does not fall back to legacy role when roleId exists", async () => {
    const Role = createRoleModel(null);

    const result = await resolveCurrentUserRole({
        Role,
        user: { roleId: "missing-role", role: "admin" }
    });

    assert.equal(result, null);
    assert.deepEqual(Role.calls, [{
        _id: "missing-role",
        status: "active"
    }]);
});

test("does not resolve unknown legacy roles", async () => {
    const Role = createRoleModel(null);

    const result = await resolveCurrentUserRole({
        Role,
        user: { role: "superuser" }
    });

    assert.equal(result, null);
    assert.equal(Role.calls.length, 0);
});
