const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const mongoose = require("mongoose");

process.env.NODE_ENV = "test";
process.env.TENANT_HOST_SOURCE = "header";
process.env.TENANT_BASE_DOMAIN = "tenantos.com";
if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const FeatureFlagSchema = require("../models/FeatureFlag");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const errorHandler = require("../middleware/errorHandler");
const { hasPermission } = require("../services/permission.service");
const { getRequiredFeatureForPermission } = require("../constants/features");
const { generateAccessToken } = require("../utils/token");

function createMockConnection(dbName, readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachTenantStores(conn, { users = [], roles = [], features = [] }) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
    const FeatureFlag = conn.models.FeatureFlag || conn.model("FeatureFlag", FeatureFlagSchema);

    User.findById = (id) => ({
        select: () => ({
            lean: async () => users.find((u) => String(u._id) === String(id)) || null
        })
    });

    Role.findById = (id) => ({
        select: () => ({
            lean: async () => roles.find((r) => String(r._id) === String(id)) || null
        })
    });

    Role.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => roles.find((r) => r.slug === query.slug) || null
        })
    });

    FeatureFlag.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => features.find((f) => f.key === query.key) || null
        })
    });

    return { User, Role, FeatureFlag };
}

function requestJson(baseUrl, requestPath, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(requestPath, baseUrl);
        const req = http.request(url, { method, headers }, (res) => {
            let raw = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
                raw += chunk;
            });
            res.on("end", () => {
                let parsed = null;
                if (raw) {
                    try {
                        parsed = JSON.parse(raw);
                    } catch {
                        parsed = raw;
                    }
                }
                resolve({
                    status: res.statusCode,
                    body: parsed
                });
            });
        });

        req.on("error", reject);
        if (body !== undefined) {
            req.write(body);
        }
        req.end();
    });
}

const TENANT_FIXTURES = {
    acme: {
        _id: "675a00000000000000000001",
        tenantId: "tenant_acme",
        companyName: "Acme Corporation",
        subdomain: "acme",
        databaseName: "tenantos_acme",
        status: "active"
    },
    globex: {
        _id: "675a00000000000000000002",
        tenantId: "tenant_globex",
        companyName: "Globex Corporation",
        subdomain: "globex",
        databaseName: "tenantos_globex",
        status: "active"
    }
};

describe("Week 3 Phase 4: Dynamic Permission Engine & Middleware (Mocked Offline Suite)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeCustomRoleId = new mongoose.Types.ObjectId();
    const acmeInactiveRoleId = new mongoose.Types.ObjectId();
    const acmeCorruptedRoleId = new mongoose.Types.ObjectId();
    const globexViewerRoleId = new mongoose.Types.ObjectId();

    const acmeAdminUserId = new mongoose.Types.ObjectId();
    const acmeLegacyUserId = new mongoose.Types.ObjectId();
    const acmeCustomUserId = new mongoose.Types.ObjectId();
    const acmeInactiveUserId = new mongoose.Types.ObjectId();
    const globexViewerUserId = new mongoose.Types.ObjectId();

    let acmeConn;
    let globexConn;
    let acmeUsers;
    let acmeRoles;
    let acmeFeatures;
    let globexUsers;
    let globexRoles;
    let globexFeatures;

    let server;
    let baseUrl;
    let controllerExecuted;

    before(async () => {
        const app = express();
        app.use(express.json());

        app.post(
            "/api/test/projects",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("projects.create"),
            (req, res) => {
                controllerExecuted = true;
                res.status(201).json({
                    success: true,
                    data: {
                        tenantId: req.tenant.tenantId,
                        databaseName: req.tenantConnection.name,
                        authorization: req.authorization
                    }
                });
            }
        );

        app.get(
            "/api/test/dashboard",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("dashboard.view"),
            (req, res) => {
                controllerExecuted = true;
                res.status(200).json({
                    success: true,
                    data: {
                        tenantId: req.tenant.tenantId,
                        roleSlug: req.authorization.roleSlug
                    }
                });
            }
        );

        app.get(
            "/api/test/bad-route-config",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("unknown.permission"),
            (req, res) => {
                controllerExecuted = true;
                res.status(200).json({ success: true });
            }
        );

        app.use(errorHandler);

        await new Promise((resolve) => {
            server = app.listen(0, "127.0.0.1", () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`;
                resolve();
            });
        });
    });

    after(async () => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        if (server) {
            await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
        }
    });

    beforeEach(() => {
        controllerExecuted = false;

        acmeRoles = [
            {
                _id: acmeAdminRoleId,
                name: "Admin",
                slug: "admin",
                permissions: ["dashboard.view", "projects.view", "projects.create", "roles.create"],
                isSystem: true,
                status: "active"
            },
            {
                _id: new mongoose.Types.ObjectId(),
                name: "Manager",
                slug: "manager",
                permissions: ["dashboard.view", "projects.view", "projects.create"],
                isSystem: true,
                status: "active"
            },
            {
                _id: acmeCustomRoleId,
                name: "Project Contributor",
                slug: "project-contributor",
                permissions: ["dashboard.view", "projects.view"],
                isSystem: false,
                status: "active"
            },
            {
                _id: acmeInactiveRoleId,
                name: "Deprecated Role",
                slug: "deprecated-role",
                permissions: ["projects.create"],
                isSystem: false,
                status: "inactive"
            },
            {
                _id: acmeCorruptedRoleId,
                name: "Corrupted Role",
                slug: "corrupted-role",
                permissions: ["*", "projects.create"],
                isSystem: false,
                status: "active"
            }
        ];

        acmeUsers = [
            { _id: acmeAdminUserId, role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeLegacyUserId, role: "manager", roleId: null, status: "active" },
            { _id: acmeCustomUserId, role: "viewer", roleId: acmeCustomRoleId, status: "active" },
            { _id: acmeInactiveUserId, role: "admin", roleId: acmeAdminRoleId, status: "inactive" }
        ];

        acmeFeatures = [
            { key: "project_workspace", enabled: true },
            { key: "custom_roles", enabled: false }
        ];

        globexRoles = [
            {
                _id: globexViewerRoleId,
                name: "Viewer",
                slug: "viewer",
                permissions: ["dashboard.view", "projects.view"],
                isSystem: true,
                status: "active"
            }
        ];

        globexUsers = [
            { _id: globexViewerUserId, role: "viewer", roleId: globexViewerRoleId, status: "active" }
        ];

        globexFeatures = [
            { key: "project_workspace", enabled: true }
        ];

        acmeConn = createMockConnection("tenantos_acme", 1);
        globexConn = createMockConnection("tenantos_globex", 1);

        attachTenantStores(acmeConn, { users: acmeUsers, roles: acmeRoles, features: acmeFeatures });
        attachTenantStores(globexConn, { users: globexUsers, roles: globexRoles, features: globexFeatures });

        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => TENANT_FIXTURES[query.subdomain] || null
            })
        });

        tenantConnectionManager.getTenantConnection = async (tenant) => {
            if (tenant.tenantId === "tenant_acme") return acmeConn;
            if (tenant.tenantId === "tenant_globex") return globexConn;
            throw Object.assign(new Error("Unknown tenant"), { statusCode: 404, code: "TENANT_NOT_FOUND" });
        };
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    describe("1. Permission Validation", () => {
        it("accepts valid catalogue permissions and rejects missing, unknown, wildcard, and corrupted role permissions", async () => {
            const valid = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(valid.allowed, true);
            assert.equal(valid.reason, "AUTHORIZED");

            for (const badPerm of [undefined, null, "", "unknown.perm", "*", "projects.*", "DASHBOARD.VIEW"]) {
                const res = await hasPermission({
                    user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                    tenantConnection: acmeConn,
                    permission: badPerm
                });
                assert.equal(res.allowed, false);
                assert.equal(res.reason, "INVALID_PERMISSION");
            }

            // Corrupted stored role containing wildcard "*" must fail safely
            const corruptedUserId = new mongoose.Types.ObjectId();
            acmeUsers.push({ _id: corruptedUserId, role: "viewer", roleId: acmeCorruptedRoleId, status: "active" });

            const corruptedRes = await hasPermission({
                user: { userId: corruptedUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(corruptedRes.allowed, false);
            assert.equal(corruptedRes.reason, "INVALID_ROLE_PERMISSIONS");
        });
    });

    describe("2. User & Role Resolution (roleId, Legacy Compatibility, No Implicit Admin)", () => {
        it("resolves valid roleId, legacy User.role fallback, custom limited role, and denies missing/inactive/invalid entities", async () => {
            // Valid roleId
            const adminRes = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(adminRes.allowed, true);

            // Legacy user (roleId: null, dbUser.role: "manager")
            const legacyAllowed = await hasPermission({
                user: { userId: acmeLegacyUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(legacyAllowed.allowed, true);
            assert.equal(legacyAllowed.roleSlug, "manager");

            // Invalid legacy role in DB denies safely
            const badLegacyUserId = new mongoose.Types.ObjectId();
            acmeUsers.push({ _id: badLegacyUserId, role: "nonexistent", roleId: null, status: "active" });
            const badLegacyRes = await hasPermission({
                user: { userId: badLegacyUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(badLegacyRes.allowed, false);
            assert.equal(badLegacyRes.reason, "ROLE_NOT_FOUND");

            // User not found & inactive user
            const missingUserRes = await hasPermission({
                user: { userId: new mongoose.Types.ObjectId().toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(missingUserRes.allowed, false);
            assert.equal(missingUserRes.reason, "USER_NOT_FOUND");

            const inactiveUserRes = await hasPermission({
                user: { userId: acmeInactiveUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(inactiveUserRes.allowed, false);
            assert.equal(inactiveUserRes.reason, "USER_INACTIVE");

            // Missing roleId target, inactive role, invalid roleId string
            const missingRoleUserId = new mongoose.Types.ObjectId();
            acmeUsers.push({
                _id: missingRoleUserId,
                role: "admin",
                roleId: new mongoose.Types.ObjectId(),
                status: "active"
            });
            const missingRoleRes = await hasPermission({
                user: { userId: missingRoleUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(missingRoleRes.allowed, false);
            assert.equal(missingRoleRes.reason, "ROLE_NOT_FOUND");

            const inactiveRoleUserId = new mongoose.Types.ObjectId();
            acmeUsers.push({ _id: inactiveRoleUserId, role: "viewer", roleId: acmeInactiveRoleId, status: "active" });
            const inactiveRoleRes = await hasPermission({
                user: { userId: inactiveRoleUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(inactiveRoleRes.allowed, false);
            assert.equal(inactiveRoleRes.reason, "ROLE_INACTIVE");

            const invalidRoleRefUserId = new mongoose.Types.ObjectId();
            acmeUsers.push({ _id: invalidRoleRefUserId, role: "viewer", roleId: "bad-id", status: "active" });
            const invalidRoleRefRes = await hasPermission({
                user: { userId: invalidRoleRefUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(invalidRoleRefRes.allowed, false);
            assert.equal(invalidRoleRefRes.reason, "INVALID_ROLE_REFERENCE");

            // Custom role limited to dashboard.view + projects.view cannot create projects
            const customDeny = await hasPermission({
                user: { userId: acmeCustomUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(customDeny.allowed, false);
            assert.equal(customDeny.reason, "PERMISSION_DENIED");

            // No implicit Admin grant: even isSystem=true slug="admin" cannot access permissions absent from stored list
            const adminNoBilling = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "billing.manage"
            });
            assert.equal(adminNoBilling.allowed, false);
            assert.equal(adminNoBilling.reason, "PERMISSION_DENIED");
        });
    });

    describe("3. Dynamic DB Authorization & Zero Cache Policy", () => {
        it("reflects DB role changes immediately and ignores JWT role / client permissions", async () => {
            // JWT claims role: "admin" and fake permissions array, but DB role is limited custom role
            const spoofedAuthUser = {
                userId: acmeCustomUserId.toString(),
                tenantId: "tenant_acme",
                role: "admin",
                permissions: ["projects.create", "billing.manage"]
            };

            const deniedFirst = await hasPermission({
                user: spoofedAuthUser,
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(deniedFirst.allowed, false);
            assert.equal(deniedFirst.reason, "PERMISSION_DENIED");

            // Admin updates DB role permissions -> next check immediately allows without token refresh
            const customRole = acmeRoles.find((r) => String(r._id) === String(acmeCustomRoleId));
            customRole.permissions = ["dashboard.view", "projects.view", "projects.create"];

            const allowedImmediately = await hasPermission({
                user: spoofedAuthUser,
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(allowedImmediately.allowed, true);

            // Admin revokes permission -> next check immediately denies
            customRole.permissions = ["dashboard.view"];
            const revokedImmediately = await hasPermission({
                user: spoofedAuthUser,
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(revokedImmediately.allowed, false);
            assert.equal(revokedImmediately.reason, "PERMISSION_DENIED");
        });
    });

    describe("4. Feature Flag Integration", () => {
        it("enforces feature flags when required and allows permissions without feature dependencies", async () => {
            assert.equal(getRequiredFeatureForPermission("roles.create"), "custom_roles");
            assert.equal(getRequiredFeatureForPermission("dashboard.view"), null);

            // roles.create granted in role, but custom_roles is disabled -> FEATURE_DISABLED
            const disabledFeature = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "roles.create"
            });
            assert.equal(disabledFeature.allowed, false);
            assert.equal(disabledFeature.reason, "FEATURE_DISABLED");
            assert.equal(disabledFeature.featureKey, "custom_roles");

            // Enable custom_roles -> now allowed
            acmeFeatures.find((f) => f.key === "custom_roles").enabled = true;
            const enabledFeature = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "roles.create"
            });
            assert.equal(enabledFeature.allowed, true);

            // Missing feature flag defaults to disabled (never enabled)
            acmeFeatures.splice(
                acmeFeatures.findIndex((f) => f.key === "project_workspace"),
                1
            );
            const missingFlag = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "projects.create"
            });
            assert.equal(missingFlag.allowed, false);
            assert.equal(missingFlag.reason, "FEATURE_DISABLED");

            // Invalid explicit featureKey rejected
            const invalidFlag = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view",
                featureKey: "arbitrary_feature"
            });
            assert.equal(invalidFlag.allowed, false);
            assert.equal(invalidFlag.reason, "INVALID_FEATURE_KEY");

            // dashboard.view has no feature dependency -> succeeds
            const noDep = await hasPermission({
                user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                tenantConnection: acmeConn,
                permission: "dashboard.view"
            });
            assert.equal(noDep.allowed, true);
        });
    });

    describe("5. Tenant Isolation, Middleware Pipeline & Safe Error Handling", () => {
        it("isolates Acme and Globex connections, blocks master/missing DB, and never converts DB errors into permission denials", async () => {
            // Acme roleId on Globex user cannot authorize Globex
            const crossUserId = new mongoose.Types.ObjectId();
            globexUsers.push({ _id: crossUserId, role: "viewer", roleId: acmeAdminRoleId, status: "active" });
            const crossRoleCheck = await hasPermission({
                user: { userId: crossUserId.toString(), tenantId: "tenant_globex" },
                tenantConnection: globexConn,
                permission: "projects.create"
            });
            assert.equal(crossRoleCheck.allowed, false);
            assert.equal(crossRoleCheck.reason, "ROLE_NOT_FOUND");

            // Missing connection, master DB, and default mongoose.connection throw controlled context errors
            await assert.rejects(
                () =>
                    hasPermission({
                        user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                        tenantConnection: null,
                        permission: "dashboard.view"
                    }),
                { statusCode: 403, code: "TENANT_DB_CONTEXT_MISSING" }
            );

            await assert.rejects(
                () =>
                    hasPermission({
                        user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                        tenantConnection: createMockConnection("tenantos_master", 1),
                        permission: "dashboard.view"
                    }),
                { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
            );

            Object.defineProperty(mongoose.connection, "readyState", { value: 1, configurable: true });
            await assert.rejects(
                () =>
                    hasPermission({
                        user: { userId: acmeAdminUserId.toString(), tenantId: "tenant_acme" },
                        tenantConnection: mongoose.connection,
                        permission: "dashboard.view"
                    }),
                { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
            );
            Object.defineProperty(mongoose.connection, "readyState", { value: 0, configurable: true });

            // Express pipeline tests
            const acmeToken = generateAccessToken({
                id: acmeAdminUserId.toString(),
                tenantId: "tenant_acme",
                role: "admin"
            });
            const globexSpoofedJwt = generateAccessToken({
                id: globexViewerUserId.toString(),
                tenantId: "tenant_globex",
                role: "admin"
            });

            // 1. Authorized Acme request succeeds & attaches req.authorization
            const okRes = await requestJson(baseUrl, "/api/test/projects", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${acmeToken}`
                },
                body: "{}"
            });
            assert.equal(okRes.status, 201);
            assert.equal(okRes.body.data.tenantId, "tenant_acme");
            assert.equal(okRes.body.data.databaseName, "tenantos_acme");
            assert.equal(okRes.body.data.authorization.permission, "projects.create");
            assert.equal(controllerExecuted, true);

            // 2. Globex user with spoofed JWT role="admin" denied against DB viewer role; controller skipped
            controllerExecuted = false;
            const deniedRes = await requestJson(baseUrl, "/api/test/projects", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${globexSpoofedJwt}`
                },
                body: JSON.stringify({ permissions: ["projects.create"] })
            });
            assert.equal(deniedRes.status, 403);
            assert.equal(deniedRes.body.code, "PERMISSION_DENIED");
            assert.equal(controllerExecuted, false);

            // 3. Cross-tenant token rejected cleanly
            const crossRes = await requestJson(baseUrl, "/api/test/dashboard", {
                headers: {
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${acmeToken}`
                }
            });
            assert.equal(crossRes.status, 403);
            assert.equal(crossRes.body.code, "TENANT_MISMATCH");

            // 4. Feature disabled returns 403 FEATURE_DISABLED
            acmeFeatures.find((f) => f.key === "project_workspace").enabled = false;
            const featDisabledRes = await requestJson(baseUrl, "/api/test/projects", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${acmeToken}`
                },
                body: "{}"
            });
            assert.equal(featDisabledRes.status, 403);
            assert.equal(featDisabledRes.body.code, "FEATURE_DISABLED");

            // 5. Invalid configured route permission returns safe 500
            const badConfigRes = await requestJson(baseUrl, "/api/test/bad-route-config", {
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${acmeToken}`
                }
            });
            assert.equal(badConfigRes.status, 500);
            assert.equal(badConfigRes.body.code, "INVALID_PERMISSION_CONFIGURATION");
            assert.equal(badConfigRes.body.message, "Internal server error");

            // 6. Unexpected DB timeout returns 503 (never treated as allowed or PERMISSION_DENIED) and leaks no secrets
            const User = acmeConn.models.User;
            User.findById = () => ({
                select: () => ({
                    lean: async () => {
                        const err = new Error("mongodb+srv://admin:supersecret@cluster/internal timed out");
                        err.name = "MongoNetworkTimeoutError";
                        throw err;
                    }
                })
            });

            const dbFailRes = await requestJson(baseUrl, "/api/test/dashboard", {
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${acmeToken}`
                }
            });
            assert.equal(dbFailRes.status, 503);
            assert.equal(dbFailRes.body.code, "TENANT_DATABASE_TIMEOUT");
            assert.equal(JSON.stringify(dbFailRes.body).includes("supersecret"), false);
            assert.equal(JSON.stringify(dbFailRes.body).includes("mongodb"), false);
            assert.equal(mongoose.models.User, undefined);
            assert.equal(mongoose.models.Role, undefined);
            assert.equal(mongoose.models.FeatureFlag, undefined);
        });
    });
});
