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
const { getAuditLogModel } = require("../utils/rbacModels");
const { recordAudit, sanitizeAuditDetails } = require("../services/audit.service");
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

function createMockConnection(dbName, readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachTenantStores(conn, { users = [], roles = [], invitations = [], features = [], auditLogs = [] }) {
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
    User.findOne = (q = {}) => ({
        lean: async () => users.find((u) => u.email === q.email) || null
    });
    User.countDocuments = async (query = {}) =>
        users.filter((u) => {
            if (query.status && u.status !== query.status) return false;
            if (query.roleId && String(u.roleId) !== String(query.roleId)) return false;
            if (query.$or) {
                return query.$or.some((clause) => {
                    if (clause.roleId) return String(u.roleId) === String(clause.roleId);
                    if (clause.roleId === null && clause.role) return !u.roleId && u.role === clause.role;
                    return false;
                });
            }
            return true;
        }).length;
    User.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const item of list) {
            const doc = { _id: new mongoose.Types.ObjectId(), ...item };
            users.push(doc);
            created.push(doc);
        }
        return Array.isArray(input) ? created : created[0];
    };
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
    User.findByIdAndDelete = async (id) => {
        const idx = users.findIndex((u) => String(u._id) === String(id));
        return idx === -1 ? null : users.splice(idx, 1)[0];
    };

    const matchRole = (r, q) => {
        if (q._id?.$ne && String(r._id) === String(q._id.$ne)) return false;
        if (q.$or) {
            return q.$or.some((c) => {
                if (c.slug && r.slug === c.slug) return true;
                if (c.name instanceof RegExp && c.name.test(r.name)) return true;
                return false;
            });
        }
        if (q.slug && r.slug !== q.slug) return false;
        if (q.isSystem !== undefined && r.isSystem !== q.isSystem) return false;
        if (q.status && r.status !== q.status) return false;
        return true;
    };

    Role.findById = (id) => ({
        select: () => ({ lean: async () => roles.find((r) => String(r._id) === String(id)) || null }),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });
    Role.findOne = (q = {}) => ({
        select: () => ({ lean: async () => roles.find((r) => matchRole(r, q)) || null }),
        lean: async () => roles.find((r) => matchRole(r, q)) || null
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
        return idx === -1 ? null : roles.splice(idx, 1)[0];
    };

    Invitation.countDocuments = async (q = {}) =>
        invitations.filter(
            (i) => (!q.roleId || String(i.roleId) === String(q.roleId)) && (!q.status || i.status === q.status)
        ).length;
    Invitation.findById = (id) => ({
        lean: async () => invitations.find((i) => String(i._id) === String(id)) || null
    });
    Invitation.findOne = (q = {}) => {
        const match = () =>
            invitations.find(
                (i) =>
                    (!q.tokenHash || i.tokenHash === q.tokenHash) &&
                    (!q.email || i.email === q.email) &&
                    (!q.status || i.status === q.status)
            ) || null;
        return {
            select: () => ({ lean: async () => match() }),
            lean: async () => match(),
            then: (res, rej) => Promise.resolve(match()).then(res, rej)
        };
    };
    Invitation.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = [];
        for (const p of list) {
            const doc = new Invitation(p);
            await doc.validate();
            const plain = { ...p, _id: doc._id, status: doc.status, acceptedAt: doc.acceptedAt };
            invitations.push(plain);
            created.push(plain);
        }
        return Array.isArray(input) ? created : created[0];
    };
    Invitation.findByIdAndUpdate = async (id, { $set }) => {
        const idx = invitations.findIndex((i) => String(i._id) === String(id));
        if (idx === -1) return null;
        invitations[idx] = { ...invitations[idx], ...$set };
        return invitations[idx];
    };
    Invitation.findByIdAndDelete = async (id) => {
        const idx = invitations.findIndex((i) => String(i._id) === String(id));
        return idx === -1 ? null : invitations.splice(idx, 1)[0];
    };
    Invitation.findOneAndUpdate = (f, { $set }) => {
        const exec = async () => {
            const idx = invitations.findIndex(
                (i) =>
                    (!f._id || String(i._id) === String(f._id)) &&
                    (!f.tokenHash || i.tokenHash === f.tokenHash) &&
                    (!f.status || i.status === f.status) &&
                    (!f.expiresAt?.$gt || (i.expiresAt instanceof Date && i.expiresAt > f.expiresAt.$gt))
            );
            if (idx === -1) return null;
            invitations[idx] = { ...invitations[idx], ...$set };
            return invitations[idx];
        };
        return { lean: exec, then: (r, e) => exec().then(r, e) };
    };

    FeatureFlag.findOne = (q = {}) => ({
        select: () => ({ lean: async () => features.find((f) => f.key === q.key) || null }),
        lean: async () => features.find((f) => f.key === q.key) || null
    });
    FeatureFlag.findOneAndUpdate = ({ key }, { $set }) => ({
        lean: async () => {
            const idx = features.findIndex((f) => f.key === key);
            const nextDoc = {
                ...(idx !== -1 ? features[idx] : { _id: new mongoose.Types.ObjectId() }),
                ...$set,
                updatedAt: new Date()
            };
            if (idx !== -1) features[idx] = nextDoc;
            else features.push(nextDoc);
            return nextDoc;
        }
    });
    FeatureFlag.deleteOne = async ({ key }) => {
        const idx = features.findIndex((f) => f.key === key);
        if (idx !== -1) features.splice(idx, 1);
    };

    return { User, Role, Invitation, FeatureFlag, AuditLog };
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

describe("Week 3 Phase 7: Tenant-Scoped Audit Logging & RBAC Security (Mocked DB)", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let acmeConn;
    let globexConn;
    let acmeRoles;
    let acmeUsers;
    let acmeInvitations;
    let acmeFeatures;
    let acmeAuditLogs;
    let globexAuditLogs;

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
                _id: acmeViewerRoleId,
                name: "Viewer",
                slug: "viewer",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                isSystem: true,
                status: "active"
            }
        ];
        acmeUsers = [
            { _id: acmeAdminId, name: "Acme Admin", email: "admin@acme.com", role: "admin", roleId: acmeAdminRoleId, status: "active" },
            { _id: acmeViewerId, name: "Acme Viewer", email: "viewer@acme.com", role: "viewer", roleId: acmeViewerRoleId, status: "active" }
        ];
        acmeInvitations = [];
        acmeFeatures = [
            { _id: new mongoose.Types.ObjectId(), key: "custom_roles", enabled: true },
            { _id: new mongoose.Types.ObjectId(), key: "user_invitations", enabled: true }
        ];
        acmeAuditLogs = [];
        globexAuditLogs = [];

        acmeConn = createMockConnection("tenantos_acme");
        globexConn = createMockConnection("tenantos_globex");

        attachTenantStores(acmeConn, {
            users: acmeUsers,
            roles: acmeRoles,
            invitations: acmeInvitations,
            features: acmeFeatures,
            auditLogs: acmeAuditLogs
        });
        attachTenantStores(globexConn, {
            users: [],
            roles: [],
            invitations: [],
            features: [],
            auditLogs: globexAuditLogs
        });

        Tenant.findOne = (q) => ({ select: () => ({ lean: async () => TENANTS[q.subdomain] || null }) });
        tenantConnectionManager.getTenantConnection = async (t) =>
            t.tenantId === "tenant_acme" ? acmeConn : globexConn;
    });

    afterEach(() => {
        Tenant.findOne = originalFindOne;
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
    });

    it("Audit Model & Isolation: validates required fields, blocks updates/deletes, rejects master DB, and sanitizes details", async () => {
        // Master DB rejected
        const masterConn = createMockConnection("tenantos_master", 1);
        assert.throws(
            () => getAuditLogModel({ tenant: TENANTS.acme, tenantConnection: masterConn }),
            { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
        );

        // Model isolated per tenant & zero global registration
        const AcmeAudit = getAuditLogModel({ tenant: TENANTS.acme, tenantConnection: acmeConn });
        const GlobexAudit = getAuditLogModel({ tenant: TENANTS.globex, tenantConnection: globexConn });
        assert.notStrictEqual(AcmeAudit, GlobexAudit);
        assert.equal(mongoose.models.AuditLog, undefined);

        // Append-only hooks block updates & deletes
        await assert.rejects(
            () => AcmeAudit.updateOne({ _id: new mongoose.Types.ObjectId() }, { action: "ROLE_DELETED" }),
            { code: "AUDIT_LOG_IMMUTABLE" }
        );
        await assert.rejects(
            () => AcmeAudit.deleteOne({ _id: new mongoose.Types.ObjectId() }),
            { code: "AUDIT_LOG_IMMUTABLE" }
        );
        await assert.rejects(
            () => AcmeAudit.findOneAndDelete({ _id: new mongoose.Types.ObjectId() }),
            { code: "AUDIT_LOG_IMMUTABLE" }
        );

        // Sensitive details stripped; actor comes from req.user, never body/headers
        const sanitized = sanitizeAuditDetails({
            roleName: "Auditor",
            password: "secret",
            passwordHash: "$2b$12$...",
            token: "raw-token",
            tokenHash: "abc",
            jwt: "eyJ..."
        });
        assert.deepEqual(sanitized, { roleName: "Auditor" });

        const saved = await recordAudit({
            req: {
                tenant: TENANTS.acme,
                tenantConnection: acmeConn,
                user: { userId: acmeAdminId.toString(), tenantId: "tenant_acme" },
                body: { actorId: acmeViewerId.toString(), tenantId: "tenant_globex" }
            },
            actorId: acmeViewerId.toString(),
            action: "ROLE_CREATED",
            targetType: "Role",
            targetId: acmeAdminRoleId,
            details: { roleName: "Auditor", password: "leak" }
        });
        assert.equal(String(saved.actorId), acmeAdminId.toString());
        assert.ok(saved.createdAt instanceof Date);
        assert.equal("password" in saved.details, false);
        assert.equal(globexAuditLogs.length, 0);
    });

    it("Records all 10 sensitive RBAC audit events across Roles, Invitations, User Role Assignment, and Feature Flags", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });

        // 1. ROLE_CREATED
        const createdRoleRes = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "Support", permissions: ["dashboard.view", "users.view"] })
        });
        assert.equal(createdRoleRes.status, 201);
        const supportRoleId = createdRoleRes.body.data.role.id;

        // 2 & 3. ROLE_UPDATED + PERMISSIONS_CHANGED
        const updatedRoleRes = await requestJson(baseUrl, `/api/roles/${supportRoleId}`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                description: "Updated support scope",
                permissions: ["dashboard.view", "users.view", "projects.view"]
            })
        });
        assert.equal(updatedRoleRes.status, 200);

        // 4. ROLE_DELETED
        const deletedRoleRes = await requestJson(baseUrl, `/api/roles/${supportRoleId}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(deletedRoleRes.status, 200);

        // 5. USER_INVITED
        const inviteRes = await requestJson(baseUrl, "/api/invitations", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ email: "invitee1@acme.com", roleId: acmeViewerRoleId.toString() })
        });
        assert.equal(inviteRes.status, 201);

        // 6. INVITATION_REVOKED
        const revokeRes = await requestJson(baseUrl, `/api/invitations/${inviteRes.body.data.invitation.id}`, {
            method: "DELETE",
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(revokeRes.status, 200);

        // 7. INVITATION_ACCEPTED
        const rawAcceptToken = crypto.randomBytes(32).toString("hex");
        acmeInvitations.push({
            _id: new mongoose.Types.ObjectId(),
            email: "invitee2@acme.com",
            roleId: acmeViewerRoleId,
            tokenHash: hashInvitationToken(rawAcceptToken),
            status: "pending",
            expiresAt: new Date(Date.now() + 3600 * 1000),
            invitedBy: acmeAdminId,
            acceptedAt: null
        });
        const acceptRes = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: rawAcceptToken,
                email: "invitee2@acme.com",
                name: "Invitee Two",
                password: "StrongPassword123!"
            })
        });
        assert.equal(acceptRes.status, 201);

        // 8. USER_ROLE_CHANGED
        const roleChangeRes = await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ roleId: acmeAdminRoleId.toString() })
        });
        assert.equal(roleChangeRes.status, 200);

        // 9 & 10. FEATURE_DISABLED & FEATURE_ENABLED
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

        const enableRes = await requestJson(baseUrl, "/api/features/custom_roles", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ enabled: true })
        });
        assert.equal(enableRes.status, 200);

        const recordedActions = acmeAuditLogs.map((a) => a.action);
        assert.deepEqual(recordedActions, [
            "ROLE_CREATED",
            "ROLE_UPDATED",
            "PERMISSIONS_CHANGED",
            "ROLE_DELETED",
            "USER_INVITED",
            "INVITATION_REVOKED",
            "INVITATION_ACCEPTED",
            "USER_ROLE_CHANGED",
            "FEATURE_DISABLED",
            "FEATURE_ENABLED"
        ]);

        // Verify Permission change details & User role change details + zero secrets persisted
        const permLog = acmeAuditLogs.find((a) => a.action === "PERMISSIONS_CHANGED");
        assert.deepEqual(permLog.details.previousPermissions, ["dashboard.view", "users.view"]);
        assert.deepEqual(permLog.details.newPermissions, ["dashboard.view", "users.view", "projects.view"]);
        assert.equal(String(permLog.actorId), acmeAdminId.toString());

        const roleChangeLog = acmeAuditLogs.find((a) => a.action === "USER_ROLE_CHANGED");
        assert.equal(String(roleChangeLog.details.previousRoleId), acmeViewerRoleId.toString());
        assert.equal(String(roleChangeLog.details.newRoleId), acmeAdminRoleId.toString());

        const serializedLogs = JSON.stringify(acmeAuditLogs);
        assert.equal(serializedLogs.includes(rawAcceptToken), false);
        assert.equal(serializedLogs.includes("StrongPassword123!"), false);
        assert.equal(serializedLogs.includes(adminToken), false);
        assert.equal(globexAuditLogs.length, 0);
    });

    it("Fail-Closed & No False Audits: rolls back writes when audit write fails and ignores failed business ops", async () => {
        const adminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const viewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // Failed authorization attempt must NOT produce audit log
        const deniedRes = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${viewerToken}`
            },
            body: JSON.stringify({ name: "Unauthorized Role", permissions: ["dashboard.view"] })
        });
        assert.equal(deniedRes.status, 403);
        assert.equal(acmeAuditLogs.length, 0);

        // Simulate AuditLog persistence failure -> role creation, role update, and feature toggle roll back!
        const AuditLog = acmeConn.models.AuditLog;
        AuditLog.create = async () => {
            const err = new Error("Simulated audit collection write outage");
            err.name = "MongoNetworkError";
            throw err;
        };

        const initialRoleCount = acmeRoles.length;
        const failedCreateRes = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ name: "Rolled Back Role", permissions: ["dashboard.view"] })
        });
        assert.equal(failedCreateRes.status, 503);
        assert.equal(acmeRoles.length, initialRoleCount);

        const failedFlagRes = await requestJson(baseUrl, "/api/features/custom_roles", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ enabled: false })
        });
        assert.equal(failedFlagRes.status, 503);
        assert.equal(acmeFeatures.find((f) => f.key === "custom_roles").enabled, true);
    });
});
