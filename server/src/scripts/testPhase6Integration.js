const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const express = require("express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.TENANT_HOST_SOURCE = "header";
process.env.TENANT_BASE_DOMAIN = "tenantos.com";
if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");
const { createLoginRateLimiter, loginRateLimiter } = require("../middleware/rateLimiter");
const errorHandler = require("../middleware/errorHandler");
const { hashPassword } = require("../utils/password");
const { getTenantModel } = require("../utils/tenantContext");
const { app } = require("../server");

const createTenants = () => ({
    acme: {
        _id: "675a00000000000000000001",
        tenantId: "tenant_acme",
        companyName: "Acme Corporation",
        subdomain: "acme",
        databaseName: "tenantos_acme",
        status: "active",
        branding: {
            logo: null,
            primaryColor: "#2563EB",
            secondaryColor: "#F8FAFC"
        }
    },
    globex: {
        _id: "675a00000000000000000002",
        tenantId: "tenant_globex",
        companyName: "Globex Corporation",
        subdomain: "globex",
        databaseName: "tenantos_globex",
        status: "active",
        branding: {
            logo: null,
            primaryColor: "#7C3AED",
            secondaryColor: "#F5F3FF"
        }
    },
    suspended: {
        _id: "675a00000000000000000003",
        tenantId: "tenant_suspended",
        companyName: "Suspended Corp",
        subdomain: "suspended",
        databaseName: "tenantos_suspended",
        status: "inactive",
        branding: {
            logo: null,
            primaryColor: "#2563EB",
            secondaryColor: "#F8FAFC"
        }
    }
});

function createMockConnection(dbName, readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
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
                    headers: res.headers,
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

describe("Phase 6 & Mid-Project End-to-End Integration Verification (Mocked Offline)", () => {
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
    const originalFindOne = Tenant.findOne;

    let appServer;
    let appBaseUrl;
    let protectedServer;
    let protectedBaseUrl;

    let acmeConnection;
    let globexConnection;
    let connectionRequests;
    let ephemeralPassword;
    let hashedPassword;

    const projectSchema = new mongoose.Schema({
        title: { type: String, required: true }
    });

    const attachTenantDataStores = (conn, { users, projects }) => {
        const TenantUser = conn.models.User || conn.model("User", UserSchema);
        TenantUser.findOne = (query = {}) => ({
            select: async () => users.find((u) => u.email === query.email) || null
        });
        TenantUser.findById = (id) => ({
            select: async () => users.find((u) => String(u._id) === String(id)) || null
        });

        const TenantRole = conn.models.Role || conn.model("Role", RoleSchema);
        TenantRole.findOne = () => ({
            select: async () => null
        });

        const TenantProject = conn.models.Project || conn.model("Project", projectSchema);
        TenantProject.find = () => ({
            lean: async () => [...projects]
        });
        TenantProject.create = async (doc) => {
            const created = { _id: new mongoose.Types.ObjectId().toString(), ...doc };
            projects.push(created);
            return created;
        };
    };

    before(async () => {
        ephemeralPassword = crypto.randomBytes(16).toString("hex");
        hashedPassword = await hashPassword(ephemeralPassword);

        await new Promise((resolve) => {
            appServer = app.listen(0, "127.0.0.1", () => {
                appBaseUrl = `http://127.0.0.1:${appServer.address().port}`;
                resolve();
            });
        });

        // Test-only Express app for verifying rate limiting and isolated tenant Project CRUD
        const testApp = express();
        testApp.use(express.json());

        const strictLimiter = createLoginRateLimiter({ windowMs: 60000, maxAttempts: 2 });
        testApp.post("/api/test/rate-limited-login", tenantResolver, strictLimiter, (req, res) => {
            res.status(200).json({ success: true });
        });

        testApp.post(
            "/api/test/projects",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            async (req, res, next) => {
                try {
                    const Project = getTenantModel(req, "Project", projectSchema);
                    const created = await Project.create({ title: req.body.title });
                    res.status(201).json({
                        success: true,
                        data: {
                            tenantId: req.tenant.tenantId,
                            databaseName: Project.db.name,
                            project: created
                        }
                    });
                } catch (err) {
                    next(err);
                }
            }
        );

        testApp.get(
            "/api/test/projects",
            tenantResolver,
            authMiddleware,
            tenantDatabase,
            async (req, res, next) => {
                try {
                    const Project = getTenantModel(req, "Project", projectSchema);
                    const items = await Project.find().lean();
                    res.status(200).json({
                        success: true,
                        data: {
                            tenantId: req.tenant.tenantId,
                            databaseName: Project.db.name,
                            projects: items
                        }
                    });
                } catch (err) {
                    next(err);
                }
            }
        );

        testApp.use(errorHandler);

        await new Promise((resolve) => {
            protectedServer = testApp.listen(0, "127.0.0.1", () => {
                protectedBaseUrl = `http://127.0.0.1:${protectedServer.address().port}`;
                resolve();
            });
        });
    });

    after(async () => {
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;
        loginRateLimiter.reset();

        if (appServer) {
            await new Promise((resolve, reject) => appServer.close((e) => (e ? reject(e) : resolve())));
        }
        if (protectedServer) {
            await new Promise((resolve, reject) => protectedServer.close((e) => (e ? reject(e) : resolve())));
        }
    });

    beforeEach(() => {
        const tenants = createTenants();
        connectionRequests = [];
        loginRateLimiter.reset();

        acmeConnection = createMockConnection("tenantos_acme", 1);
        globexConnection = createMockConnection("tenantos_globex", 1);

        attachTenantDataStores(acmeConnection, {
            users: [
                {
                    _id: "675b00000000000000000101",
                    name: "Acme Admin",
                    email: "admin@acme.com",
                    passwordHash: hashedPassword,
                    role: "admin",
                    status: "active"
                },
                {
                    _id: "675b00000000000000000102",
                    name: "Disabled Acme User",
                    email: "disabled@acme.com",
                    passwordHash: hashedPassword,
                    role: "viewer",
                    status: "inactive"
                }
            ],
            projects: []
        });

        attachTenantDataStores(globexConnection, {
            users: [
                {
                    _id: "675b00000000000000000201",
                    name: "Globex Admin",
                    email: "admin@globex.com",
                    passwordHash: hashedPassword,
                    role: "admin",
                    status: "active"
                }
            ],
            projects: []
        });

        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => tenants[query.subdomain] || null
            })
        });

        tenantConnectionManager.getTenantConnection = async (tenant) => {
            connectionRequests.push(tenant.tenantId);
            if (tenant.tenantId === "tenant_acme") return acmeConnection;
            if (tenant.tenantId === "tenant_globex") return globexConnection;
            throw Object.assign(new Error("Unknown tenant"), {
                statusCode: 404,
                code: "TENANT_NOT_FOUND"
            });
        };
    });

    afterEach(() => {
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;
    });

    it("Test 1: Login isolation prevents cross-tenant login and inactive user login", async () => {
        const acmeOk = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@acme.com", password: ephemeralPassword })
        });
        assert.equal(acmeOk.status, 200);
        assert.equal(acmeOk.body.data.user.email, "admin@acme.com");
        assert.equal("passwordHash" in acmeOk.body.data.user, false);

        // Acme email submitted against Globex host -> 401 INVALID_CREDENTIALS
        const acmeOnGlobex = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "globex.localhost" },
            body: JSON.stringify({
                email: "admin@acme.com",
                password: ephemeralPassword,
                tenantId: "tenant_acme"
            })
        });
        assert.equal(acmeOnGlobex.status, 401);
        assert.equal(acmeOnGlobex.body.code, "INVALID_CREDENTIALS");

        // Globex email submitted against Acme host -> 401 INVALID_CREDENTIALS
        const globexOnAcme = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@globex.com", password: ephemeralPassword })
        });
        assert.equal(globexOnAcme.status, 401);
        assert.equal(globexOnAcme.body.code, "INVALID_CREDENTIALS");

        // Inactive user inside Acme -> 403 USER_INACTIVE
        const inactiveUser = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "disabled@acme.com", password: ephemeralPassword })
        });
        assert.equal(inactiveUser.status, 403);
        assert.equal(inactiveUser.body.code, "USER_INACTIVE");
    });

    it("Test 2 & Attack Matrix: Valid access works while bidirectional cross-tenant, tampered JWT, suspended tenant, and spoofed headers fail", async () => {
        const acmeLogin = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@acme.com", password: ephemeralPassword })
        });
        const globexLogin = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "globex.localhost" },
            body: JSON.stringify({ email: "admin@globex.com", password: ephemeralPassword })
        });
        const acmeToken = acmeLogin.body.data.accessToken;
        const globexToken = globexLogin.body.data.accessToken;

        // Valid /me on matching tenant + client spoofing ignored
        const acmeMe = await requestJson(appBaseUrl, "/api/auth/me?tenantId=tenant_globex&databaseName=tenantos_globex", {
            headers: {
                "X-Tenant-Host": "acme.localhost",
                "X-Tenant-Id": "tenant_globex",
                Authorization: `Bearer ${acmeToken}`
            }
        });
        assert.equal(acmeMe.status, 200);
        assert.equal(acmeMe.body.data.user.tenantId, "tenant_acme");

        const connCountBeforeAttacks = connectionRequests.length;

        // Attack 1: Acme token against Globex
        const attack1 = await requestJson(appBaseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "globex.localhost", Authorization: `Bearer ${acmeToken}` }
        });
        assert.equal(attack1.status, 403);
        assert.equal(attack1.body.code, "TENANT_MISMATCH");

        // Attack 2: Globex token against Acme
        const attack2 = await requestJson(appBaseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${globexToken}` }
        });
        assert.equal(attack2.status, 403);
        assert.equal(attack2.body.code, "TENANT_MISMATCH");

        // Attack 3: Tampered JWT signature/payload -> 401 INVALID_TOKEN
        const parts = acmeToken.split(".");
        const forgedPayload = Buffer.from(
            JSON.stringify({ sub: "675b00000000000000000101", tenantId: "tenant_globex", role: "admin", iss: "tenantos" })
        ).toString("base64url");
        const tamperedToken = `${parts[0]}.${forgedPayload}.${parts[2]}`;
        const attack3 = await requestJson(appBaseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "globex.localhost", Authorization: `Bearer ${tamperedToken}` }
        });
        assert.equal(attack3.status, 401);
        assert.equal(attack3.body.code, "INVALID_TOKEN");

        // Attack 4: Suspended tenant -> 403 TENANT_INACTIVE
        const suspendedToken = jwt.sign(
            { tenantId: "tenant_suspended", role: "admin" },
            process.env.JWT_ACCESS_SECRET,
            { subject: "user_suspended", issuer: "tenantos", expiresIn: "15m", algorithm: "HS256" }
        );
        const attack4 = await requestJson(appBaseUrl, "/api/auth/me", {
            headers: { "X-Tenant-Host": "suspended.localhost", Authorization: `Bearer ${suspendedToken}` }
        });
        assert.equal(attack4.status, 403);
        assert.equal(attack4.body.code, "TENANT_INACTIVE");

        // None of the rejected /me attacks may trigger tenant DB connection acquisition
        assert.equal(connectionRequests.length, connCountBeforeAttacks);

        // Attack 5: Reserved hostnames rejected with 400 INVALID_HOSTNAME
        for (const reservedHost of ["www.localhost", "app.tenantos.com", "api.tenantos.com"]) {
            const res = await requestJson(appBaseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": reservedHost }
            });
            assert.equal(res.status, 400);
            assert.equal(res.body.code, "INVALID_HOSTNAME");
        }
    });

    it("Test 3 & 4: Enforces per-tenant DB model isolation and login rate limiting", async () => {
        const acmeLogin = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "acme.localhost" },
            body: JSON.stringify({ email: "admin@acme.com", password: ephemeralPassword })
        });
        const globexLogin = await requestJson(appBaseUrl, "/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Tenant-Host": "globex.localhost" },
            body: JSON.stringify({ email: "admin@globex.com", password: ephemeralPassword })
        });
        const acmeToken = acmeLogin.body.data.accessToken;
        const globexToken = globexLogin.body.data.accessToken;

        const createAcmeProject = await requestJson(protectedBaseUrl, "/api/test/projects", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Tenant-Host": "acme.localhost",
                Authorization: `Bearer ${acmeToken}`
            },
            body: JSON.stringify({ title: "Acme Secret Roadmap", databaseName: "tenantos_globex" })
        });
        assert.equal(createAcmeProject.status, 201);
        assert.equal(createAcmeProject.body.data.databaseName, "tenantos_acme");

        const acmeProjects = await requestJson(protectedBaseUrl, "/api/test/projects", {
            headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${acmeToken}` }
        });
        assert.equal(acmeProjects.status, 200);
        assert.equal(acmeProjects.body.data.projects.length, 1);
        assert.equal(acmeProjects.body.data.projects[0].title, "Acme Secret Roadmap");

        const globexProjects = await requestJson(protectedBaseUrl, "/api/test/projects", {
            headers: { "X-Tenant-Host": "globex.localhost", Authorization: `Bearer ${globexToken}` }
        });
        assert.equal(globexProjects.status, 200);
        assert.equal(globexProjects.body.data.databaseName, "tenantos_globex");
        assert.equal(globexProjects.body.data.projects.length, 0);
        assert.equal(mongoose.models.User, undefined);
        assert.equal(mongoose.models.Project, undefined);

        // Rate limit check on synthetic rate-limited route (2 allowed, 3rd returns 429)
        const rl1 = await requestJson(protectedBaseUrl, "/api/test/rate-limited-login", {
            method: "POST",
            headers: { "X-Tenant-Host": "acme.localhost" }
        });
        const rl2 = await requestJson(protectedBaseUrl, "/api/test/rate-limited-login", {
            method: "POST",
            headers: { "X-Tenant-Host": "acme.localhost" }
        });
        const rl3 = await requestJson(protectedBaseUrl, "/api/test/rate-limited-login", {
            method: "POST",
            headers: { "X-Tenant-Host": "acme.localhost" }
        });
        assert.equal(rl1.status, 200);
        assert.equal(rl2.status, 200);
        assert.equal(rl3.status, 429);
        assert.equal(rl3.body.code, "RATE_LIMIT_EXCEEDED");
    });
});
