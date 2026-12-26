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

const Tenant = require("../../models/Tenant");
const UserSchema = require("../../models/User");
const RoleSchema = require("../../models/Role");
const InvitationSchema = require("../../models/Invitation");
const { hashInvitationToken } = require("../../models/Invitation");
const FeatureFlagSchema = require("../../models/FeatureFlag");
const AuditLogSchema = require("../../models/AuditLog");
const TenantUsageSchema = require("../../models/TenantUsage");
const tenantConnectionManager = require("../../config/tenantConnectionManager");
const { DEFAULT_ROLE_PERMISSIONS } = require("../../constants/defaultRolePermissions");
const { USAGE_METRICS, USAGE_SYNC_STATUS } = require("../../constants/billing");
const { generateAccessToken } = require("../../utils/token");
const { hashPassword } = require("../../utils/password");
const { getUtcDayWindow } = require("../../services/usageTracking.service");
const {
    USAGE_PROMISE_SYMBOL,
    defaultShouldCountResponse,
    drainPendingUsageWrites,
    getPendingUsageWriteCount,
    createUsageTrackingMiddleware,
    trackBillableUsage
} = require("../../middleware/trackBillableUsage");
const { app } = require("../../server");

function createMockConnection(dbName) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: 1, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

function attachTenantStores(conn, {
    users = [],
    roles = [],
    invitations = [],
    features = [],
    auditLogs = []
}) {
    const User = conn.models.User || conn.model("User", UserSchema);
    const Role = conn.models.Role || conn.model("Role", RoleSchema);
    const Invitation = conn.models.Invitation || conn.model("Invitation", InvitationSchema);
    const FeatureFlag = conn.models.FeatureFlag || conn.model("FeatureFlag", FeatureFlagSchema);
    const AuditLog = conn.models.AuditLog || conn.model("AuditLog", AuditLogSchema);

    const makeSelect = (val) => ({
        lean: async () => val,
        then: (resolve, reject) => Promise.resolve(val).then(resolve, reject)
    });

    AuditLog.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = list.map((item) => ({ _id: new mongoose.Types.ObjectId(), ...item }));
        auditLogs.push(...created);
        return Array.isArray(input) ? created : created[0];
    };

    User.find = () => ({
        select() { return this; },
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        lean: async () => users.map(({ passwordHash: _ignored, ...safe }) => safe)
    });
    User.countDocuments = async (query = {}) => {
        if (query.$or) {
            return users.filter((u) => u.status === (query.status || u.status) && u.role === "admin").length;
        }
        if (query.roleId) {
            return users.filter((u) => String(u.roleId) === String(query.roleId)).length;
        }
        return users.length;
    };
    User.findById = (id) => ({
        select: () => makeSelect(users.find((u) => String(u._id) === String(id)) || null)
    });
    User.findOne = (query = {}) => {
        const match = () => users.find((u) => u.email === query.email) || null;
        return {
            select: () => ({
                lean: async () => match(),
                then: (resolve, reject) => Promise.resolve(match()).then(resolve, reject)
            }),
            lean: async () => match()
        };
    };
    User.findOneAndUpdate = (filter, { $set }) => {
        const exec = async () => {
            const idx = users.findIndex((u) => String(u._id) === String(filter._id));
            if (idx === -1) return null;
            users[idx] = { ...users[idx], ...$set, updatedAt: new Date() };
            return users[idx];
        };
        return {
            select: () => ({ lean: exec })
        };
    };
    User.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = list.map((item) => ({ _id: new mongoose.Types.ObjectId(), ...item }));
        users.push(...created);
        return Array.isArray(input) ? created : created[0];
    };

    Role.find = () => ({
        select() { return this; },
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        lean: async () => [...roles]
    });
    Role.countDocuments = async () => roles.length;
    Role.findById = (id) => ({
        select: () => makeSelect(roles.find((r) => String(r._id) === String(id)) || null),
        lean: async () => roles.find((r) => String(r._id) === String(id)) || null
    });
    Role.findOne = (query = {}) => {
        const findMatch = () =>
            roles.find((r) => {
                if (query._id?.$ne && String(r._id) === String(query._id.$ne)) return false;
                if (query._id && !query._id.$ne && String(r._id) !== String(query._id)) return false;
                if (query.$or) {
                    return query.$or.some(
                        (branch) =>
                            (branch.slug && r.slug === branch.slug) ||
                            (branch.name instanceof RegExp && branch.name.test(r.name))
                    );
                }
                if (query.slug && r.slug !== query.slug) return false;
                if (query.status && r.status !== query.status) return false;
                return true;
            }) || null;
        return {
            select: () => makeSelect(findMatch()),
            lean: async () => findMatch()
        };
    };
    Role.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = list.map((item) => ({
            _id: new mongoose.Types.ObjectId(),
            ...item,
            createdAt: new Date(),
            updatedAt: new Date()
        }));
        roles.push(...created);
        return Array.isArray(input) ? created : created[0];
    };
    Role.findOneAndUpdate = (filter, { $set }) => ({
        lean: async () => {
            const idx = roles.findIndex((r) => String(r._id) === String(filter._id));
            if (idx === -1) return null;
            roles[idx] = { ...roles[idx], ...$set, updatedAt: new Date() };
            return roles[idx];
        }
    });
    Role.findOneAndDelete = (filter) => ({
        lean: async () => {
            const idx = roles.findIndex((r) => String(r._id) === String(filter._id));
            if (idx === -1) return null;
            const [removed] = roles.splice(idx, 1);
            return removed;
        }
    });

    Invitation.find = () => {
        const chain = {
            select: () => chain,
            sort: () => chain,
            skip: () => chain,
            limit: () => chain,
            lean: async () => invitations.map(({ tokenHash: _ignored, ...safe }) => safe)
        };
        return chain;
    };
    Invitation.countDocuments = async (query = {}) => {
        if (query.roleId) {
            return invitations.filter(
                (i) => String(i.roleId) === String(query.roleId) && (!query.status || i.status === query.status)
            ).length;
        }
        return invitations.length;
    };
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
            select: () => ({ lean: async () => findMatch() }),
            lean: async () => findMatch(),
            then: (resolve, reject) => Promise.resolve(findMatch()).then(resolve, reject)
        };
    };
    Invitation.create = async (input) => {
        const list = Array.isArray(input) ? input : [input];
        const created = list.map((item) => ({
            _id: new mongoose.Types.ObjectId(),
            ...item,
            createdAt: new Date(),
            updatedAt: new Date()
        }));
        invitations.push(...created);
        return Array.isArray(input) ? created : created[0];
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

function installMasterUsageMock(records) {
    Object.defineProperty(mongoose.connection, "readyState", { value: 1, configurable: true });
    Object.defineProperty(mongoose.connection, "name", { value: "tenantos_master", configurable: true });

    const TenantUsage =
        mongoose.connection.models.TenantUsage ||
        mongoose.connection.model("TenantUsage", TenantUsageSchema);

    TenantUsage.findOneAndUpdate = async (filter, update, options = {}) => {
        const idx = records.findIndex(
            (r) =>
                r.tenantId === filter.tenantId &&
                r.metric === filter.metric &&
                r.periodStart.getTime() === filter.periodStart.getTime() &&
                r.periodEnd.getTime() === filter.periodEnd.getTime() &&
                r.syncStatus === filter.syncStatus
        );

        if (idx !== -1) {
            records[idx] = {
                ...records[idx],
                quantity: records[idx].quantity + (update.$inc?.quantity || 0)
            };
            return { ...records[idx] };
        }

        if (!options.upsert) return null;

        const created = {
            _id: new mongoose.Types.ObjectId(),
            tenantId: filter.tenantId,
            metric: filter.metric,
            periodStart: filter.periodStart,
            periodEnd: filter.periodEnd,
            syncStatus: "pending",
            quantity: update.$inc?.quantity || 0
        };
        records.push(created);
        return { ...created };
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
                // Allow finish listeners' microtasks to settle before assertions.
                setImmediate(() => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body: raw ? JSON.parse(raw) : null
                    });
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

describe("Week 4 Phase 2: Usage Tracking Middleware & Mounted Routes", () => {
    const originalFindOne = Tenant.findOne;
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
    const originalReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "readyState");
    const originalNameDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "name");

    const acmeAdminRoleId = new mongoose.Types.ObjectId();
    const acmeViewerRoleId = new mongoose.Types.ObjectId();
    const globexAdminRoleId = new mongoose.Types.ObjectId();
    const acmeAdminId = new mongoose.Types.ObjectId();
    const acmeViewerId = new mongoose.Types.ObjectId();
    const globexAdminId = new mongoose.Types.ObjectId();

    let server;
    let baseUrl;
    let usageRecords;
    let acmeConn;
    let globexConn;
    let acmeFeatures;
    let acmeInvitations;
    let passwordHash;
    let customMasterUpdateHook;
    let customMasterFindOneHook;

    before(async () => {
        passwordHash = await hashPassword("StrongPass123!");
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
        if (originalReadyStateDesc) {
            Object.defineProperty(mongoose.connection, "readyState", originalReadyStateDesc);
        }
        if (originalNameDesc) {
            Object.defineProperty(mongoose.connection, "name", originalNameDesc);
        }
        if (server) await new Promise((resolve) => server.close(resolve));
        if (acmeConn) await acmeConn.close().catch(() => {});
        if (globexConn) await globexConn.close().catch(() => {});
    });

    beforeEach(() => {
        usageRecords = [];
        customMasterUpdateHook = null;
        customMasterFindOneHook = null;
        installMasterUsageMock(usageRecords);

        const TenantUsage = mongoose.connection.models.TenantUsage;
        const defaultUpdate = TenantUsage.findOneAndUpdate;
        TenantUsage.findOneAndUpdate = async (filter, update, options) => {
            if (typeof customMasterUpdateHook === "function") {
                return customMasterUpdateHook(filter, update, options, defaultUpdate);
            }
            return defaultUpdate(filter, update, options);
        };
        TenantUsage.findOne = (filter) => ({
            select: () => ({
                lean: async () => {
                    if (typeof customMasterFindOneHook === "function") {
                        return customMasterFindOneHook(filter);
                    }
                    return usageRecords.find(
                        (r) =>
                            r.tenantId === filter.tenantId &&
                            r.metric === filter.metric &&
                            r.periodStart.getTime() === filter.periodStart.getTime() &&
                            r.periodEnd.getTime() === filter.periodEnd.getTime()
                    ) || null;
                }
            })
        });

        acmeFeatures = [
            { key: "custom_roles", enabled: true },
            { key: "user_invitations", enabled: true }
        ];
        acmeInvitations = [];

        acmeConn = createMockConnection("tenantos_acme");
        globexConn = createMockConnection("tenantos_globex");

        attachTenantStores(acmeConn, {
            users: [
                {
                    _id: acmeAdminId,
                    name: "Acme Admin",
                    email: "admin@acme.com",
                    passwordHash,
                    role: "admin",
                    roleId: acmeAdminRoleId,
                    status: "active"
                },
                {
                    _id: acmeViewerId,
                    name: "Acme Viewer",
                    email: "viewer@acme.com",
                    passwordHash,
                    role: "viewer",
                    roleId: acmeViewerRoleId,
                    status: "active"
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
                    _id: acmeViewerRoleId,
                    name: "Viewer",
                    slug: "viewer",
                    permissions: [...DEFAULT_ROLE_PERMISSIONS.viewer],
                    isSystem: true,
                    status: "active"
                }
            ],
            invitations: acmeInvitations,
            features: acmeFeatures
        });

        attachTenantStores(globexConn, {
            users: [
                {
                    _id: globexAdminId,
                    name: "Globex Admin",
                    email: "admin@globex.com",
                    passwordHash,
                    role: "admin",
                    roleId: globexAdminRoleId,
                    status: "active"
                }
            ],
            roles: [
                {
                    _id: globexAdminRoleId,
                    name: "Admin",
                    slug: "admin",
                    permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                    isSystem: true,
                    status: "active"
                }
            ],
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

    it("1, 2 & 3. enforces tenant context, authentication, authorization, and JWT tenant matching before counting", () => {
        const makeRes = () => ({ statusCode: 200, writableFinished: true, once() {} });

        const missingTenantErr = (() => {
            let captured;
            trackBillableUsage({ user: { userId: "u1", tenantId: "tenant_acme" }, authorization: {} }, makeRes(), (e) => {
                captured = e;
            });
            return captured;
        })();
        assert.equal(missingTenantErr.statusCode, 400);
        assert.equal(missingTenantErr.code, "TENANT_CONTEXT_MISSING");

        const inactiveTenantErr = (() => {
            let captured;
            trackBillableUsage(
                { tenant: { tenantId: "tenant_acme", status: "inactive" }, user: { userId: "u1", tenantId: "tenant_acme" }, authorization: {} },
                makeRes(),
                (e) => {
                    captured = e;
                }
            );
            return captured;
        })();
        assert.equal(inactiveTenantErr.statusCode, 403);
        assert.equal(inactiveTenantErr.code, "TENANT_INACTIVE");

        const missingAuthErr = (() => {
            let captured;
            trackBillableUsage({ tenant: { tenantId: "tenant_acme", status: "active" }, authorization: {} }, makeRes(), (e) => {
                captured = e;
            });
            return captured;
        })();
        assert.equal(missingAuthErr.statusCode, 401);
        assert.equal(missingAuthErr.code, "UNAUTHORIZED");

        const mismatchErr = (() => {
            let captured;
            trackBillableUsage(
                {
                    tenant: { tenantId: "tenant_acme", status: "active" },
                    user: { userId: "u1", tenantId: "tenant_globex" },
                    authorization: {}
                },
                makeRes(),
                (e) => {
                    captured = e;
                }
            );
            return captured;
        })();
        assert.equal(mismatchErr.statusCode, 403);
        assert.equal(mismatchErr.code, "TENANT_MISMATCH");

        const missingRbacErr = (() => {
            let captured;
            trackBillableUsage(
                {
                    tenant: { tenantId: "tenant_acme", status: "active" },
                    user: { userId: "u1", tenantId: "tenant_acme" }
                },
                makeRes(),
                (e) => {
                    captured = e;
                }
            );
            return captured;
        })();
        assert.equal(missingRbacErr.statusCode, 403);
        assert.equal(missingRbacErr.code, "FORBIDDEN");
    });

    it("4, 5 & 6. counts allowlisted billable routes strictly under resolved tenant, ignoring body/query/header spoofing", async () => {
        const acmeToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const globexToken = generateAccessToken({ id: globexAdminId.toString(), tenantId: "tenant_globex", role: "admin" });

        const acmeRolesRes = await requestJson(
            baseUrl,
            "/api/roles?tenantId=tenant_globex&databaseName=tenantos_globex&quantity=999",
            {
                method: "GET",
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    "X-Tenant-Id": "tenant_globex",
                    "X-Database-Name": "tenantos_globex",
                    Authorization: `Bearer ${acmeToken}`
                }
            }
        );
        assert.equal(acmeRolesRes.status, 200);

        const acmeFeatureRes = await requestJson(
            baseUrl,
            "/api/features?tenantId=tenant_globex",
            {
                method: "GET",
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    "X-Tenant-Id": "tenant_globex",
                    "X-Database-Name": "tenantos_globex",
                    Authorization: `Bearer ${acmeToken}`
                }
            }
        );
        assert.equal(acmeFeatureRes.status, 200);

        // Verify POST body tenant/quantity spoofing cannot alter resolved tenantId or quantity=1 in trackBillableUsage.
        const recordedBodySpoofCalls = [];
        const spoofMw = createUsageTrackingMiddleware({
            recordUsage: async (payload) => {
                recordedBodySpoofCalls.push(payload);
                return { recorded: true, outcome: "created" };
            }
        });
        const spoofApp = express();
        spoofApp.use(express.json());
        spoofApp.post(
            "/spoof-test",
            (req, _res, next) => {
                req.tenant = Object.freeze({ tenantId: "tenant_acme", status: "active" });
                req.user = Object.freeze({ userId: "u1", tenantId: "tenant_acme" });
                req.authorization = Object.freeze({ permission: "roles.create" });
                next();
            },
            spoofMw,
            (_req, res) => res.status(201).json({ ok: true })
        );
        const spoofServer = await new Promise((resolve) => {
            const s = spoofApp.listen(0, "127.0.0.1", () => resolve(s));
        });
        try {
            const spoofRes = await requestJson(
                `http://127.0.0.1:${spoofServer.address().port}`,
                "/spoof-test",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        tenantId: "tenant_globex",
                        databaseName: "tenantos_globex",
                        quantity: 500
                    })
                }
            );
            assert.equal(spoofRes.status, 201);
            assert.equal(recordedBodySpoofCalls.length, 1);
            assert.equal(recordedBodySpoofCalls[0].tenantId, "tenant_acme");
            assert.equal(recordedBodySpoofCalls[0].quantity, 1);
        } finally {
            await new Promise((resolve) => spoofServer.close(resolve));
        }

        const globexUsersRes = await requestJson(baseUrl, "/api/users", {
            method: "GET",
            headers: {
                "X-Tenant-Host": "globex.localhost",
                "X-Tenant-Id": "tenant_acme",
                "X-Database-Name": "tenantos_acme",
                Authorization: `Bearer ${globexToken}`
            }
        });
        assert.equal(globexUsersRes.status, 200);

        const acmeUsage = usageRecords.find((r) => r.tenantId === "tenant_acme");
        const globexUsage = usageRecords.find((r) => r.tenantId === "tenant_globex");
        assert.equal(acmeUsage.quantity, 2);
        assert.equal(acmeUsage.metric, USAGE_METRICS.API_REQUESTS);
        assert.equal(globexUsage.quantity, 1);
    });

    it("7, 8, 9, 10, 11, 12 & 13. excludes auth failures, RBAC denials, feature-disabled, OPTIONS, health, tenant resolve, login, /me, invite accept, and unmatched routes", async () => {
        const acmeAdminToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const acmeViewerToken = generateAccessToken({ id: acmeViewerId.toString(), tenantId: "tenant_acme", role: "viewer" });

        // 8. OPTIONS preflight
        const preflight = await requestJson(baseUrl, "/api/roles", {
            method: "OPTIONS",
            headers: {
                Origin: "http://acme.localhost:5173",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization, X-Tenant-Host"
            }
        });
        assert.equal(preflight.status, 204);

        // 9. Health check
        const health = await requestJson(baseUrl, "/api/health");
        assert.equal(health.status, 200);

        // 10. Tenant resolution
        const resolved = await requestJson(baseUrl, "/api/tenant/resolve", {
            headers: { "X-Tenant-Host": "acme.localhost" }
        });
        assert.equal(resolved.status, 200);

        // 11. Login & /api/auth/me
        const login = await requestJson(baseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@acme.com", password: "StrongPass123!" })
        });
        assert.equal(login.status, 200);

        const me = await requestJson(baseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${acmeAdminToken}` }
        });
        assert.equal(me.status, 200);

        // Unauthenticated /api/roles (401) + Cross-tenant JWT (403)
        const unauth = await requestJson(baseUrl, "/api/roles", {
            headers: { "X-Tenant-Host": "acme.localhost" }
        });
        assert.equal(unauth.status, 401);

        const crossTenant = await requestJson(baseUrl, "/api/roles", {
            headers: { "X-Tenant-Host": "globex.localhost", Authorization: `Bearer ${acmeAdminToken}` }
        });
        assert.equal(crossTenant.status, 403);

        // 7. RBAC denial (Viewer creating role -> 403 FORBIDDEN) & Feature-disabled (403 FEATURE_DISABLED)
        const forbidden = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeViewerToken}`
            },
            body: JSON.stringify({ name: "ViewerHack", permissions: ["dashboard.view"] })
        });
        assert.equal(forbidden.status, 403);

        acmeFeatures[0].enabled = false; // disable custom_roles
        const featureBlocked = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeAdminToken}`
            },
            body: JSON.stringify({ name: "DisabledFeature", permissions: ["dashboard.view"] })
        });
        assert.equal(featureBlocked.status, 403);

        // 12. Valid 201 public invitation acceptance must NOT increment usage
        const validInviteToken = crypto.randomBytes(32).toString("hex");
        acmeInvitations.push({
            _id: new mongoose.Types.ObjectId(),
            email: "newjoiner@acme.com",
            roleId: acmeViewerRoleId,
            tokenHash: hashInvitationToken(validInviteToken),
            status: "pending",
            expiresAt: new Date(Date.now() + 3600000),
            invitedBy: acmeAdminId,
            acceptedAt: null
        });
        const validInviteAccept = await requestJson(baseUrl, "/api/invitations/accept", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({
                token: validInviteToken,
                email: "newjoiner@acme.com",
                name: "New Joiner",
                password: "StrongPassword123!"
            })
        });
        assert.equal(validInviteAccept.status, 201);

        // 13. Unmatched webhook route -> 404
        const webhook = await requestJson(baseUrl, "/api/webhooks/stripe", { method: "POST" });
        assert.equal(webhook.status, 404);

        assert.equal(usageRecords.length, 0);
    });

    it("14, 15 & 16. guards duplicate middleware, excludes non-2xx/aborted connections, redacts raw secrets at runtime, and drains pending writes", async () => {
        const calls = [];
        const logs = { warn: [], error: [] };
        let throwRawFailure = false;
        let delayMs = 0;

        const mw = createUsageTrackingMiddleware({
            recordUsage: async (payload) => {
                if (delayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, delayMs));
                }
                calls.push(payload);
                if (throwRawFailure) {
                    // Throw an unredacted error containing raw MongoDB credentials and Bearer JWT.
                    throw new Error(
                        "MongoNetworkError: failed on mongodb+srv://admin:SuperSecretPass@cluster.mongodb.net/tenantos_master with Bearer raw.jwt.secretToken"
                    );
                }
                const { periodStart, periodEnd } = getUtcDayWindow(payload.timestamp);
                return { recorded: true, outcome: "created", periodStart, periodEnd };
            },
            logger: {
                warn: (msg, ctx) => logs.warn.push({ msg, ctx }),
                error: (msg, ctx) => logs.error.push({ msg, ctx })
            }
        });

        // Verify defaultShouldCountResponse rejects req.destroyed / res.destroyed / !writableFinished
        assert.equal(
            defaultShouldCountResponse({ aborted: false, destroyed: false }, { writableFinished: true, destroyed: false, statusCode: 200 }),
            true
        );
        assert.equal(
            defaultShouldCountResponse({ aborted: false, destroyed: true }, { writableFinished: true, destroyed: false, statusCode: 200 }),
            false
        );
        assert.equal(
            defaultShouldCountResponse({ aborted: false, destroyed: false }, { writableFinished: true, destroyed: true, statusCode: 200 }),
            false
        );
        assert.equal(
            defaultShouldCountResponse({ aborted: false, destroyed: false }, { writableFinished: false, destroyed: false, statusCode: 200 }),
            false
        );

        const testApp = express();
        testApp.use((req, _res, next) => {
            req.tenant = Object.freeze({ tenantId: "tenant_acme", status: "active" });
            req.user = Object.freeze({ userId: "user_1", tenantId: "tenant_acme" });
            req.authorization = Object.freeze({ permission: "roles.view" });
            next();
        });

        // Intentionally register middleware TWICE to test duplicate invocation prevention.
        testApp.get("/ok", mw, mw, (req, res) => {
            res.on("finish", () => {
                assert.ok(req[USAGE_PROMISE_SYMBOL]);
            });
            res.status(200).json({ ok: true });
        });
        testApp.get("/aborted", mw, (req, res) => {
            req.destroy();
            res.status(200).end();
        });
        testApp.get("/bad-request", mw, (_req, res) => res.status(400).json({ ok: false }));
        testApp.get("/not-found", mw, (_req, res) => res.status(404).json({ ok: false }));
        testApp.get("/server-err", mw, (_req, res) => res.status(503).json({ ok: false }));

        const localServer = await new Promise((resolve) => {
            const s = testApp.listen(0, "127.0.0.1", () => resolve(s));
        });
        const localUrl = `http://127.0.0.1:${localServer.address().port}`;

        try {
            const okRes = await requestJson(localUrl, "/ok");
            assert.equal(okRes.status, 200);
            assert.equal(calls.length, 1);

            await requestJson(localUrl, "/bad-request");
            await requestJson(localUrl, "/not-found");
            await requestJson(localUrl, "/server-err");
            await new Promise((resolve) => {
                const req = http.get(`${localUrl}/aborted`, () => resolve());
                req.on("error", () => resolve());
            });
            assert.equal(calls.length, 1);

            // Verify raw MongoDB URI and Bearer token are redacted at runtime by trackBillableUsage
            throwRawFailure = true;
            const okOnFailure = await requestJson(localUrl, "/ok");
            assert.equal(okOnFailure.status, 200);
            assert.equal(calls.length, 2);
            assert.equal(logs.error.length, 1);
            assert.equal(logs.error[0].ctx.tenantId, "tenant_acme");
            assert.equal(logs.error[0].ctx.message.includes("SuperSecretPass"), false);
            assert.equal(logs.error[0].ctx.message.includes("raw.jwt.secretToken"), false);
            assert.equal(logs.error[0].ctx.message.includes("mongodb+srv://[REDACTED]@"), true);
            assert.equal(logs.error[0].ctx.message.includes("Bearer [REDACTED]"), true);

            // Verify bounded in-flight write tracker & drainPendingUsageWrites()
            throwRawFailure = false;
            delayMs = 50;
            await requestJson(localUrl, "/ok");
            assert.equal(getPendingUsageWriteCount(), 1);
            const drainResult = await drainPendingUsageWrites({ timeoutMs: 1000 });
            assert.equal(drainResult.timedOut, false);
            assert.equal(drainResult.drained, 1);
            assert.equal(getPendingUsageWriteCount(), 0);
        } finally {
            await new Promise((resolve) => localServer.close(resolve));
        }
    });

    it("17 & 18. records usage across all 14 mounted billable routes on 2xx, excludes real route 4xx errors, and handles closed batches cleanly", async () => {
        const acmeToken = generateAccessToken({ id: acmeAdminId.toString(), tenantId: "tenant_acme", role: "admin" });
        const authHeaders = {
            "Content-Type": "application/json",
            "X-Tenant-Host": "acme.localhost",
            Authorization: `Bearer ${acmeToken}`
        };

        // 1. GET /api/roles
        assert.equal((await requestJson(baseUrl, "/api/roles", { headers: authHeaders })).status, 200);
        // 2. GET /api/roles/:id
        assert.equal((await requestJson(baseUrl, `/api/roles/${acmeViewerRoleId}`, { headers: authHeaders })).status, 200);
        // 3. POST /api/roles
        const createdRoleRes = await requestJson(baseUrl, "/api/roles", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ name: "Support", description: "Support team", permissions: ["dashboard.view"] })
        });
        assert.equal(createdRoleRes.status, 201);
        const customRoleId = createdRoleRes.body.data.role.id;
        // 4. PATCH /api/roles/:id
        assert.equal((await requestJson(baseUrl, `/api/roles/${customRoleId}`, {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({ description: "Updated support" })
        })).status, 200);
        // 5. GET /api/permissions
        assert.equal((await requestJson(baseUrl, "/api/permissions", { headers: authHeaders })).status, 200);
        // 6. GET /api/users
        assert.equal((await requestJson(baseUrl, "/api/users", { headers: authHeaders })).status, 200);
        // 7. GET /api/users/:id/role
        assert.equal((await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, { headers: authHeaders })).status, 200);
        // 8. PATCH /api/users/:id/role
        assert.equal((await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({ roleId: customRoleId })
        })).status, 200);
        // Restore viewer role so custom role can be deleted cleanly next
        await requestJson(baseUrl, `/api/users/${acmeViewerId}/role`, {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({ roleId: acmeViewerRoleId.toString() })
        });
        // 9. DELETE /api/roles/:id
        assert.equal((await requestJson(baseUrl, `/api/roles/${customRoleId}`, {
            method: "DELETE",
            headers: authHeaders
        })).status, 200);
        // 10. GET /api/invitations
        assert.equal((await requestJson(baseUrl, "/api/invitations", { headers: authHeaders })).status, 200);
        // 11. POST /api/invitations
        const createdInviteRes = await requestJson(baseUrl, "/api/invitations", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ email: "billable-check@acme.com", roleId: acmeViewerRoleId.toString() })
        });
        assert.equal(createdInviteRes.status, 201);
        const inviteId = createdInviteRes.body.data.invitation.id;
        // 12. DELETE /api/invitations/:id
        assert.equal((await requestJson(baseUrl, `/api/invitations/${inviteId}`, {
            method: "DELETE",
            headers: authHeaders
        })).status, 200);
        // 13. GET /api/features
        assert.equal((await requestJson(baseUrl, "/api/features", { headers: authHeaders })).status, 200);
        // 14. PATCH /api/features/:key
        assert.equal((await requestJson(baseUrl, "/api/features/usage_analytics", {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({ enabled: true })
        })).status, 200);

        // Expect 15 total (14 endpoints + 1 role restore call)
        assert.equal(usageRecords[0].quantity, 15);

        // Invalid mounted route requests (400/404) must NOT increment usage
        assert.equal((await requestJson(baseUrl, "/api/roles/not-valid-id", { headers: authHeaders })).status, 400);
        assert.equal((await requestJson(baseUrl, `/api/roles/${new mongoose.Types.ObjectId()}`, { headers: authHeaders })).status, 404);
        assert.equal((await requestJson(baseUrl, "/api/features/nonexistent_flag", {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({ enabled: true })
        })).status, 400);
        assert.equal(usageRecords[0].quantity, 15);

        // Closed-batch HTTP flow: mark today's batch as synced, verify E11000 retry keeps HTTP 200 intact without mutating quantity
        usageRecords[0].syncStatus = USAGE_SYNC_STATUS.SYNCED;
        customMasterUpdateHook = async (filter, update, options, fallback) => {
            if (options.upsert) {
                const dupErr = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                dupErr.code = 11000;
                throw dupErr;
            }
            return fallback(filter, update, options);
        };
        const syncedRes = await requestJson(baseUrl, "/api/roles", { headers: authHeaders });
        assert.equal(syncedRes.status, 200);
        assert.equal(usageRecords[0].quantity, 15);
        assert.equal(usageRecords[0].syncStatus, USAGE_SYNC_STATUS.SYNCED);
    });
});
