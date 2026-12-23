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

const env = require("../config/env");
const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");
const { login, getCurrentUser } = require("../controllers/auth.controller");
const errorHandler = require("../middleware/errorHandler");
const {
    assertTenantDatabaseContext,
    getTenantModel
} = require("../utils/tenantContext");
const {
    generateAccessToken,
    verifyAccessToken
} = require("../utils/token");
const { hashPassword } = require("../utils/password");
const { app } = require("../server");

const createFixtures = () => ({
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

function makeMockRes() {
    const state = { statusCode: null, payload: null };
    return {
        state,
        status(code) {
            state.statusCode = code;
            return this;
        },
        json(body) {
            state.payload = body;
            return this;
        }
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

describe("Week 2 Phase 5: Authentication Integration & Tenant Isolation", () => {
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
    const originalFindOne = Tenant.findOne;
    const originalTestPassword = process.env.TEST_USER_PASSWORD;

    let appServer;
    let appBaseUrl;
    let protectedServer;
    let protectedBaseUrl;

    let ephemeralPassword;
    let hashedPassword;
    let acmeConnection;
    let globexConnection;
    let dbAcquisitionCount;
    let controllerExecuted;
    let executionOrder;

    const attachMockUsers = (conn, users) => {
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
    };

    before(async () => {
        ephemeralPassword =
            originalTestPassword || crypto.randomBytes(16).toString("hex");
        process.env.TEST_USER_PASSWORD = ephemeralPassword;
        hashedPassword = await hashPassword(ephemeralPassword);

        await new Promise((resolve) => {
            appServer = app.listen(0, "127.0.0.1", () => {
                appBaseUrl = `http://127.0.0.1:${appServer.address().port}`;
                resolve();
            });
        });

        // Synthetic test-only Express app verifying protected DB route middleware ordering:
        // tenantResolver -> authMiddleware -> tenantDatabase -> controller (getTenantModel)
        const testApp = express();
        testApp.use(express.json());

        const recordOrder = (stage) => (req, res, next) => {
            executionOrder.push(stage);
            next();
        };

        testApp.post(
            "/api/test/protected-resource",
            recordOrder("entry"),
            tenantResolver,
            recordOrder("afterResolver"),
            authMiddleware,
            recordOrder("afterAuth"),
            tenantDatabase,
            recordOrder("afterTenantDatabase"),
            (req, res) => {
                controllerExecuted = true;
                executionOrder.push("controller");

                const { tenant, connection } = assertTenantDatabaseContext(req);
                const TenantUser = getTenantModel(req, "User", UserSchema);

                res.status(200).json({
                    success: true,
                    data: {
                        resolvedTenantId: tenant.tenantId,
                        resolvedSubdomain: tenant.subdomain,
                        connectedDatabase: connection.name,
                        userId: req.user.userId,
                        userTenantId: req.user.tenantId,
                        modelDatabase: TenantUser.db.name,
                        modelCollection: TenantUser.collection.name
                    }
                });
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
        if (originalTestPassword === undefined) {
            delete process.env.TEST_USER_PASSWORD;
        } else {
            process.env.TEST_USER_PASSWORD = originalTestPassword;
        }

        if (appServer) {
            await new Promise((resolve, reject) => {
                appServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
        if (protectedServer) {
            await new Promise((resolve, reject) => {
                protectedServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
    });

    beforeEach(() => {
        const fixtures = createFixtures();
        dbAcquisitionCount = 0;
        controllerExecuted = false;
        executionOrder = [];

        acmeConnection = createMockConnection("tenantos_acme", 1);
        globexConnection = createMockConnection("tenantos_globex", 1);

        attachMockUsers(acmeConnection, [
            {
                _id: "675b00000000000000000101",
                name: "Acme Admin",
                email: "admin@acme.com",
                passwordHash: hashedPassword,
                role: "admin",
                status: "active"
            }
        ]);

        attachMockUsers(globexConnection, [
            {
                _id: "675b00000000000000000201",
                name: "Globex Admin",
                email: "admin@globex.com",
                passwordHash: hashedPassword,
                role: "admin",
                status: "active"
            }
        ]);

        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => fixtures[query.subdomain] || null
            })
        });

        tenantConnectionManager.getTenantConnection = async (tenant) => {
            dbAcquisitionCount++;
            if (tenant.tenantId === "tenant_acme") {
                return acmeConnection;
            }
            if (tenant.tenantId === "tenant_globex") {
                return globexConnection;
            }
            const err = new Error("Tenant is not registered");
            err.statusCode = 404;
            err.code = "TENANT_NOT_FOUND";
            throw err;
        };
    });

    afterEach(() => {
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;
    });

    describe("Group A — Auth Middleware", () => {
        it("rejects missing Authorization header, empty Bearer token, and pre-populated req.user without valid token", () => {
            for (const authHeader of [undefined, "", "Basic abc", "Bearer ", "Bearer    "]) {
                const req = {
                    tenant: createFixtures().acme,
                    user: { userId: "spoofed", tenantId: "tenant_acme", role: "admin" },
                    get: (name) => (name.toLowerCase() === "authorization" ? authHeader : undefined)
                };
                const res = makeMockRes();
                let nextCalled = false;

                authMiddleware(req, res, () => {
                    nextCalled = true;
                });

                assert.equal(nextCalled, false);
                assert.equal(res.state.statusCode, 401);
                assert.equal(res.state.payload.code, "AUTH_TOKEN_MISSING");
                assert.equal("user" in req, false);
            }
        });

        it("rejects invalid, expired, wrong-issuer, unsupported-algorithm, and incomplete-claim JWTs", () => {
            const secret = env.JWT_ACCESS_SECRET;
            const badTokens = [
                "not.a.jwt",
                jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                    subject: "test_acme_admin",
                    expiresIn: -10,
                    issuer: "tenantos",
                    algorithm: "HS256"
                }),
                jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                    subject: "test_acme_admin",
                    expiresIn: "15m",
                    issuer: "wrong-issuer",
                    algorithm: "HS256"
                }),
                jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                    subject: "test_acme_admin",
                    expiresIn: "15m",
                    issuer: "tenantos",
                    algorithm: "HS384"
                }),
                jwt.sign({ tenantId: "tenant_acme", role: "admin" }, null, {
                    subject: "test_acme_admin",
                    expiresIn: "15m",
                    issuer: "tenantos",
                    algorithm: "none"
                }),
                // Missing sub
                jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                    expiresIn: "15m",
                    issuer: "tenantos",
                    algorithm: "HS256"
                }),
                // Missing tenantId
                jwt.sign({ role: "admin" }, secret, {
                    subject: "test_acme_admin",
                    expiresIn: "15m",
                    issuer: "tenantos",
                    algorithm: "HS256"
                }),
                // Empty tenantId
                jwt.sign({ tenantId: "   ", role: "admin" }, secret, {
                    subject: "test_acme_admin",
                    expiresIn: "15m",
                    issuer: "tenantos",
                    algorithm: "HS256"
                })
            ];

            for (const badToken of badTokens) {
                const req = {
                    tenant: createFixtures().acme,
                    user: { userId: "stale", tenantId: "tenant_acme" },
                    get: () => `Bearer ${badToken}`
                };
                const res = makeMockRes();
                let nextCalled = false;

                authMiddleware(req, res, () => {
                    nextCalled = true;
                });

                assert.equal(nextCalled, false);
                assert.equal(res.state.statusCode, 401);
                assert.equal(res.state.payload.code, "INVALID_TOKEN");
                assert.equal("user" in req, false);
            }
        });

        it("rejects missing tenant context, inactive tenant, and cross-tenant tokens", () => {
            const acmeToken = generateAccessToken({
                id: "test_acme_admin",
                tenantId: "tenant_acme",
                role: "admin"
            });

            // Missing tenant context
            for (const badTenant of [undefined, null, {}, { tenantId: "   ", status: "active" }]) {
                const res = makeMockRes();
                let nextCalled = false;
                authMiddleware(
                    { tenant: badTenant, get: () => `Bearer ${acmeToken}` },
                    res,
                    () => {
                        nextCalled = true;
                    }
                );
                assert.equal(nextCalled, false);
                assert.equal(res.state.statusCode, 400);
                assert.equal(res.state.payload.code, "TENANT_CONTEXT_MISSING");
            }

            // Inactive tenant
            const inactiveRes = makeMockRes();
            let inactiveNext = false;
            authMiddleware(
                {
                    tenant: { ...createFixtures().acme, status: "inactive" },
                    get: () => `Bearer ${acmeToken}`
                },
                inactiveRes,
                () => {
                    inactiveNext = true;
                }
            );
            assert.equal(inactiveNext, false);
            assert.equal(inactiveRes.state.statusCode, 403);
            assert.equal(inactiveRes.state.payload.code, "TENANT_INACTIVE");

            // Cross-tenant token (Acme token on Globex)
            const crossRes = makeMockRes();
            let crossNext = false;
            authMiddleware(
                {
                    tenant: createFixtures().globex,
                    get: () => `Bearer ${acmeToken}`
                },
                crossRes,
                () => {
                    crossNext = true;
                }
            );
            assert.equal(crossNext, false);
            assert.equal(crossRes.state.statusCode, 403);
            assert.equal(crossRes.state.payload.code, "TENANT_MISMATCH");
        });

        it("preserves req.tenant unchanged and attaches frozen req.user for valid tokens", () => {
            const tenant = Object.freeze(createFixtures().acme);
            const token = generateAccessToken({
                id: "test_acme_admin",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const req = {
                tenant,
                body: { tenantId: "tenant_globex" },
                query: { tenantId: "tenant_globex" },
                get: (name) =>
                    name.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined
            };
            const res = makeMockRes();
            let nextCalled = false;

            authMiddleware(req, res, () => {
                nextCalled = true;
            });

            assert.equal(nextCalled, true);
            assert.strictEqual(req.tenant, tenant);
            assert.equal(req.tenant.tenantId, "tenant_acme");
            assert.equal(Object.isFrozen(req.user), true);
            assert.deepEqual(req.user, {
                userId: "test_acme_admin",
                tenantId: "tenant_acme",
                role: "admin"
            });
        });
    });

    describe("Group B — Controller Defensive Checks", () => {
        it("validates getCurrentUser defensive error codes and valid 200 response", async () => {
            const acmeTenant = createFixtures().acme;
            const validUser = {
                userId: "675b00000000000000000101",
                tenantId: "tenant_acme",
                role: "admin"
            };
            const throwNext = (err) => {
                throw err;
            };

            // 1. Missing or invalid tenant context -> 400 TENANT_CONTEXT_MISSING
            for (const badTenant of [undefined, null, {}, { tenantId: "   ", status: "active" }]) {
                const res = makeMockRes();
                await getCurrentUser({ tenant: badTenant, user: validUser }, res, throwNext);
                assert.equal(res.state.statusCode, 400);
                assert.equal(res.state.payload.code, "TENANT_CONTEXT_MISSING");
            }

            // 2. Inactive tenant -> 403 TENANT_INACTIVE
            const inactiveRes = makeMockRes();
            await getCurrentUser(
                { tenant: { ...acmeTenant, status: "inactive" }, user: validUser },
                inactiveRes,
                throwNext
            );
            assert.equal(inactiveRes.state.statusCode, 403);
            assert.equal(inactiveRes.state.payload.code, "TENANT_INACTIVE");

            // 3. Missing or invalid req.user -> 401 AUTHENTICATION_REQUIRED
            for (const badUser of [
                undefined,
                null,
                {},
                { userId: "   ", tenantId: "tenant_acme" },
                { userId: "675b00000000000000000101", tenantId: "   " },
                { userId: 123, tenantId: "tenant_acme" }
            ]) {
                const res = makeMockRes();
                await getCurrentUser({ tenant: acmeTenant, user: badUser }, res, throwNext);
                assert.equal(res.state.statusCode, 401);
                assert.equal(res.state.payload.code, "AUTHENTICATION_REQUIRED");
            }

            // 4. Cross-tenant req.user -> 403 TENANT_MISMATCH
            const mismatchRes = makeMockRes();
            await getCurrentUser(
                {
                    tenant: acmeTenant,
                    user: { userId: "675b00000000000000000201", tenantId: "tenant_globex", role: "admin" }
                },
                mismatchRes,
                throwNext
            );
            assert.equal(mismatchRes.state.statusCode, 403);
            assert.equal(mismatchRes.state.payload.code, "TENANT_MISMATCH");

            // 5. Missing tenant database connection -> 503 TENANT_DB_CONTEXT_MISSING
            const missingDbRes = makeMockRes();
            await getCurrentUser(
                { tenant: acmeTenant, user: validUser },
                missingDbRes,
                throwNext
            );
            assert.equal(missingDbRes.state.statusCode, 503);
            assert.equal(missingDbRes.state.payload.code, "TENANT_DB_CONTEXT_MISSING");

            // 6. Valid user & tenant + active tenant DB record -> 200
            const okRes = makeMockRes();
            await getCurrentUser(
                { tenant: acmeTenant, user: validUser, tenantConnection: acmeConnection },
                okRes,
                throwNext
            );
            assert.equal(okRes.state.statusCode, 200);
            assert.deepEqual(okRes.state.payload, {
                success: true,
                message: "Authenticated user",
                data: {
                    user: {
                        id: "675b00000000000000000101",
                        name: "Acme Admin",
                        email: "admin@acme.com",
                        role: "admin",
                        roleId: null,
                        roleName: null,
                        permissions: [],
                        tenantId: "tenant_acme"
                    }
                }
            });
        });

        it("enforces login tenant context checks and prevents cross-tenant fixture login", async () => {
            const missingTenantRes = makeMockRes();
            await login({ body: { email: "admin@acme.com", password: ephemeralPassword } }, missingTenantRes, (err) => {
                throw err;
            });
            assert.equal(missingTenantRes.state.statusCode, 400);
            assert.equal(missingTenantRes.state.payload.code, "TENANT_CONTEXT_MISSING");

            const inactiveTenantRes = makeMockRes();
            await login(
                {
                    tenant: createFixtures().suspended,
                    body: { email: "admin@acme.com", password: ephemeralPassword }
                },
                inactiveTenantRes,
                (err) => {
                    throw err;
                }
            );
            assert.equal(inactiveTenantRes.state.statusCode, 403);
            assert.equal(inactiveTenantRes.state.payload.code, "TENANT_INACTIVE");

            // Acme credentials submitted against Globex tenant context -> 401
            const crossLogin = await requestJson(appBaseUrl, "/api/auth/login", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost"
                },
                body: JSON.stringify({
                    email: "admin@acme.com",
                    password: ephemeralPassword,
                    tenantId: "tenant_acme"
                })
            });
            assert.equal(crossLogin.status, 401);
            assert.equal(crossLogin.body.code, "INVALID_CREDENTIALS");
        });
    });

    describe("Group C — Tenant Isolation & Production Route Integration", () => {
        it("authenticates Acme & Globex on actual /api/auth/login and /api/auth/me while blocking cross-tenant tokens", async () => {
            const acmeLogin = await requestJson(appBaseUrl, "/api/auth/login", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "acme.localhost"
                },
                body: JSON.stringify({
                    email: "admin@acme.com",
                    password: ephemeralPassword,
                    tenantId: "tenant_globex"
                })
            });
            assert.equal(acmeLogin.status, 200);
            assert.equal("passwordHash" in acmeLogin.body.data.user, false);
            const acmeToken = acmeLogin.body.data.accessToken;

            const globexLogin = await requestJson(appBaseUrl, "/api/auth/login", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Tenant-Host": "globex.localhost"
                },
                body: JSON.stringify({
                    email: "admin@globex.com",
                    password: ephemeralPassword
                })
            });
            assert.equal(globexLogin.status, 200);
            const globexToken = globexLogin.body.data.accessToken;

            const acmeMe = await requestJson(appBaseUrl, "/api/auth/me?tenantId=tenant_globex", {
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    "X-Tenant-Id": "tenant_globex",
                    Authorization: `Bearer ${acmeToken}`
                }
            });
            assert.equal(acmeMe.status, 200);
            assert.equal(acmeMe.body.data.user.tenantId, "tenant_acme");

            const globexMe = await requestJson(appBaseUrl, "/api/auth/me", {
                headers: {
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${globexToken}`
                }
            });
            assert.equal(globexMe.status, 200);
            assert.equal(globexMe.body.data.user.tenantId, "tenant_globex");

            const acmeOnGlobex = await requestJson(appBaseUrl, "/api/auth/me", {
                headers: {
                    "X-Tenant-Host": "globex.localhost",
                    Authorization: `Bearer ${acmeToken}`
                }
            });
            assert.equal(acmeOnGlobex.status, 403);
            assert.equal(acmeOnGlobex.body.code, "TENANT_MISMATCH");

            const globexOnAcme = await requestJson(appBaseUrl, "/api/auth/me", {
                headers: {
                    "X-Tenant-Host": "acme.localhost",
                    Authorization: `Bearer ${globexToken}`
                }
            });
            assert.equal(globexOnAcme.status, 403);
            assert.equal(globexOnAcme.body.code, "TENANT_MISMATCH");
        });

        it("executes synthetic DB-protected chain tenantResolver -> authMiddleware -> tenantDatabase -> controller and isolates DBs", async () => {
            const acmeToken = generateAccessToken({
                id: "test_acme_admin",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const acmeRes = await requestJson(
                protectedBaseUrl,
                "/api/test/protected-resource?tenantId=tenant_globex&databaseName=tenantos_globex",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        "X-Tenant-Id": "tenant_globex",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: JSON.stringify({
                        tenantId: "tenant_globex",
                        databaseName: "tenantos_globex"
                    })
                }
            );

            assert.equal(acmeRes.status, 200);
            assert.deepEqual(acmeRes.body.data, {
                resolvedTenantId: "tenant_acme",
                resolvedSubdomain: "acme",
                connectedDatabase: "tenantos_acme",
                userId: "test_acme_admin",
                userTenantId: "tenant_acme",
                modelDatabase: "tenantos_acme",
                modelCollection: "users"
            });
            assert.deepEqual(executionOrder, [
                "entry",
                "afterResolver",
                "afterAuth",
                "afterTenantDatabase",
                "controller"
            ]);
            assert.equal(dbAcquisitionCount, 1);
            assert.equal(mongoose.models.User, undefined);

            // Cross-tenant attempt must fail before acquiring DB or running controller
            executionOrder = [];
            controllerExecuted = false;
            const crossRes = await requestJson(
                protectedBaseUrl,
                "/api/test/protected-resource",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "globex.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: "{}"
                }
            );

            assert.equal(crossRes.status, 403);
            assert.equal(crossRes.body.code, "TENANT_MISMATCH");
            assert.equal(dbAcquisitionCount, 1);
            assert.equal(controllerExecuted, false);
            assert.deepEqual(executionOrder, ["entry", "afterResolver"]);
        });

        it("keeps public /api/health and /api/tenant/resolve accessible without authentication or tenant DB", async () => {
            const healthRes = await requestJson(appBaseUrl, "/api/health");
            assert.equal(healthRes.status, 200);
            assert.equal(healthRes.body.success, true);

            const resolveRes = await requestJson(appBaseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(resolveRes.status, 200);
            assert.equal(resolveRes.body.data.tenantId, "tenant_acme");
            assert.equal(dbAcquisitionCount, 0);
        });
    });

    describe("Group D — JWT Utility Tests (token.js)", () => {
        it("signs with HS256 and issuer 'tenantos' and verifies valid tokens", () => {
            const token = generateAccessToken({
                id: "user_101",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const fullDecoded = jwt.decode(token, { complete: true });
            assert.equal(fullDecoded.header.alg, "HS256");

            const verified = verifyAccessToken(token);
            assert.equal(verified.sub, "user_101");
            assert.equal(verified.tenantId, "tenant_acme");
            assert.equal(verified.role, "admin");
            assert.equal(verified.iss, "tenantos");
            assert.ok(Number.isInteger(verified.exp));
        });

        it("rejects expired tokens, wrong issuer, unsupported algorithms, and missing secret", () => {
            const secret = env.JWT_ACCESS_SECRET;

            const expired = jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                subject: "user_101",
                expiresIn: -5,
                issuer: "tenantos",
                algorithm: "HS256"
            });
            assert.throws(() => verifyAccessToken(expired), { name: "TokenExpiredError" });

            const wrongIssuer = jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                subject: "user_101",
                expiresIn: "15m",
                issuer: "untrusted-issuer",
                algorithm: "HS256"
            });
            assert.throws(() => verifyAccessToken(wrongIssuer), { name: "JsonWebTokenError" });

            const wrongAlg = jwt.sign({ tenantId: "tenant_acme", role: "admin" }, secret, {
                subject: "user_101",
                expiresIn: "15m",
                issuer: "tenantos",
                algorithm: "HS384"
            });
            assert.throws(() => verifyAccessToken(wrongAlg), { name: "JsonWebTokenError" });

            const unsignedAlg = jwt.sign({ tenantId: "tenant_acme", role: "admin" }, null, {
                subject: "user_101",
                expiresIn: "15m",
                issuer: "tenantos",
                algorithm: "none"
            });
            assert.throws(() => verifyAccessToken(unsignedAlg), { name: "JsonWebTokenError" });

            const originalSecret = env.JWT_ACCESS_SECRET;
            try {
                env.JWT_ACCESS_SECRET = "";
                assert.throws(
                    () =>
                        generateAccessToken({
                            id: "user_101",
                            tenantId: "tenant_acme",
                            role: "admin"
                        }),
                    { message: "JWT_ACCESS_SECRET is not configured" }
                );
                assert.throws(
                    () => verifyAccessToken("any.token.here"),
                    { message: "JWT_ACCESS_SECRET is not configured" }
                );
            } finally {
                env.JWT_ACCESS_SECRET = originalSecret;
            }
        });
    });
});
