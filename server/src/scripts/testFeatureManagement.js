const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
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
const AuditLogSchema = require("../models/AuditLog");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");
const { FEATURE_CATALOGUE } = require("../constants/features");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

function createMockConnection(dbName) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: 1, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachStores(conn, { users = [], roles = [], features = [], auditLogs = [] }) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
    const FeatureFlag = conn.models.FeatureFlag || conn.model("FeatureFlag", FeatureFlagSchema);
    const AuditLog = conn.models.AuditLog || conn.model("AuditLog", AuditLogSchema);

    AuditLog.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const item of list) {
            const doc = new AuditLog(item);
            await doc.validate();
            const plain = doc.toObject();
            auditLogs.push(plain);
            created.push(plain);
        }
        return Array.isArray(input) ? created : created[0];
    };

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
    FeatureFlag.find = () => ({
        lean: async () => [...features]
    });
    FeatureFlag.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => features.find((f) => f.key === query.key) || null
        }),
        lean: async () => features.find((f) => f.key === query.key) || null
    });
    FeatureFlag.findOneAndUpdate = ({ key }, { $set }) => ({
        lean: async () => {
            const idx = features.findIndex((f) => f.key === key);
            const nextDoc = {
                _id: features[idx]?._id || new mongoose.Types.ObjectId(),
                ...(idx !== -1 ? features[idx] : {}),
                ...$set,
                updatedAt: new Date()
            };
            if (idx !== -1) features[idx] = nextDoc;
            else features.push(nextDoc);
            return nextDoc;
        }
    });
}

function requestJson(baseUrl, requestPath, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(requestPath, baseUrl);
        const req = http.request(url, { method, headers }, (res) => {
            let raw = "";
            res.setEncoding("utf8");
            res.on("data", (c) => {
                raw += c;
            });
            res.on("end", () => {
                resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null });
            });
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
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

describe("Week 3 Phase 6D: Feature Flag Management APIs (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeFeatures;
    let globexFeatures;

    before(async () => {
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
        if (server) await new Promise((r) => server.close(r));
    });

    beforeEach(() => {
        acmeFeatures = [{ _id: new mongoose.Types.ObjectId(), key: "custom_roles", name: "Custom Roles", enabled: true }];
        globexFeatures = [{ _id: new mongoose.Types.ObjectId(), key: "custom_roles", name: "Custom Roles", enabled: true }];

        const acmeRoles = [
            {
                _id: acmeAdminRoleId,
                name: "Admin",
                slug: "admin",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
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
            }
        ];

        const acmeConn = createMockConnection("tenantos_acme");
        const globexConn = createMockConnection("tenantos_globex");
        attachStores(acmeConn, {
            users: [
                { _id: acmeAdminId, role: "admin", roleId: acmeAdminRoleId, status: "active" },
                { _id: acmeViewerId, role: "viewer", roleId: acmeViewerRoleId, status: "active" }
            ],
            roles: acmeRoles,
            features: acmeFeatures
        });
        attachStores(globexConn, { users: [], roles: [], features: globexFeatures });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("lists tenant flags, updates valid flags, validates key/boolean strictly, and enforces disabled features on /api/roles", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // Viewer lacks features.view -> 403 FORBIDDEN
        const viewerList = await requestJson(baseUrl, "/api/features", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${viewerToken}` }
        });
        assert.equal(viewerList.status, 403);
        assert.equal(viewerList.body.code, "FORBIDDEN");

        // Admin lists full approved catalogue scoped to tenant
        const listRes = await requestJson(baseUrl, "/api/features", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.features.length, FEATURE_CATALOGUE.length);
        assert.equal(listRes.body.data.features.find((f) => f.key === "custom_roles").enabled, true);

        // Unknown feature rejected
        const unknownRes = await requestJson(baseUrl, "/api/features/unknown_feature", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ enabled: true })
        });
        assert.equal(unknownRes.status, 400);
        assert.equal(unknownRes.body.code, "INVALID_FEATURE_KEY");

        // Non-boolean enabled rejected
        const badBoolRes = await requestJson(baseUrl, "/api/features/custom_roles", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ enabled: "false" })
        });
        assert.equal(badBoolRes.status, 400);
        assert.equal(badBoolRes.body.code, "VALIDATION_ERROR");

        // Admin disables custom_roles for Acme -> updatedBy & updatedAt set; Globex unaffected
        const disableRes = await requestJson(baseUrl, "/api/features/custom_roles", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ enabled: false })
        });
        assert.equal(disableRes.status, 200);
        assert.equal(disableRes.body.data.feature.enabled, false);
        assert.equal(String(disableRes.body.data.feature.updatedBy), acmeAdminId.toString());
        assert.ok(disableRes.body.data.feature.updatedAt);
        assert.equal(globexFeatures[0].enabled, true);

        // Disabled feature immediately blocks POST /api/roles with 403 FEATURE_DISABLED
        const blockedCreate = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "Blocked Role", permissions: ["dashboard.view"] })
        });
        assert.equal(blockedCreate.status, 403);
        assert.equal(blockedCreate.body.code, "FEATURE_DISABLED");
    });
});
