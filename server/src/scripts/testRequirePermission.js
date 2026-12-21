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
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");
const { generateAccessToken } = require("../utils/token");
const { app: publicApp } = require("../server");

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
                resolve({ status: res.statusCode, body: parsed });
            });
        });
        req.on("error", reject);
        if (body !== undefined) {
            req.write(body);
        }
        req.end();
    });
}

const TENANTS = {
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

describe("Week 3 Phase 5: Express RBAC Middleware (requirePermission) (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeManagerRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeInactiveRoleId = new mongoose.Types.ObjectId();
    const globexViewerRoleId = new mongoose.Types.ObjectId();

    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeManagerId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();
    const globexViewerId = new mongoose.Types.ObjectId();

    let acmeConn;
    let globexConn;
    let acmeUsers;
    let acmeRoles;
    let acmeFeatures;
    let globexUsers;
    let globexRoles;
    let globexFeatures;

    let protectedServer;
    let protectedBaseUrl;
    let publicServer;
    let publicBaseUrl;
    let executionOrder;
    let controllerExecuted;

    before(async () => {
        const rbacApp = express();
        rbacApp.use(express.json());

        const markOrder = (label) => (req, _res, next) => {
            executionOrder.push(label);
            next();
        };

        rbacApp.get(
            "/api/test/projects",
            markOrder("start"),
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("projects.view"),
            (req, res) => {
                executionOrder.push("controller");
                controllerExecuted = true;
                res.status(200).json({ success: true, data: { role: req.authorization.roleSlug } });
            }
        );

        rbacApp.post(
            "/api/test/projects",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("projects.create"),
            (_req, res) => {
                controllerExecuted = true;
                res.status(201).json({ success: true });
            }
        );

        rbacApp.get(
            "/api/test/roles",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("roles.view"),
            (_req, res) => {
                controllerExecuted = true;
                res.status(200).json({ success: true });
            }
        );

        rbacApp.get(
            "/api/test/billing",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("billing.view"),
            (_req, res) => {
                controllerExecuted = true;
                res.status(200).json({ success: true });
            }
        );

        rbacApp.get(
            "/api/test/invalid-perm-route",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            requirePermission("arbitrary.perm"),
            (_req, res) => {
                controllerExecuted = true;
                res.status(200).json({ success: true });
            }
        );

        rbacApp.use(errorHandler);

        await new Promise((resolve) => {
            protectedServer = rbacApp.listen(0, "127.0.0.1", () => {
                protectedBaseUrl = `http://127.0.0.1:${protectedServer.address().port}`;
                resolve();
            });
        });

        await new Promise((resolve) => {
            publicServer = publicApp.listen(0, "127.0.0.1", () => {
                publicBaseUrl = `http://127.0.0.1:${publicServer.address().port}`;
                resolve();
            });
        });
    });

    after(async () => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        if (protectedServer) {
            await new Promise((resolve, reject) => protectedServer.close((e) => (e ? reject(e) : resolve())));
        }
        if (publicServer) {
            await new Promise((resolve, reject) => publicServer.close((e) => (e ? reject(e) : resolve())));
        }
    });

    beforeEach(() => {
        executionOrder = [];
        controllerExecuted = false;

        acmeRoles = [
            {
                _id: acmeAdminRoleId,
                name: "Admin",
                slug: "admin",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                isSystem: true,
                status: "active"
            },
            {
                _id: acmeManagerRoleId,
                name: "Manager",
                slug: "manager",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.manager],
                isSystem: true,
                status: "active"
            },
            {
                _id: acmeViewerRoleId,
                name: "Viewer",
                slug: "viewer",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                isSystem: true,
                status: "active"
            },
            {
                _id: acmeInactiveRoleId,
                name: "Paused",
                slug: "paused",
                permissions: ["projects.view"],
                isSystem: false,
                status: "inactive"
            }
        ];

        acmeUsers = [
            { _id: acmeAdminId, role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeManagerId, role: "manager", roleId: acmeManagerRoleId, status: "active" },
            { _id: acmeViewerId, role: "viewer", roleId: acmeViewerRoleId, status: "active" }
        ];

        acmeFeatures = [
            { key: "project_workspace", enabled: true },
            { key: "metered_billing", enabled: true }
        ];

        globexRoles = [
            {
                _id: globexViewerRoleId,
                name: "Viewer",
                slug: "viewer",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                isSystem: true,
                status: "active"
            }
        ];

        globexUsers = [
            { _id: globexViewerId, role: "viewer", roleId: globexViewerRoleId, status: "active" }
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
                lean: async () => TENANTS[query.subdomain] || null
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

    describe("Successful Authorization (Admin, Manager, Viewer)", () => {
        it("authorizes Admin, Manager, and Viewer according to DB permissions and runs controller after middleware chain", async () => {
            const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
            const managerToken = generateAccessToken({ id: acmeManagerId.toString(), tenantId: "tenant_acme", role: "manager" });
            const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

            const adminBilling = await requestJson(protectedBaseUrl, "/api/test/billing", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(adminBilling.status, 200);

            const adminRoles = await requestJson(protectedBaseUrl, "/api/test/roles", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(adminRoles.status, 200);

            const managerCreate = await requestJson(protectedBaseUrl, "/api/test/projects", {
                method: "POST",
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${managerToken}` }
            });
            assert.equal(managerCreate.status, 201);

            const viewerRead = await requestJson(protectedBaseUrl, "/api/test/projects", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${viewerToken}` }
            });
            assert.equal(viewerRead.status, 200);
            assert.equal(viewerRead.body.data.role, "viewer");
            assert.deepEqual(executionOrder, ["start", "controller"]);
            assert.equal(controllerExecuted, true);
        });
    });

    describe("Authentication & Tenant Context Failures", () => {
        it("rejects missing req.user (401 UNAUTHORIZED), missing tenant context (400), missing DB context (403), and unauthenticated requests", async () => {
            const mw = requirePermission("projects.view");

            // Direct call: missing req.user -> 401 UNAUTHORIZED
            let forwarded = null;
            await mw({ tenant: TENANTS.acme, tenantConnection: acmeConn }, {}, (err) => {
                forwarded = err;
            });
            assert.equal(forwarded.statusCode, 401);
            assert.equal(forwarded.code, "UNAUTHORIZED");
            assert.equal(forwarded.message, "Authentication required");

            // Direct call: missing tenant -> 400 TENANT_CONTEXT_MISSING
            forwarded = null;
            await mw({ user: { userId: acmeViewerId.toString(), tenantId: "tenant_acme" }, tenantConnection: acmeConn }, {}, (err) => {
                forwarded = err;
            });
            assert.equal(forwarded.statusCode, 400);
            assert.equal(forwarded.code, "TENANT_CONTEXT_MISSING");

            // Direct call: missing tenantConnection -> 403 TENANT_DB_CONTEXT_MISSING
            forwarded = null;
            await mw({ user: { userId: acmeViewerId.toString(), tenantId: "tenant_acme" }, tenant: TENANTS.acme }, {}, (err) => {
                forwarded = err;
            });
            assert.equal(forwarded.statusCode, 403);
            assert.equal(forwarded.code, "TENANT_DB_CONTEXT_MISSING");

            // HTTP request without Authorization header
            const noTokenRes = await requestJson(protectedBaseUrl, "/api/test/projects", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(noTokenRes.status, 401);
            assert.equal(noTokenRes.body.code, "AUTH_TOKEN_MISSING");
            assert.equal(controllerExecuted, false);
        });
    });

    describe("Authorization & Role Failures", () => {
        it("returns 403 FORBIDDEN on insufficient permissions, missing/inactive/invalid/cross-tenant roles, and 500 on invalid route key", async () => {
            const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });
            const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });

            // Viewer lacks projects.create -> 403 FORBIDDEN
            const forbiddenRes = await requestJson(protectedBaseUrl, "/api/test/projects", {
                method: "POST",
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${viewerToken}` }
            });
            assert.equal(forbiddenRes.status, 403);
            assert.deepEqual(forbiddenRes.body, {
                success: false,
                code: "FORBIDDEN",
                message: "You do not have permission to perform this action"
            });
            assert.equal(controllerExecuted, false);

            // Invalid route permission configuration -> 500 safe internal error
            const invalidKeyRes = await requestJson(protectedBaseUrl, "/api/test/invalid-perm-route", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(invalidKeyRes.status, 500);
            assert.equal(invalidKeyRes.body.code, "INVALID_PERMISSION_CONFIGURATION");
            assert.equal(invalidKeyRes.body.message, "Internal server error");

            // Missing role, inactive role, invalid roleId, cross-tenant roleId
            for (const roleId of [
                new mongoose.Types.ObjectId(),
                acmeInactiveRoleId,
                "invalid-object-id",
                globexViewerRoleId
            ]) {
                const userId = new mongoose.Types.ObjectId();
                acmeUsers.push({ _id: userId, role: "viewer", roleId, status: "active" });
                const tok = generateAccessToken({ id: userId.toString(), tenantId: "tenant_acme", role: "admin" });

                const res = await requestJson(protectedBaseUrl, "/api/test/projects", {
                    headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${tok}` }
                });
                assert.equal(res.status, 403);
                assert.deepEqual(res.body, {
                    success: false,
                    code: "FORBIDDEN",
                    message: "You do not have permission to perform this action"
                });
                assert.equal(controllerExecuted, false);
            }
        });
    });

    describe("Feature Flag Enforcement & Lookup Failures", () => {
        it("returns 403 FEATURE_DISABLED when disabled or missing, and 503 on feature flag DB lookup failure", async () => {
            const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });

            // Disabled feature -> 403 FEATURE_DISABLED
            acmeFeatures.find((f) => f.key === "metered_billing").enabled = false;
            const disabledRes = await requestJson(protectedBaseUrl, "/api/test/billing", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(disabledRes.status, 403);
            assert.deepEqual(disabledRes.body, {
                success: false,
                code: "FEATURE_DISABLED",
                message: "This feature is currently unavailable"
            });
            assert.equal(controllerExecuted, false);

            // Missing feature flag -> fail closed 403 FEATURE_DISABLED
            acmeFeatures.splice(
                acmeFeatures.findIndex((f) => f.key === "metered_billing"),
                1
            );
            const missingFlagRes = await requestJson(protectedBaseUrl, "/api/test/billing", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(missingFlagRes.status, 403);
            assert.equal(missingFlagRes.body.code, "FEATURE_DISABLED");

            // FeatureFlag DB lookup failure -> 503 without leaking secrets
            const FeatureFlag = acmeConn.models.FeatureFlag;
            FeatureFlag.findOne = () => ({
                select: () => ({
                    lean: async () => {
                        const err = new Error("mongodb+srv://user:secretpass@cluster/db network failure");
                        err.name = "MongoNetworkError";
                        throw err;
                    }
                })
            });

            const dbFailRes = await requestJson(protectedBaseUrl, "/api/test/billing", {
                headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
            });
            assert.equal(dbFailRes.status, 503);
            assert.equal(dbFailRes.body.code, "TENANT_DATABASE_UNAVAILABLE");
            assert.equal(JSON.stringify(dbFailRes.body).includes("secretpass"), false);
            assert.equal(controllerExecuted, false);
        });
    });

    describe("Security, Dynamic Updates & Public Route Preservation", () => {
        it("ignores client permissions & JWT role claims, reflects DB changes immediately, and keeps public routes open", async () => {
            // Globex viewer token claiming role="admin" + client body permissions
            const globexToken = generateAccessToken({
                id: globexViewerId.toString(),
                tenantId: "tenant_globex",
                role: "admin"
            });

            const deniedRes = await requestJson(protectedBaseUrl, "/api/test/projects", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${globexToken}`
                },
                body: JSON.stringify({ permissions: ["projects.create"], role: "admin" })
            });
            assert.equal(deniedRes.status, 403);
            assert.equal(deniedRes.body.code, "FORBIDDEN");
            assert.equal(controllerExecuted, false);

            // Grant projects.create in Globex DB -> immediate success on next HTTP request
            globexRoles[0].permissions.push("projects.create");
            const allowedAfterUpdate = await requestJson(protectedBaseUrl, "/api/test/projects", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${globexToken}`
                },
                body: "{}"
            });
            assert.equal(allowedAfterUpdate.status, 201);
            assert.equal(controllerExecuted, true);

            // Public routes remain accessible without RBAC or tenant DB
            const healthRes = await requestJson(publicBaseUrl, "/api/health");
            assert.equal(healthRes.status, 200);

            const resolveRes = await requestJson(publicBaseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(resolveRes.status, 200);
            assert.equal(resolveRes.body.data.tenantId, "tenant_acme");
        });
    });
});
