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
const InvitationSchema = require("../models/Invitation");
const FeatureFlagSchema = require("../models/FeatureFlag");
const AuditLogSchema = require("../models/AuditLog");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

function createMockConnection(dbName) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: 1, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachStores(conn, { users = [], roles = [], invitations = [], features = [], auditLogs = [] }) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
    const Invitation = conn.models.Invitation || conn.model("Invitation", InvitationSchema);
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
    User.countDocuments = async (query = {}) =>
        users.filter((u) => !query.roleId || String(u.roleId) === String(query.roleId)).length;

    Invitation.countDocuments = async (query = {}) =>
        invitations.filter(
            (i) =>
                (!query.roleId || String(i.roleId) === String(query.roleId)) &&
                (!query.status || i.status === query.status)
        ).length;

    FeatureFlag.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => features.find((f) => f.key === query.key) || null
        })
    });

    const matchRoleQuery = (r, query) => {
        if (query._id?.$ne && String(r._id) === String(query._id.$ne)) return false;
        if (query.$or) {
            return query.$or.some((clause) => {
                if (clause.slug && r.slug === clause.slug) return true;
                if (clause.name instanceof RegExp && clause.name.test(r.name)) return true;
                return false;
            });
        }
        if (query.slug && r.slug !== query.slug) return false;
        return true;
    };

    Role.find = () => {
        let skipN = 0;
        let limitN = 100;
        const chain = {
            sort: () => chain,
            skip: (n) => {
                skipN = n;
                return chain;
            },
            limit: (n) => {
                limitN = n;
                return chain;
            },
            lean: async () => roles.slice(skipN, skipN + limitN)
        };
        return chain;
    };
    Role.countDocuments = async () => roles.length;
    Role.findById = (id) => ({
        select: () => ({
            lean: async () => roles.find((r) => String(r._id) === String(id)) || null
        }),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });
    Role.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => roles.find((r) => matchRoleQuery(r, query)) || null
        }),
        lean: async () => roles.find((r) => matchRoleQuery(r, query)) || null
    });
    Role.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const payload of list) {
            const doc = new Role(payload);
            await doc.validate();
            const plain = doc.toObject();
            roles.push(plain);
            created.push(plain);
        }
        return Array.isArray(input) ? created : created[0];
    };
    Role.findByIdAndUpdate = (id, { $set }) => ({
        lean: async () => {
            const idx = roles.findIndex((r) => String(r._id) === String(id));
            if (idx === -1) return null;
            roles[idx] = { ...roles[idx], ...$set, updatedAt: new Date() };
            return roles[idx];
        }
    });
    Role.findByIdAndDelete = async (id) => {
        const idx = roles.findIndex((r) => String(r._id) === String(id));
        if (idx === -1) return null;
        return roles.splice(idx, 1)[0];
    };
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
                resolve({
                    status: res.statusCode,
                    body: raw ? JSON.parse(raw) : null
                });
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

describe("Week 3 Phase 6A: Role Management APIs (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeLimitedCreatorRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const globexAdminRoleId = new mongoose.Types.ObjectId();

    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeCreatorId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeRoles;
    let acmeUsers;
    let acmeInvitations;
    let globexRoles;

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
        acmeRoles = [
            {
                _id: acmeAdminRoleId,
                name: "Admin",
                slug: "admin",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                isSystem: true,
                isDefault: true,
                status: "active"
            },
            {
                _id: acmeLimitedCreatorRoleId,
                name: "Role Builder",
                slug: "role-builder",
                permissions: ["dashboard.view", "roles.view", "roles.create", "roles.update", "projects.view"],
                isSystem: false,
                isDefault: false,
                status: "active"
            },
            {
                _id: acmeViewerRoleId,
                name: "Viewer",
                slug: "viewer",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                isSystem: true,
                isDefault: true,
                status: "active"
            }
        ];
        acmeUsers = [
            { _id: acmeAdminId, role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeCreatorId, role: "viewer", roleId: acmeLimitedCreatorRoleId, status: "active" },
            { _id: acmeViewerId, role: "viewer", roleId: acmeViewerRoleId, status: "active" }
        ];
        acmeInvitations = [];
        globexRoles = [
            {
                _id: globexAdminRoleId,
                name: "Admin",
                slug: "admin",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                isSystem: true,
                isDefault: true,
                status: "active"
            }
        ];

        const acmeConn = createMockConnection("tenantos_acme");
        const globexConn = createMockConnection("tenantos_globex");
        attachStores(acmeConn, {
            users: acmeUsers,
            roles: acmeRoles,
            invitations: acmeInvitations,
            features: [{ key: "custom_roles", enabled: true }]
        });
        attachStores(globexConn, {
            users: [],
            roles: globexRoles,
            invitations: [],
            features: [{ key: "custom_roles", enabled: true }]
        });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("lists, retrieves, creates, updates, and deletes custom roles while isolating tenants", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });

        // List & Get
        const listRes = await requestJson(baseUrl, "/api/roles?page=1&limit=10", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.roles.length, 3);

        const getRes = await requestJson(baseUrl, `/api/roles/${acmeAdminRoleId}`, {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(getRes.status, 200);
        assert.equal(getRes.body.data.role.slug, "admin");

        // Cross-tenant role ID returns 404
        const crossGet = await requestJson(baseUrl, `/api/roles/${globexAdminRoleId}`, {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(crossGet.status, 404);
        assert.equal(crossGet.body.code, "ROLE_NOT_FOUND");

        // Create custom role
        const createRes = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                name: "Project Auditor",
                description: "Read-only projects",
                permissions: ["dashboard.view", "projects.view"]
            })
        });
        assert.equal(createRes.status, 201);
        assert.equal(createRes.body.data.role.slug, "project-auditor");
        assert.equal(createRes.body.data.role.isSystem, false);
        assert.equal(globexRoles.length, 1);

        const customRoleId = createRes.body.data.role.id;

        // Update custom role
        const patchRes = await requestJson(baseUrl, `/api/roles/${customRoleId}`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                permissions: ["dashboard.view", "projects.view", "users.view"]
            })
        });
        assert.equal(patchRes.status, 200);
        assert.equal(patchRes.body.data.role.permissions.includes("users.view"), true);

        // Delete unused custom role succeeds
        const delRes = await requestJson(baseUrl, `/api/roles/${customRoleId}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(delRes.status, 200);
    });

    it("enforces privilege authority, system role protection, duplicate checks, and assigned-role delete blocks", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const creatorToken = generateAccessToken({ id: acmeCreatorId.toString(), tenantId: "tenant_acme", role: "viewer" });
        const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // Viewer lacks roles.view / roles.create
        const viewerList = await requestJson(baseUrl, "/api/roles", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${viewerToken}` }
        });
        assert.equal(viewerList.status, 403);
        assert.equal(viewerList.body.code, "FORBIDDEN");

        // Role Builder cannot grant billing.manage or roles.assign (exceeds actor permissions)
        const escalateCreate = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${creatorToken}`
            },
            body: JSON.stringify({
                name: "Escalated Role",
                permissions: ["dashboard.view", "billing.manage"]
            })
        });
        assert.equal(escalateCreate.status, 403);
        assert.equal(escalateCreate.body.code, "INSUFFICIENT_PERMISSION_AUTHORITY");

        // Reject invalid / wildcard permissions & duplicate case-insensitive names
        const badPerms = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "Wild", permissions: ["*"] })
        });
        assert.equal(badPerms.status, 400);
        assert.equal(badPerms.body.code, "INVALID_PERMISSION");

        const dupName = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "role builder", permissions: ["dashboard.view"] })
        });
        assert.equal(dupName.status, 409);
        assert.equal(dupName.body.code, "ROLE_ALREADY_EXISTS");

        // Reject isSystem: true & impersonating system role name
        const sysSpoof = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "Custom", permissions: ["dashboard.view"], isSystem: true })
        });
        assert.equal(sysSpoof.status, 403);
        assert.equal(sysSpoof.body.code, "SYSTEM_ROLE_PROTECTED");

        // Reject modifying or deleting system roles
        const modSys = await requestJson(baseUrl, `/api/roles/${acmeAdminRoleId}`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ permissions: ["dashboard.view"] })
        });
        assert.equal(modSys.status, 403);
        assert.equal(modSys.body.code, "SYSTEM_ROLE_PROTECTED");

        const delSys = await requestJson(baseUrl, `/api/roles/${acmeViewerRoleId}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(delSys.status, 403);
        assert.equal(delSys.body.code, "SYSTEM_ROLE_PROTECTED");

        // Prevent deleting custom role currently assigned to an active user
        const delAssigned = await requestJson(baseUrl, `/api/roles/${acmeLimitedCreatorRoleId}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(delAssigned.status, 409);
        assert.equal(delAssigned.body.code, "ROLE_IN_USE");
    });
});
