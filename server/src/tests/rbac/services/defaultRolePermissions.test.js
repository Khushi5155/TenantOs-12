const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
    DEFAULT_ROLE_DEFINITIONS,
    getDefaultRolePermissions,
    getDefaultCustomRolePermissions
} = require("../../../constants/defaultRolePermissions");

const {
    VALID_PERMISSION_KEYS
} = require("../../../constants/permissions");

test("Admin receives the complete permission catalogue", () => {
    assert.deepEqual(
        getDefaultRolePermissions("admin"),
        VALID_PERMISSION_KEYS
    );

    assert.equal(
        getDefaultRolePermissions("admin").length,
        20
    );
});

test("Manager receives only the configured management permissions", () => {
    assert.deepEqual(
        getDefaultRolePermissions("manager"),
        [
            "dashboard.view",
            "users.view",
            "projects.view",
            "projects.create",
            "projects.update",
            "settings.view"
        ]
    );

    assert.equal(
        getDefaultRolePermissions("manager").includes("billing.view"),
        false
    );

    assert.equal(
        getDefaultRolePermissions("manager").includes("roles.delete"),
        false
    );
});

test("Viewer receives read-only dashboard, project and member permissions", () => {
    assert.deepEqual(
        getDefaultRolePermissions("viewer"),
        [
            "dashboard.view",
            "projects.view",
            "users.view"
        ]
    );

    assert.equal(
        getDefaultRolePermissions("viewer").some(
            permission => /\.(create|update|delete|invite|remove|manage)$/.test(permission)
        ),
        false
    );
});

test("Custom roles do not inherit system role permissions", () => {
    assert.deepEqual(
        getDefaultCustomRolePermissions(),
        []
    );

    assert.equal(
        getDefaultRolePermissions("custom-manager"),
        null
    );
});

test("System role definitions are immutable", () => {
    assert.equal(
        Object.isFrozen(DEFAULT_ROLE_DEFINITIONS),
        true
    );

    assert.equal(
        Object.isFrozen(DEFAULT_ROLE_DEFINITIONS.admin.permissions),
        true
    );
});
