const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
    PERMISSIONS,
    PERMISSION_CATALOGUE,
    PERMISSION_BY_KEY,
    VALID_PERMISSION_KEYS,
    isValidPermission,
    validatePermissionArray,
    assertValidPermissions,
    getPermissionMetadata
} = require("../constants/permissions");
const {
    SYSTEM_ROLES,
    DEFAULT_ROLE_DEFINITIONS,
    DEFAULT_ROLE_PERMISSIONS,
    DEFAULT_ROLE_LIST,
    isSystemRoleKey,
    getDefaultRoleDefinition,
    getDefaultRolePermissions,
    getDefaultCustomRolePermissions
} = require("../constants/defaultRolePermissions");
const { seedDefaultRoles } = require("../services/defaultRoleSeeder");

const EXPECTED_KEYS = [
    "dashboard.view",
    "users.view",
    "users.invite",
    "users.update",
    "users.remove",
    "roles.view",
    "roles.create",
    "roles.update",
    "roles.delete",
    "roles.assign",
    "projects.view",
    "projects.create",
    "projects.update",
    "projects.delete",
    "billing.view",
    "billing.manage",
    "settings.view",
    "settings.update",
    "features.view",
    "features.manage"
];

describe("Week 3 Phase 2: Centralized Permission Catalogue & Default Role Mapping (Unit Tests)", () => {
    describe("Permission catalogue structure & immutability", () => {
        it("1-3: defines all 20 unique permission keys with valid modules and descriptions", () => {
            assert.equal(PERMISSION_CATALOGUE.length, 20);
            assert.equal(VALID_PERMISSION_KEYS.length, 20);
            assert.deepEqual(VALID_PERMISSION_KEYS, EXPECTED_KEYS);

            const unique = new Set(VALID_PERMISSION_KEYS);
            assert.equal(unique.size, VALID_PERMISSION_KEYS.length);

            for (const entry of PERMISSION_CATALOGUE) {
                assert.match(entry.key, /^[a-z]+\.[a-z]+$/);
                assert.equal(entry.key, entry.key.toLowerCase());
                assert.equal(typeof entry.module, "string");
                assert.ok(entry.module.trim().length > 0);
                assert.equal(typeof entry.description, "string");
                assert.ok(entry.description.trim().length > 0);
                assert.deepEqual(getPermissionMetadata(entry.key), entry);
                assert.deepEqual(PERMISSION_BY_KEY[entry.key], entry);
            }
        });

        it("4-5: freezes outer and nested catalogue objects cleanly", () => {
            assert.equal(Object.isFrozen(PERMISSIONS), true);
            assert.equal(Object.isFrozen(PERMISSION_CATALOGUE), true);
            assert.equal(Object.isFrozen(PERMISSION_BY_KEY), true);
            assert.equal(Object.isFrozen(VALID_PERMISSION_KEYS), true);

            for (const entry of PERMISSION_CATALOGUE) {
                assert.equal(Object.isFrozen(entry), true);
            }

            assert.throws(() => {
                "use strict";
                PERMISSION_CATALOGUE.push({ key: "hack.test", module: "Hack", description: "Mutate" });
            });
            assert.throws(() => {
                "use strict";
                PERMISSION_CATALOGUE[0].description = "Tampered";
            });
            assert.throws(() => {
                "use strict";
                VALID_PERMISSION_KEYS[0] = "evil.key";
            });
            assert.equal(PERMISSION_CATALOGUE[0].key, "dashboard.view");
        });

        it("6-11: validates keys strictly and rejects unknown, empty, non-string, malformed, and duplicate values", () => {
            for (const key of EXPECTED_KEYS) {
                assert.equal(isValidPermission(key), true);
            }

            const invalidInputs = [
                "unknown.permission",
                "dashboard.delete",
                "users:view",
                "dashboard.view ",
                " dashboard.view",
                "DASHBOARD.VIEW",
                "*",
                "users.*",
                "",
                "   ",
                null,
                undefined,
                123,
                true,
                {},
                []
            ];

            for (const invalid of invalidInputs) {
                assert.equal(isValidPermission(invalid), false, `Expected invalid for ${String(invalid)}`);
            }

            assert.equal(validatePermissionArray("dashboard.view").valid, false);
            assert.equal(validatePermissionArray(null).valid, false);
            assert.equal(validatePermissionArray([]).valid, false);

            const unknownArrayResult = validatePermissionArray(["dashboard.view", "nonexistent.key"]);
            assert.equal(unknownArrayResult.valid, false);
            assert.deepEqual(unknownArrayResult.invalidKeys, ["nonexistent.key"]);

            const duplicateResult = validatePermissionArray(["dashboard.view", "dashboard.view"]);
            assert.equal(duplicateResult.valid, false);
            assert.deepEqual(duplicateResult.duplicateKeys, ["dashboard.view"]);

            assert.throws(
                () => assertValidPermissions(["dashboard.view", "unknown.key"]),
                { statusCode: 400, code: "INVALID_PERMISSION" }
            );

            const validResult = validatePermissionArray(["dashboard.view", "users.view"]);
            assert.equal(validResult.valid, true);
            assert.deepEqual(validResult.permissions, ["dashboard.view", "users.view"]);
            assert.equal(getPermissionMetadata("unknown.key"), null);
        });
    });

    describe("Default role mappings", () => {
        it("12-18: assigns exact approved permissions to Admin, Manager, and Viewer", () => {
            assert.equal(DEFAULT_ROLE_LIST.length, 3);
            assert.equal(isSystemRoleKey("ADMIN"), true);
            assert.equal(isSystemRoleKey("manager"), true);
            assert.equal(isSystemRoleKey("viewer"), true);
            assert.equal(isSystemRoleKey("custom_role"), false);

            // Admin receives all 20 catalogue permissions without wildcards
            assert.deepEqual(DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.ADMIN], EXPECTED_KEYS);
            assert.equal(DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.ADMIN].includes("*"), false);

            // Manager exact initial permissions
            const expectedManager = [
                "dashboard.view",
                "users.view",
                "projects.view",
                "projects.create",
                "projects.update",
                "settings.view"
            ];
            assert.deepEqual(DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.MANAGER], expectedManager);
            for (const forbidden of [
                "roles.create",
                "roles.update",
                "roles.delete",
                "roles.assign",
                "users.invite",
                "users.remove",
                "billing.manage"
            ]) {
                assert.equal(
                    DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.MANAGER].includes(forbidden),
                    false,
                    `Manager must not receive ${forbidden}`
                );
            }

            // Viewer exact initial permissions (read-only)
            const expectedViewer = [
                "dashboard.view",
                "projects.view",
                "users.view"
            ];
            assert.deepEqual(DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.VIEWER], expectedViewer);
            for (const perm of DEFAULT_ROLE_PERMISSIONS[SYSTEM_ROLES.VIEWER]) {
                assert.equal(perm.endsWith(".view"), true);
            }

            // Every mapped permission across all default roles must exist in the catalogue
            for (const roleDef of DEFAULT_ROLE_LIST) {
                const validation = validatePermissionArray(roleDef.permissions);
                assert.equal(validation.valid, true);
                assert.equal(roleDef.isSystemRole, true);
            }

            assert.equal(getDefaultRoleDefinition("unknown"), null);
            assert.equal(getDefaultRolePermissions("unknown"), null);
        });
    });

    describe("Security & tenant-isolated seeding tests", () => {
        it("19-22: blocks wildcards, blocks unknown custom role permissions, and preserves immutable defaults", () => {
            assert.throws(
                () => assertValidPermissions(["*", "users.view"]),
                { statusCode: 400, code: "INVALID_PERMISSION" }
            );
            assert.throws(
                () => assertValidPermissions(["custom.backdoor"]),
                { statusCode: 400, code: "INVALID_PERMISSION" }
            );

            // Custom roles start empty and never inherit Admin defaults automatically
            const customDefaults = getDefaultCustomRolePermissions();
            assert.deepEqual(customDefaults, []);
            assert.equal(Object.isFrozen(customDefaults), true);

            // Mutating returned permission copy or attempting object mutation must not affect defaults
            const adminCopy = getDefaultRolePermissions("admin");
            adminCopy.push("fake.perm");
            assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.includes("fake.perm"), false);
            assert.throws(() => {
                "use strict";
                DEFAULT_ROLE_DEFINITIONS.manager.permissions.push("roles.assign");
            });
            assert.equal(DEFAULT_ROLE_PERMISSIONS.manager.includes("roles.assign"), false);
        });

        it("23: seeds system roles idempotently per tenant DB without overwriting customizations or using master DB", async () => {
            const acmeTenant = {
                tenantId: "tenant_acme",
                databaseName: "tenantos_acme",
                status: "active"
            };
            const roleSchema = new mongoose.Schema({
                name: String,
                normalizedName: String,
                description: String,
                permissions: [String],
                isSystemRole: Boolean,
                status: String
            });

            // Master connection must be rejected
            const masterConn = mongoose.createConnection();
            Object.defineProperty(masterConn, "readyState", { value: 1, configurable: true });
            Object.defineProperty(masterConn, "name", { value: "tenantos_master", configurable: true });

            await assert.rejects(
                () => seedDefaultRoles({ req: { tenant: acmeTenant, tenantConnection: masterConn }, roleSchema }),
                { code: "TENANT_DATABASE_MISMATCH" }
            );

            // Calling seeder without Role schema/model returns controlled 501 ROLE_MODEL_NOT_IMPLEMENTED
            await assert.rejects(
                () => seedDefaultRoles({ req: { tenant: acmeTenant } }),
                { statusCode: 501, code: "ROLE_MODEL_NOT_IMPLEMENTED" }
            );

            // Mock tenant DB Role collection to verify idempotent creation & custom permission preservation
            const acmeConn = mongoose.createConnection();
            Object.defineProperty(acmeConn, "readyState", { value: 1, configurable: true });
            Object.defineProperty(acmeConn, "name", { value: "tenantos_acme", configurable: true });

            const storedRoles = [];
            const MockRole = acmeConn.model("Role", roleSchema);
            MockRole.findOne = async ({ normalizedName }) =>
                storedRoles.find((r) => r.normalizedName === normalizedName) || null;
            MockRole.create = async (doc) => {
                storedRoles.push(doc);
                return doc;
            };

            const firstRun = await seedDefaultRoles({
                req: { tenant: acmeTenant, tenantConnection: acmeConn },
                roleSchema
            });
            assert.equal(firstRun.databaseName, "tenantos_acme");
            assert.deepEqual(firstRun.created, ["admin", "manager", "viewer"]);
            assert.deepEqual(firstRun.skipped, []);
            assert.equal(storedRoles.length, 3);

            // Simulate tenant customization on Manager role before second run
            const acmeManager = storedRoles.find((r) => r.normalizedName === "manager");
            acmeManager.permissions = ["dashboard.view", "projects.view"];

            const secondRun = await seedDefaultRoles({
                req: { tenant: acmeTenant, tenantConnection: acmeConn },
                roleSchema
            });
            assert.deepEqual(secondRun.created, []);
            assert.deepEqual(secondRun.skipped, ["admin", "manager", "viewer"]);
            assert.deepEqual(acmeManager.permissions, ["dashboard.view", "projects.view"]);
            assert.equal(mongoose.models.Role, undefined);
        });
    });
});
