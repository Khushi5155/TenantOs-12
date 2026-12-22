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

function attachStores(conn, { users = [], roles = [], auditLogs = [] }) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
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

    const matchesAdminFilter = (u, query) => {
        if (query.status && u.status !== query.status) return false;
        if (query.$or) {
            return query.$or.some((clause) => {
                if (clause.roleId !== undefined && clause.roleId !== null) {
                    return String(u.roleId) === String(clause.roleId);
                }
                if (clause.roleId === null && clause.role) {
                    return !u.roleId && u.role === clause.role;
                }
                return false;
            });
        }
        return true;
    };

    User.findById = (id) => ({
        select: () => ({
            lean: async () => users.find((u) => String(u._id) === String(id)) || null
        })
    });
    User.countDocuments = async (query = {}) => users.filter((u) => matchesAdminFilter(u, query)).length;
    User.findOneAndUpdate = (filter, { $set }) => ({
        select: () => ({
            lean: async () => {
                const idx = users.findIndex((u) => String(u._id) === String(filter._id));
                if (idx === -1) return null;
                users[idx] = { ...users[idx], ...$set, updatedAt: new Date() };
                return users[idx];
            }
        })
    });

    Role.findById = (id) => ({
        select: () => ({
            lean: async () => roles.find((r) => String(r._id) === String(id)) || null
        }),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });
    Role.findOne = (query = {}) => ({
        select: () => ({
            lean: async () =>
                roles.find(
                    (r) =>
                        (!query.slug || r.slug === query.slug) &&
                        (query.isSystem === undefined || r.isSystem === query.isSystem) &&
                        (!query.status || r.status === query.status)
                ) || null
        })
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

describe("Week 3 Phase 6C: User Role Assignment & Last Admin Protection (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeManagerRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeDelegatedAssignerRoleId = new mongoose.Types.ObjectId();
    const globexRoleId = new mongoose.Types.ObjectId();

    const acmeAdmin1Id = new mongoose.Types.ObjectId();
    const acmeAdmin2Id = new mongoose.Types.ObjectId();
    const acmeDelegatorId = new mongoose.Types.ObjectId();
    const acmeAssignerId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();
    const acmeFullDelegatorRoleId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeUsers;
    let acmeRoles;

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
                _id: acmeDelegatedAssignerRoleId,
                name: "Team Lead",
                slug: "team-lead",
                permissions: ["dashboard.view", "users.view", "roles.assign", "projects.view"],
                isSystem: false,
                status: "active"
            },
            {
                _id: acmeFullDelegatorRoleId,
                name: "Workspace Governance",
                slug: "workspace-governance",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                isSystem: false,
                status: "active"
            }
        ];

        acmeUsers = [
            { _id: acmeAdmin1Id, name: "Admin 1", email: "a1@acme.com", role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeAdmin2Id, name: "Admin 2", email: "a2@acme.com", role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeDelegatorId, name: "Governance", email: "gov@acme.com", role: "viewer", roleId: acmeFullDelegatorRoleId, status: "active" },
            { _id: acmeAssignerId, name: "Lead", email: "lead@acme.com", role: "viewer", roleId: acmeDelegatedAssignerRoleId, status: "active" },
            { _id: acmeViewerId, name: "Viewer", email: "v@acme.com", role: "viewer", roleId: acmeViewerRoleId, status: "active" }
        ];

        const acmeConn = createMockConnection("tenantos_acme");
        const globexConn = createMockConnection("tenantos_globex");
        attachStores(acmeConn, { users: acmeUsers, roles: acmeRoles });
        attachStores(globexConn, {
            users: [],
            roles: [{ _id: globexRoleId, name: "Admin", slug: "admin", permissions: [...DEFAULT_ROLE_PERMISSIONS.admin], isSystem: true, status: "active" }]
        });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("retrieves and assigns valid tenant roles while rejecting cross-tenant, self-escalation, and unauthorized role assignments", async () => {
        const admin1Token = generateAccessToken({ id: acmeAdmin1Id.toString(), tenantId: "tenant_acme", role: "admin" });
        const leadToken = generateAccessToken({ id: acmeAssignerId.toString(), tenantId: "tenant_acme", role: "viewer" });
        const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // GET /api/users/:id/role returns safe user/role data without passwordHash
        const getRes = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${admin1Token}` }
        });
        assert.equal(getRes.status, 200);
        assert.equal(getRes.body.data.role.slug, "viewer");
        assert.equal("passwordHash" in getRes.body.data.user, false);

        // Valid assignment: Admin1 promotes Viewer -> Manager
        const promoteRes = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${admin1Token}`
            },
            body: JSON.stringify({ roleId: acmeManagerRoleId.toString() })
        });
        assert.equal(promoteRes.status, 200);
        assert.equal(promoteRes.body.data.role.slug, "manager");

        // Viewer lacks roles.assign -> 403 FORBIDDEN
        const unauthAssign = await requestJson(baseUrl, `/api/users/${acmeAdmin2Id}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${viewerToken}`
            },
            body: JSON.stringify({ roleId: acmeViewerRoleId.toString() })
        });
        assert.equal(unauthAssign.status, 403);
        assert.equal(unauthAssign.body.code, "FORBIDDEN");

        // Team Lead cannot self-assign or assign Admin role (authority subset guard)
        const selfChange = await requestJson(baseUrl, `/api/users/${acmeAssignerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${leadToken}`
            },
            body: JSON.stringify({ roleId: acmeViewerRoleId.toString() })
        });
        assert.equal(selfChange.status, 403);
        assert.equal(selfChange.body.code, "SELF_ROLE_CHANGE_FORBIDDEN");

        const escalateAssign = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${leadToken}`
            },
            body: JSON.stringify({ roleId: acmeAdminRoleId.toString() })
        });
        assert.equal(escalateAssign.status, 403);
        assert.equal(escalateAssign.body.code, "INSUFFICIENT_PERMISSION_AUTHORITY");

        // Cross-tenant roleId rejected -> 404 ROLE_NOT_FOUND
        const crossRoleRes = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${admin1Token}`
            },
            body: JSON.stringify({ roleId: globexRoleId.toString() })
        });
        assert.equal(crossRoleRes.status, 404);
        assert.equal(crossRoleRes.body.code, "ROLE_NOT_FOUND");
    });

    it("prevents demoting the last active Admin even under concurrent requests", async () => {
        const delegatorToken = generateAccessToken({
            id: acmeDelegatorId.toString(),
            tenantId: "tenant_acme",
            role: "viewer"
        });

        // Two Admins (Admin1 & Admin2) exist. Custom full-authority actor concurrently sends two requests
        // to demote both Admins. Lock + atomic check guarantees one succeeds (200) and the second hits
        // 409 LAST_ADMIN_PROTECTED, leaving exactly 1 active Admin!
        const [demote1, demote2] = await Promise.all([
            requestJson(baseUrl, `/api/users/${acmeAdmin2Id}/role`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${delegatorToken}`
                },
                body: JSON.stringify({ roleId: acmeViewerRoleId.toString() })
            }),
            requestJson(baseUrl, `/api/users/${acmeAdmin1Id}/role`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${delegatorToken}`
                },
                body: JSON.stringify({ roleId: acmeViewerRoleId.toString() })
            })
        ]);

        const statuses = [demote1.status, demote2.status].sort();
        assert.deepEqual(statuses, [200, 409]);

        const rejected = demote1.status === 409 ? demote1 : demote2;
        assert.equal(rejected.body.code, "LAST_ADMIN_PROTECTED");

        const activeAdmins = acmeUsers.filter(
            (u) => u.status === "active" && String(u.roleId) === String(acmeAdminRoleId)
        );
        assert.equal(activeAdmins.length, 1);
    });
});
