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
const { hashInvitationToken } = require("../models/Invitation");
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
    User.findOne = (query = {}) => ({
        lean: async () => users.find((u) => u.email === query.email) || null
    });
    User.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const item of list) {
            if (users.some((u) => u.email === item.email)) {
                const err = new Error("Duplicate user");
                err.code = 11000;
                throw err;
            }
            const doc = { _id: new mongoose.Types.ObjectId(), ...item };
            users.push(doc);
            created.push(doc);
        }
        return Array.isArray(input) ? created : created[0];
    };

    Role.findById = (id) => ({
        select: () => ({
            lean: async () => roles.find((r) => String(r._id) === String(id)) || null
        }),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });

    FeatureFlag.findOne = (query = {}) => ({
        select: () => ({
            lean: async () => features.find((f) => f.key === query.key) || null
        })
    });

    Invitation.find = () => {
        let skipN = 0;
        let limitN = 100;
        const chain = {
            select: () => chain,
            sort: () => chain,
            skip: (n) => {
                skipN = n;
                return chain;
            },
            limit: (n) => {
                limitN = n;
                return chain;
            },
            lean: async () =>
                invitations.slice(skipN, skipN + limitN).map((inv) => {
                    const clone = { ...inv };
                    delete clone.tokenHash;
                    return clone;
                })
        };
        return chain;
    };
    Invitation.countDocuments = async () => invitations.length;
    Invitation.findById = (id) => ({
        lean: async () => invitations.find((i) => String(i._id) === String(id)) || null
    });
    Invitation.findOne = (query = {}) => {
        const findMatch = () =>
            invitations.find(
                (i) =>
                    (!query.tokenHash || i.tokenHash === query.tokenHash) &&
                    (!query.email || i.email === query.email) &&
                    (!query.status || i.status === query.status)
            ) || null;
        return {
            select: () => ({
                lean: async () => findMatch()
            }),
            lean: async () => findMatch(),
            then: (resolve, reject) => Promise.resolve(findMatch()).then(resolve, reject)
        };
    };
    Invitation.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const payload of list) {
            const modelDoc = new Invitation(payload);
            await modelDoc.validate();
            const plain = {
                ...payload,
                _id: modelDoc._id,
                status: modelDoc.status,
                acceptedAt: modelDoc.acceptedAt,
                createdAt: new Date(),
                updatedAt: new Date()
            };
            invitations.push(plain);
            created.push(plain);
        }
        return Array.isArray(input) ? created : created[0];
    };
    Invitation.findByIdAndUpdate = async (id, { $set }) => {
        const idx = invitations.findIndex((i) => String(i._id) === String(id));
        if (idx === -1) return null;
        invitations[idx] = { ...invitations[idx], ...$set, updatedAt: new Date() };
        return invitations[idx];
    };
    Invitation.findOneAndUpdate = (filter, { $set }) => {
        const exec = async () => {
            const idx = invitations.findIndex((i) => {
                if (filter._id && String(i._id) !== String(filter._id)) return false;
                if (filter.tokenHash && i.tokenHash !== filter.tokenHash) return false;
                if (filter.status && i.status !== filter.status) return false;
                if (filter.expiresAt?.$gt && !(i.expiresAt instanceof Date && i.expiresAt > filter.expiresAt.$gt)) {
                    return false;
                }
                return true;
            });
            if (idx === -1) return null;
            invitations[idx] = { ...invitations[idx], ...$set, updatedAt: new Date() };
            return invitations[idx];
        };
        return {
            lean: exec,
            then: (resolve, reject) => exec().then(resolve, reject)
        };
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

describe("Week 3 Phase 6B: User Invitation APIs (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeInviterRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeInviterId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeInvitations;
    let acmeUsers;
    let globexInvitations;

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
        acmeInvitations = [];
        globexInvitations = [];
        acmeUsers = [
            { _id: acmeAdminId, email: "admin@acme.com", role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeInviterId, email: "hr@acme.com", role: "manager", roleId: acmeInviterRoleId, status: "active" }
        ];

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
                _id: acmeInviterRoleId,
                name: "Recruiter",
                slug: "recruiter",
                permissions: ["dashboard.view", "users.view", "users.invite"],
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
            }
        ];

        const acmeConn = createMockConnection("tenantos_acme");
        const globexConn = createMockConnection("tenantos_globex");
        attachStores(acmeConn, {
            users: acmeUsers,
            roles: acmeRoles,
            invitations: acmeInvitations,
            features: [{ key: "user_invitations", enabled: true }]
        });
        attachStores(globexConn, {
            users: [],
            roles: [],
            invitations: globexInvitations,
            features: [{ key: "user_invitations", enabled: true }]
        });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("creates hashed-only invitations, hides raw token/hash in API responses, blocks privilege escalation, and revokes pending invites", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const recruiterToken = generateAccessToken({ id: acmeInviterId.toString(), tenantId: "tenant_acme", role: "manager" });

        // Recruiter cannot invite someone as Admin (exceeds authority)
        const escalateInvite = await requestJson(baseUrl, "/api/invitations", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${recruiterToken}`
            },
            body: JSON.stringify({ email: "newbie@acme.com", roleId: acmeAdminRoleId.toString() })
        });
        assert.equal(escalateInvite.status, 403);
        assert.equal(escalateInvite.body.code, "INSUFFICIENT_PERMISSION_AUTHORITY");

        // Admin invites Viewer
        const inviteRes = await requestJson(baseUrl, "/api/invitations", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ email: "NewUser@Acme.com", roleId: acmeViewerRoleId.toString() })
        });
        assert.equal(inviteRes.status, 201);
        assert.equal(inviteRes.body.data.emailDelivery.sent, false);
        assert.equal("token" in inviteRes.body.data.invitation, false);
        assert.equal("tokenHash" in inviteRes.body.data.invitation, false);
        assert.equal(acmeInvitations.length, 1);
        assert.match(acmeInvitations[0].tokenHash, /^[a-f0-9]{64}$/);

        // List hides tokenHash and raw token
        const listRes = await requestJson(baseUrl, "/api/invitations", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.data.invitations.length, 1);
        assert.equal("tokenHash" in listRes.body.data.invitations[0], false);

        // Revoke pending invitation
        const revokeRes = await requestJson(baseUrl, `/api/invitations/${inviteRes.body.data.invitation.id}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(revokeRes.status, 200);
        assert.equal(revokeRes.body.data.invitation.status, "revoked");
    });

    it("handles acceptance, email mismatch, expired/revoked/reused tokens, cross-tenant rejection, and concurrent race", async () => {
        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = hashInvitationToken(rawToken);
        const inviteId = new mongoose.Types.ObjectId();

        acmeInvitations.push({
            _id: inviteId,
            email: "alice@acme.com",
            roleId: acmeViewerRoleId,
            tokenHash,
            status: "pending",
            expiresAt: new Date(Date.now() + 3600 * 1000),
            invitedBy: acmeAdminId,
            acceptedAt: null
        });

        // Cross-tenant acceptance on Globex fails safely
        const crossAccept = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "globex.localhost" },
            body: JSON.stringify({
                token: rawToken,
                email: "alice@acme.com",
                name: "Alice",
                password: "StrongPassword123!"
            })
        });
        assert.equal(crossAccept.status, 400);
        assert.equal(crossAccept.body.code, "INVITATION_INVALID_TOKEN");

        // Email mismatch fails
        const mismatchRes = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: rawToken,
                email: "eve@acme.com",
                name: "Eve",
                password: "StrongPassword123!"
            })
        });
        assert.equal(mismatchRes.status, 403);
        assert.equal(mismatchRes.body.code, "INVITATION_EMAIL_MISMATCH");

        // Concurrent acceptance: exactly ONE succeeds (201) and ONE fails (409)
        const [acc1, acc2] = await Promise.all([
            requestJson(baseUrl, "/api/invitations/accept", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
                body: JSON.stringify({
                    token: rawToken,
                    email: "alice@acme.com",
                    name: "Alice",
                    password: "StrongPassword123!"
                })
            }),
            requestJson(baseUrl, "/api/invitations/accept", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
                body: JSON.stringify({
                    token: rawToken,
                    email: "alice@acme.com",
                    name: "Alice",
                    password: "StrongPassword123!"
                })
            })
        ]);

        const statuses = [acc1.status, acc2.status].sort();
        assert.deepEqual(statuses, [201, 409]);
        assert.equal(acmeUsers.filter((u) => u.email === "alice@acme.com").length, 1);

        // Reuse already accepted token -> 409
        const reuseRes = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: rawToken,
                email: "alice@acme.com",
                name: "Alice",
                password: "StrongPassword123!"
            })
        });
        assert.equal(reuseRes.status, 409);
        assert.equal(reuseRes.body.code, "INVITATION_ALREADY_ACCEPTED");

        // Expired token -> 400 INVITATION_EXPIRED
        const expiredRaw = crypto.randomBytes(32).toString("hex");
        acmeInvitations.push({
            _id: new mongoose.Types.ObjectId(),
            email: "expired@acme.com",
            roleId: acmeViewerRoleId,
            tokenHash: hashInvitationToken(expiredRaw),
            status: "pending",
            expiresAt: new Date(Date.now() - 60000),
            invitedBy: acmeAdminId,
            acceptedAt: null
        });
        const expiredRes = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: expiredRaw,
                email: "expired@acme.com",
                name: "Expired",
                password: "StrongPassword123!"
            })
        });
        assert.equal(expiredRes.status, 400);
        assert.equal(expiredRes.body.code, "INVITATION_EXPIRED");

        // Revoked token -> 409 INVITATION_REVOKED
        const revokedRaw = crypto.randomBytes(32).toString("hex");
        acmeInvitations.push({
            _id: new mongoose.Types.ObjectId(),
            email: "revoked@acme.com",
            roleId: acmeViewerRoleId,
            tokenHash: hashInvitationToken(revokedRaw),
            status: "revoked",
            expiresAt: new Date(Date.now() + 60000),
            invitedBy: acmeAdminId,
            acceptedAt: null
        });
        const revokedRes = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: revokedRaw,
                email: "revoked@acme.com",
                name: "Revoked",
                password: "StrongPassword123!"
            })
        });
        assert.equal(revokedRes.status, 409);
        assert.equal(revokedRes.body.code, "INVITATION_REVOKED");
    });
});
