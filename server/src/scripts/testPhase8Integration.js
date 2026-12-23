const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const mongoose = require("mongoose");

const execFileAsync = promisify(execFile);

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
const { PERMISSION_CATALOGUE, VALID_PERMISSION_KEYS } = require("../constants/permissions");
const { hashInvitationToken } = require("../models/Invitation");
const { hashPassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");
const userRoleService = require("../services/userRole.service");
const { app } = require("../server");

function createMockConnection(dbName, readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachStores(conn, { users = [], roles = [], invitations = [], features = [], auditLogs = [] }) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
    const Invitation = conn.models.Invitation || conn.model("Invitation", InvitationSchema);
    const FeatureFlag = conn.models.FeatureFlag || conn.model("FeatureFlag", FeatureFlagSchema);
    const AuditLog = conn.models.AuditLog || conn.model("AuditLog", AuditLogSchema);

    const matchesRegex = (value, pattern) => {
        if (pattern instanceof RegExp) return pattern.test(String(value || ""));
        return String(value || "") === String(pattern);
    };

    const filterUsers = (query = {}) =>
        users.filter((u) => {
            if (query.status && u.status !== query.status) return false;
            if (Array.isArray(query.$or)) {
                return query.$or.some(
                    (branch) =>
                        (branch.name && matchesRegex(u.name, branch.name)) ||
                        (branch.email && matchesRegex(u.email, branch.email))
                );
            }
            return true;
        });

    User.find = (query = {}) => {
        let skipped = 0;
        let limited = Infinity;
        return {
            select() { return this; },
            sort() { return this; },
            skip(n) { skipped = n; return this; },
            limit(n) { limited = n; return this; },
            lean: async () =>
                filterUsers(query)
                    .slice(skipped, skipped + limited)
                    .map(({ passwordHash: _ignored, ...safe }) => safe)
        };
    };
    const makeSelectResult = (val) => ({
        lean: async () => val,
        then: (resolve, reject) => Promise.resolve(val).then(resolve, reject)
    });

    User.countDocuments = async (query = {}) => filterUsers(query).length;
    User.findById = (id) => ({
        select: () => makeSelectResult(users.find((u) => String(u._id) === String(id)) || null)
    });
    User.findOne = (query = {}) => ({
        select: async () => users.find((u) => u.email === query.email) || null,
        lean: async () => users.find((u) => u.email === query.email) || null
    });

    Role.find = (query = {}) => ({
        select() { return this; },
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        lean: async () => {
            if (query._id?.$in) {
                const ids = new Set(query._id.$in.map(String));
                return roles.filter((r) => ids.has(String(r._id)));
            }
            return [...roles];
        }
    });
    Role.findById = (id) => ({
        select: () => makeSelectResult(roles.find((r) => String(r._id) === String(id)) || null),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });
    Role.findOne = (query = {}) => {
        const match =
            roles.find(
                (r) =>
                    (query._id ? String(r._id) === String(query._id) : r.slug === query.slug) &&
                    (!query.status || r.status === query.status)
            ) || null;
        return {
            select: () => makeSelectResult(match),
            lean: async () => match
        };
    };
    Role.countDocuments = async () => roles.length;

    Invitation.findOne = (query = {}) => ({
        select: () => ({
            lean: async () =>
                invitations.find((inv) =>
                    query.tokenHash ? inv.tokenHash === query.tokenHash : String(inv._id) === String(query._id)
                ) || null
        }),
        lean: async () =>
            invitations.find((inv) =>
                query.tokenHash ? inv.tokenHash === query.tokenHash : String(inv._id) === String(query._id)
            ) || null
    });
    FeatureFlag.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => features.find((f) => f.key === query.key) || null
        }),
        lean: async () => features.find((f) => f.key === query.key) || null
    });
    AuditLog.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        auditLogs.push(...list);
        return input;
    };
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
    },
    suspended: {
        _id: "675a00000000000000000003",
        tenantId: "tenant_suspended",
        companyName: "Suspended Corp",
        subdomain: "suspended",
        databaseName: "tenantos_suspended",
        status: "inactive"
    }
};

describe("Week 3 Phase 8 & 9: API Completion, 15 Security Scenarios & Env Hardening", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeLimitedCreatorRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeInactiveRoleId = new mongoose.Types.ObjectId();
    const globexViewerRoleId = new mongoose.Types.ObjectId();

    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeCreatorId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();
    const acmeInactiveRoleUserId = new mongoose.Types.ObjectId();
    const globexViewerId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeConn;
    let globexConn;
    let acmeInviteToken;
    let hashedPassword;

    before(async () => {
        hashedPassword = await hashPassword("StrongPass123!");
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
        if (server) await new Promise((resolve) => server.close(resolve));
    });

    beforeEach(() => {
        acmeInviteToken = crypto.randomBytes(32).toString("hex");
        acmeConn = createMockConnection("tenantos_acme");
        globexConn = createMockConnection("tenantos_globex");

        attachStores(acmeConn, {
            users: [
                {
                    _id: acmeAdminId,
                    name: "Acme Admin",
                    email: "admin@acme.com",
                    passwordHash: hashedPassword,
                    role: "admin",
                    roleId: acmeAdminRoleId,
                    status: "active"
                },
                {
                    _id: acmeCreatorId,
                    name: "Role Creator",
                    email: "creator@acme.com",
                    passwordHash: hashedPassword,
                    role: "viewer",
                    roleId: acmeLimitedCreatorRoleId,
                    status: "active"
                },
                {
                    _id: acmeViewerId,
                    name: "Acme Viewer",
                    email: "viewer@acme.com",
                    passwordHash: hashedPassword,
                    role: "viewer",
                    roleId: acmeViewerRoleId,
                    status: "active"
                },
                {
                    _id: acmeInactiveRoleUserId,
                    name: "Paused User",
                    email: "paused@acme.com",
                    passwordHash: hashedPassword,
                    role: "viewer",
                    roleId: acmeInactiveRoleId,
                    status: "inactive"
                }
            ],
            roles: [
                {
                    _id: acmeAdminRoleId,
                    name: "Admin",
                    slug: "admin",
                    permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                    isSystem: true,
                    status: "active"
                },
                {
                    _id: acmeLimitedCreatorRoleId,
                    name: "Limited Creator",
                    slug: "limited-creator",
                    permissions: ["dashboard.view", "roles.view", "roles.create"],
                    isSystem: false,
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
                    name: "Suspended Role",
                    slug: "suspended-role",
                    permissions: ["dashboard.view", "users.view"],
                    isSystem: false,
                    status: "inactive"
                }
            ],
            invitations: [
                {
                    _id: new mongoose.Types.ObjectId(),
                    email: "invitee@acme.com",
                    roleId: acmeViewerRoleId,
                    tokenHash: hashInvitationToken(acmeInviteToken),
                    status: "pending",
                    expiresAt: new Date(Date.now() + 3600000)
                }
            ],
            features: [
                { key: "custom_roles", enabled: true },
                { key: "user_invitations", enabled: true }
            ]
        });

        attachStores(globexConn, {
            users: [
                {
                    _id: globexViewerId,
                    name: "Globex Viewer",
                    email: "viewer@globex.com",
                    passwordHash: hashedPassword,
                    role: "viewer",
                    roleId: globexViewerRoleId,
                    status: "active"
                }
            ],
            roles: [
                {
                    _id: globexViewerRoleId,
                    name: "Viewer",
                    slug: "viewer",
                    permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                    isSystem: true,
                    status: "active"
                }
            ],
            invitations: [],
            features: [
                { key: "custom_roles", enabled: true },
                { key: "user_invitations", enabled: true }
            ]
        });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("serves GET /api/permissions (catalogue) and GET /api/users (paginated, safe, tenant-scoped)", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // Viewer lacks roles.view -> 403 FORBIDDEN on GET /api/permissions
        const viewerPermRes = await requestJson(baseUrl, "/api/permissions", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${viewerToken}` }
        });
        assert.equal(viewerPermRes.status, 403);
        assert.equal(viewerPermRes.body.code, "FORBIDDEN");

        // Admin receives full 20-key immutable catalogue
        const permRes = await requestJson(baseUrl, "/api/permissions", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(permRes.status, 200);
        assert.equal(permRes.body.data.permissions.length, PERMISSION_CATALOGUE.length);
        assert.deepEqual(permRes.body.data.keys, VALID_PERMISSION_KEYS);

        // Viewer has users.view -> lists only Acme users without passwordHash, ignoring spoofed tenantId/dbName
        const usersRes = await requestJson(
            baseUrl,
            "/api/users?search=acme&status=active&tenantId=tenant_globex&databaseName=tenantos_globex",
            {
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    "X-Tenant-Id": "tenant_globex",
                    Authorization: `Bearer ${viewerToken}`
                }
            }
        );
        assert.equal(usersRes.status, 200);
        assert.equal(usersRes.body.data.users.length, 3);
        assert.equal(usersRes.body.data.users.some((u) => u.email.includes("globex")), false);
        assert.equal(JSON.stringify(usersRes.body).includes("passwordHash"), false);
        assert.equal(usersRes.body.data.users[0].roleName, "Admin");

        // Invalid status filter rejected with 400
        const badStatusRes = await requestJson(baseUrl, "/api/users?status=super", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(badStatusRes.status, 400);
        assert.equal(badStatusRes.body.code, "VALIDATION_ERROR");
    });

    it("enforces all 15 RBAC & multi-tenant security controls", async () => {
        const acmeAdminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const acmeCreatorToken = generateAccessToken({ id: acmeCreatorId.toString(), tenantId: "tenant_acme", role: "viewer" });
        const acmeSpoofedJwtToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "admin" });
        const globexViewerToken = generateAccessToken({ id: globexViewerId.toString(), tenantId: "tenant_globex", role: "admin" });
        const inactiveRoleToken = generateAccessToken({ id: acmeInactiveRoleUserId.toString(), tenantId: "tenant_acme", role: "admin" });

        // 1. Cross-tenant user access
        const crossUsers = await requestJson(baseUrl, "/api/users", {
            headers: { "X-Tenant-Host": "globex.localhost", Authorization: `Bearer ${acmeAdminToken}` }
        });
        assert.equal(crossUsers.status, 403);
        assert.equal(crossUsers.body.code, "TENANT_MISMATCH");

        // 2. Cross-tenant role assignment (Globex roleId submitted on Acme)
        const crossRoleAssign = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeAdminToken}`
            },
            body: JSON.stringify({ roleId: globexViewerRoleId.toString() })
        });
        assert.equal(crossRoleAssign.status, 404);
        assert.equal(crossRoleAssign.body.code, "ROLE_NOT_FOUND");

        // 3. Cross-tenant invitation access (Acme invite token accepted on Globex)
        const crossInvite = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "globex.localhost" },
            body: JSON.stringify({
                token: acmeInviteToken,
                email: "invitee@acme.com",
                name: "Attacker",
                password: "StrongPassword123!"
            })
        });
        assert.equal(crossInvite.status, 400);
        assert.equal(crossInvite.body.code, "INVITATION_INVALID_TOKEN");

        // 4 & 5 & 6 & 7. Spoofed JWT role="admin", client permissions[], tenantId & databaseName
        const spoofedCreate = await requestJson(
            baseUrl,
            "/api/roles?tenantId=tenant_globex&databaseName=tenantos_globex",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost",
                    "X-Tenant-Id": "tenant_acme",
                    Authorization: `Bearer ${globexViewerToken}`
                },
                body: JSON.stringify({
                    name: "Spoofed Role",
                    tenantId: "tenant_acme",
                    databaseName: "tenantos_acme",
                    permissions: ["roles.create", "billing.manage"]
                })
            }
        );
        assert.equal(spoofedCreate.status, 403);
        assert.equal(spoofedCreate.body.code, "FORBIDDEN");

        // 8 & 9. Privilege escalation & unauthorized permission grants (creator lacks billing.manage)
        const escalation = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeCreatorToken}`
            },
            body: JSON.stringify({
                name: "Escalated Role",
                permissions: ["dashboard.view", "billing.manage"]
            })
        });
        assert.equal(escalation.status, 403);
        assert.equal(escalation.body.code, "INSUFFICIENT_PERMISSION_AUTHORITY");

        // 10. Inactive tenant access
        const inactiveTenant = await requestJson(baseUrl, "/api/users", {
            headers: { "X-Tenant-Host": "suspended.localhost", Authorization: `Bearer ${acmeAdminToken}` }
        });
        assert.equal(inactiveTenant.status, 403);
        assert.equal(inactiveTenant.body.code, "TENANT_INACTIVE");

        // 11. Inactive user/role access
        const inactiveUser = await requestJson(baseUrl, "/api/users", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${inactiveRoleToken}` }
        });
        assert.equal(inactiveUser.status, 403);
        assert.equal(inactiveUser.body.code, "FORBIDDEN");

        // 12. No passwordHash leakage on /api/auth/login & /api/auth/me
        const loginRes = await requestJson(baseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@acme.com", password: "StrongPass123!" })
        });
        assert.equal(loginRes.status, 200);
        assert.equal("passwordHash" in loginRes.body.data.user, false);

        const meRes = await requestJson(baseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${acmeSpoofedJwtToken}` }
        });
        assert.equal(meRes.status, 200);
        assert.equal("passwordHash" in meRes.body.data.user, false);
        assert.equal(meRes.body.data.user.role, "viewer");
        assert.deepEqual(meRes.body.data.user.permissions, DEFAULT_ROLE_PERMISSIONS.viewer);

        // 13. Invalid & wildcard permission keys rejected
        const invalidPerm = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeAdminToken}`
            },
            body: JSON.stringify({ name: "Wildcard", permissions: ["*"] })
        });
        assert.equal(invalidPerm.status, 400);
        assert.equal(invalidPerm.body.code, "INVALID_PERMISSION");

        // 14 & 15. Missing tenant DB context & master/mismatched connection rejection
        await assert.rejects(
            () => userRoleService.listUsers({ tenant: TENANTS.acme }),
            (err) => err.statusCode === 403 && err.code === "TENANT_DB_CONTEXT_MISSING"
        );
        await assert.rejects(
            () =>
                userRoleService.listUsers({
                    tenant: TENANTS.acme,
                    tenantConnection: createMockConnection("tenantos_master")
                }),
            (err) => err.statusCode === 403 && err.code === "TENANT_DATABASE_MISMATCH"
        );
        await assert.rejects(
            () =>
                userRoleService.listUsers({
                    tenant: TENANTS.acme,
                    tenantConnection: globexConn
                }),
            (err) => err.statusCode === 403 && err.code === "TENANT_DATABASE_MISMATCH"
        );
    });

    it("excludes localhost from TENANT_BASE_DOMAINS in production even when set in environment", async () => {
        const serverDir = path.resolve(__dirname, "../..");
        const { stdout } = await execFileAsync(
            process.execPath,
            [
                "-e",
                "const env = require('./src/config/env'); console.log(JSON.stringify(env.TENANT_BASE_DOMAINS));"
            ],
            {
                cwd: serverDir,
                env: {
                    PATH: process.env.PATH,
                    NODE_ENV: "production",
                    TENANT_HOST_SOURCE: "request",
                    TENANT_BASE_DOMAINS: "tenantos.com,app.example.com,localhost,acme.localhost",
                    JWT_ACCESS_SECRET: "ephemeral-prod-test-secret"
                }
            }
        );

        const domains = JSON.parse(stdout.trim());
        assert.equal(domains.includes("localhost"), false);
        assert.equal(domains.includes("acme.localhost"), false);
        assert.deepEqual(domains, ["tenantos.com", "app.example.com"]);
    });
});
