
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
const userSchema = require("../models/User");
const roleSchema = require("../models/Role");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");
const errorHandler = require("../middleware/errorHandler");
const { hashPassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

const SAMPLE_TENANTS = {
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
};

function requestJson(
    baseUrl,
    requestPath,
    { method = "GET", headers = {}, body } = {}
) {
    return new Promise((resolve, reject) => {
        const url = new URL(requestPath, baseUrl);

        const req = http.request(
            url,
            { method, headers },
            (res) => {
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
            }
        );

        req.on("error", reject);

        if (body !== undefined) {
            req.write(body);
        }

        req.end();
    });
}

describe(
    "Week 2 Phase 2: Tenant Database Context Middleware",
    () => {
        const originalGetTenantConnection =
            tenantConnectionManager.getTenantConnection;

        const originalFindOne = Tenant.findOne;
        const originalTestPassword = process.env.TEST_USER_PASSWORD;

        let appServer;
        let appBaseUrl;

        let pipelineServer;
        let pipelineBaseUrl;

        let acmeConnection;
        let globexConnection;

        let connectionCalls;
        let hashedTestPassword;

        const attachMockUsers = (conn, users) => {
            const TenantUser = conn.models.User || conn.model("User", userSchema);
            TenantUser.findOne = (query = {}) => ({
                select: async () => users.find((u) => u.email === query.email) || null
            });
            TenantUser.findById = (id) => ({
                select: async () => users.find((u) => String(u._id) === String(id)) || null
            });
            const TenantRole = conn.models.Role || conn.model("Role", roleSchema);
            TenantRole.findOne = () => ({
                select: async () => null
            });
        };

        before(async () => {
            process.env.TEST_USER_PASSWORD =
                originalTestPassword || crypto.randomBytes(16).toString("hex");
            hashedTestPassword = await hashPassword(process.env.TEST_USER_PASSWORD);

            await new Promise((resolve) => {
                appServer = app.listen(0, "127.0.0.1", () => {
                    const { port } = appServer.address();

                    appBaseUrl = `http://127.0.0.1:${port}`;

                    resolve();
                });
            });

            // Isolated Express app to verify:
            // tenantResolver -> tenantDatabase -> authMiddleware -> controller

            const testApp = express();

            testApp.use(express.json());

            testApp.post(
                "/api/test/tenant-db",
                tenantResolver,
                tenantDatabase,
                (req, res) => {
                    res.status(200).json({
                        success: true,
                        tenantId: req.tenant.tenantId,
                        connectedDb: req.tenantConnection.name
                    });
                }
            );

            testApp.get(
                "/api/test/protected-tenant-db",
                tenantResolver,
                tenantDatabase,
                authMiddleware,
                (req, res) => {
                    const TenantUser =
                        req.tenantConnection.models.User ||
                        req.tenantConnection.model("User", userSchema);

                    res.status(200).json({
                        success: true,
                        tenantId: req.tenant.tenantId,
                        connectedDb: req.tenantConnection.name,
                        userId: req.user.userId,
                        modelCollection: TenantUser.collection.name
                    });
                }
            );

            testApp.use(errorHandler);

            await new Promise((resolve) => {
                pipelineServer = testApp.listen(0, "127.0.0.1", () => {
                    const { port } = pipelineServer.address();

                    pipelineBaseUrl = `http://127.0.0.1:${port}`;

                    resolve();
                });
            });
        });

        after(async () => {
            tenantConnectionManager.getTenantConnection =
                originalGetTenantConnection;

            Tenant.findOne = originalFindOne;

            if (originalTestPassword === undefined) {
                delete process.env.TEST_USER_PASSWORD;
            } else {
                process.env.TEST_USER_PASSWORD = originalTestPassword;
            }

            if (appServer) {
                await new Promise((resolve, reject) => {
                    appServer.close((err) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            }

            if (pipelineServer) {
                await new Promise((resolve, reject) => {
                    pipelineServer.close((err) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            }
        });

        beforeEach(() => {
            connectionCalls = [];

            acmeConnection = mongoose.createConnection();

            Object.defineProperty(acmeConnection, "readyState", {
                value: 1,
                configurable: true
            });

            Object.defineProperty(acmeConnection, "name", {
                value: "tenantos_acme",
                configurable: true
            });

            globexConnection = mongoose.createConnection();

            Object.defineProperty(globexConnection, "readyState", {
                value: 1,
                configurable: true
            });

            Object.defineProperty(globexConnection, "name", {
                value: "tenantos_globex",
                configurable: true
            });

            attachMockUsers(acmeConnection, [
                {
                    _id: "675b00000000000000000101",
                    name: "Acme Admin",
                    email: "admin@acme.com",
                    passwordHash: hashedTestPassword,
                    role: "admin",
                    status: "active"
                }
            ]);

            attachMockUsers(globexConnection, [
                {
                    _id: "675b00000000000000000201",
                    name: "Globex Admin",
                    email: "admin@globex.com",
                    passwordHash: hashedTestPassword,
                    role: "admin",
                    status: "active"
                }
            ]);

            Tenant.findOne = (query) => ({
                select: () => ({
                    lean: async () => {
                        return SAMPLE_TENANTS[query.subdomain] || null;
                    }
                })
            });

            tenantConnectionManager.getTenantConnection = async (tenant) => {
                connectionCalls.push(tenant);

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
            tenantConnectionManager.getTenantConnection =
                originalGetTenantConnection;

            Tenant.findOne = originalFindOne;
        });

        describe(
            "A. Isolated Middleware Behavior (Mocked Connection Manager)",
            () => {
                it(
                    "attaches Acme connection to req.tenantConnection and calls next()",
                    async () => {
                        const req = {
                            tenant: SAMPLE_TENANTS.acme,
                            body: {},
                            query: {}
                        };

                        let nextArg = Symbol("uncalled");

                        await tenantDatabase(req, {}, (err) => {
                            nextArg = err;
                        });

                        assert.equal(connectionCalls.length, 1);

                        assert.strictEqual(
                            connectionCalls[0],
                            req.tenant
                        );

                        assert.strictEqual(
                            req.tenantConnection,
                            acmeConnection
                        );

                        assert.equal(nextArg, undefined);
                    }
                );

                it(
                    "attaches Globex connection to req.tenantConnection and calls next()",
                    async () => {
                        const req = {
                            tenant: SAMPLE_TENANTS.globex,
                            body: {},
                            query: {}
                        };

                        let nextArg = Symbol("uncalled");

                        await tenantDatabase(req, {}, (err) => {
                            nextArg = err;
                        });

                        assert.equal(connectionCalls.length, 1);

                        assert.strictEqual(
                            connectionCalls[0],
                            req.tenant
                        );

                        assert.strictEqual(
                            req.tenantConnection,
                            globexConnection
                        );

                        assert.equal(nextArg, undefined);
                    }
                );

                it(
                    "rejects missing or invalid req.tenant without calling connection manager",
                    async () => {
                        for (const badTenant of [
                            undefined,
                            null,
                            {},
                            { tenantId: "tenant_acme" }
                        ]) {
                            const req = {
                                tenant: badTenant,
                                tenantConnection: { stale: true }
                            };

                            let forwardedErr = null;

                            await tenantDatabase(req, {}, (err) => {
                                forwardedErr = err;
                            });

                            assert.equal(connectionCalls.length, 0);

                            assert.equal(
                                "tenantConnection" in req,
                                false
                            );

                            assert.ok(forwardedErr);

                            assert.equal(
                                forwardedErr.statusCode,
                                400
                            );

                            assert.equal(
                                forwardedErr.code,
                                "TENANT_CONTEXT_MISSING"
                            );
                        }
                    }
                );

                it(
                    "forwards connection acquisition failure and clears req.tenantConnection",
                    async () => {
                        tenantConnectionManager.getTenantConnection =
                            async () => {
                                const err = new Error(
                                    "Unable to establish tenant database connection"
                                );

                                err.statusCode = 503;
                                err.code = "TENANT_DATABASE_UNAVAILABLE";

                                throw err;
                            };

                        const req = {
                            tenant: SAMPLE_TENANTS.acme,
                            tenantConnection: { stale: true }
                        };

                        let forwardedErr = null;

                        await tenantDatabase(req, {}, (err) => {
                            forwardedErr = err;
                        });

                        assert.equal(
                            "tenantConnection" in req,
                            false
                        );

                        assert.ok(forwardedErr);

                        assert.equal(
                            forwardedErr.statusCode,
                            503
                        );

                        assert.equal(
                            forwardedErr.code,
                            "TENANT_DATABASE_UNAVAILABLE"
                        );
                    }
                );

                it(
                    "rejects non-ready connections and does not attach req.tenantConnection",
                    async () => {
                        for (const badConnection of [
                            null,
                            { readyState: 0 },
                            { readyState: 2 }
                        ]) {
                            tenantConnectionManager.getTenantConnection =
                                async () => badConnection;

                            const req = {
                                tenant: SAMPLE_TENANTS.acme
                            };

                            let forwardedErr = null;

                            await tenantDatabase(req, {}, (err) => {
                                forwardedErr = err;
                            });

                            assert.equal(
                                "tenantConnection" in req,
                                false
                            );

                            assert.ok(forwardedErr);

                            assert.equal(
                                forwardedErr.statusCode,
                                503
                            );

                            assert.equal(
                                forwardedErr.code,
                                "TENANT_DATABASE_UNAVAILABLE"
                            );
                        }
                    }
                );

                it(
                    "ignores client-supplied databaseName in request body, query, and headers",
                    async () => {
                        const req = {
                            tenant: SAMPLE_TENANTS.acme,

                            body: {
                                databaseName: "tenantos_globex",
                                tenantId: "tenant_globex"
                            },

                            query: {
                                databaseName: "tenantos_master"
                            },

                            headers: {
                                "x-database-name": "tenantos_globex"
                            }
                        };

                        let nextArg = Symbol("uncalled");

                        await tenantDatabase(req, {}, (err) => {
                            nextArg = err;
                        });

                        assert.equal(nextArg, undefined);

                        assert.equal(connectionCalls.length, 1);

                        assert.equal(
                            connectionCalls[0].databaseName,
                            "tenantos_acme"
                        );

                        assert.strictEqual(
                            req.tenantConnection,
                            acmeConnection
                        );
                    }
                );
            }
        );

        describe(
            "B. Express Route Integration & Security",
            () => {
                it(
                    "keeps /api/health and /api/tenant/resolve working without tenant DB context",
                    async () => {
                        const healthRes = await requestJson(
                            appBaseUrl,
                            "/api/health"
                        );

                        assert.equal(healthRes.status, 200);
                        assert.equal(healthRes.body.success, true);

                        const resolveRes = await requestJson(
                            appBaseUrl,
                            "/api/tenant/resolve",
                            {
                                headers: {
                                    "X-Tenant-Host": "acme.localhost"
                                }
                            }
                        );

                        assert.equal(resolveRes.status, 200);

                        assert.equal(
                            resolveRes.body.data.tenantId,
                            "tenant_acme"
                        );

                        assert.equal(connectionCalls.length, 0);
                    }
                );

                it(
                    "rejects unknown and inactive tenants before tenantDatabase executes",
                    async () => {
                        const unknownRes = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/tenant-db",
                            {
                                method: "POST",

                                headers: {
                                    "Content-Type": "application/json",
                                    "X-Tenant-Host": "unknown.localhost"
                                },

                                body: JSON.stringify({
                                    databaseName: "tenantos_acme"
                                })
                            }
                        );

                        assert.equal(unknownRes.status, 404);
                        assert.equal(connectionCalls.length, 0);

                        const inactiveRes = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/tenant-db",
                            {
                                method: "POST",

                                headers: {
                                    "Content-Type": "application/json",
                                    "X-Tenant-Host": "suspended.localhost"
                                },

                                body: JSON.stringify({
                                    databaseName: "tenantos_acme"
                                })
                            }
                        );

                        assert.equal(inactiveRes.status, 403);
                        assert.equal(connectionCalls.length, 0);
                    }
                );

                it(
                    "executes tenantResolver -> tenantDatabase -> authMiddleware -> handler and registers tenant models safely",
                    async () => {
                        const bodySpoofRes = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/tenant-db?databaseName=tenantos_master",
                            {
                                method: "POST",

                                headers: {
                                    "Content-Type": "application/json",
                                    "X-Tenant-Host": "acme.localhost"
                                },

                                body: JSON.stringify({
                                    databaseName: "tenantos_globex"
                                })
                            }
                        );

                        assert.equal(bodySpoofRes.status, 200);

                        assert.deepEqual(bodySpoofRes.body, {
                            success: true,
                            tenantId: "tenant_acme",
                            connectedDb: "tenantos_acme"
                        });

                        const acmeToken = generateAccessToken({
                            id: "test_acme_admin",
                            tenantId: "tenant_acme",
                            role: "admin"
                        });

                        const protectedAcme = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/protected-tenant-db",
                            {
                                headers: {
                                    "X-Tenant-Host": "acme.localhost",
                                    Authorization: `Bearer ${acmeToken}`
                                }
                            }
                        );

                        assert.equal(protectedAcme.status, 200);

                        assert.deepEqual(protectedAcme.body, {
                            success: true,
                            tenantId: "tenant_acme",
                            connectedDb: "tenantos_acme",
                            userId: "test_acme_admin",
                            modelCollection: "users"
                        });

                        assert.equal(mongoose.models.User, undefined);

                        const crossTenantRes = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/protected-tenant-db",
                            {
                                headers: {
                                    "X-Tenant-Host": "globex.localhost",
                                    Authorization: `Bearer ${acmeToken}`
                                }
                            }
                        );

                        assert.equal(crossTenantRes.status, 403);

                        assert.equal(
                            crossTenantRes.body.code,
                            "TENANT_MISMATCH"
                        );
                    }
                );

                // Updated test:
                // No MongoDB URI, username, password, or credential-like
                // string is included in this simulated failure.

                it(
                    "returns a safe 503 response without exposing internal connection details",
                    async () => {
                        tenantConnectionManager.getTenantConnection =
                            async () => {
                                const err = new Error(
                                    "Simulated tenant database connection failure (internal test detail)"
                                );

                                err.statusCode = 503;
                                err.code = "TENANT_DATABASE_UNAVAILABLE";

                                throw err;
                            };

                        const res = await requestJson(
                            pipelineBaseUrl,
                            "/api/test/tenant-db",
                            {
                                method: "POST",

                                headers: {
                                    "Content-Type": "application/json",
                                    "X-Tenant-Host": "acme.localhost"
                                },

                                body: "{}"
                            }
                        );

                        assert.equal(res.status, 503);

                        assert.deepEqual(res.body, {
                            success: false,
                            code: "TENANT_DATABASE_UNAVAILABLE",
                            message: "Tenant database is temporarily unavailable"
                        });

                        assert.equal(
                            JSON.stringify(res.body).includes(
                                "internal test detail"
                            ),
                            false
                        );
                    }
                );

                it(
                    "executes persistent tenant DB auth routes with JWT-before-DB ordering on /me and returns complete RBAC profile",
                    async () => {
                        const loginRes = await requestJson(
                            appBaseUrl,
                            "/api/auth/login",
                            {
                                method: "POST",
                                headers: {
                                    "Content-Type": "application/json",
                                    "X-Tenant-Host": "acme.localhost"
                                },
                                body: JSON.stringify({
                                    email: "admin@acme.com",
                                    password: process.env.TEST_USER_PASSWORD
                                })
                            }
                        );

                        assert.equal(loginRes.status, 200);
                        assert.equal(connectionCalls.length, 1);

                        assert.equal(
                            typeof loginRes.body.data.accessToken,
                            "string"
                        );

                        const meRes = await requestJson(
                            appBaseUrl,
                            "/api/auth/me",
                            {
                                headers: {
                                    "X-Tenant-Host": "acme.localhost",
                                    Authorization: `Bearer ${loginRes.body.data.accessToken}`
                                }
                            }
                        );

                        assert.equal(meRes.status, 200);
                        assert.equal(connectionCalls.length, 2);
                        assert.deepEqual(meRes.body.data.user, {
                            id: "675b00000000000000000101",
                            name: "Acme Admin",
                            email: "admin@acme.com",
                            role: "admin",
                            roleId: null,
                            roleName: null,
                            permissions: [],
                            tenantId: "tenant_acme"
                        });

                        assert.equal(
                            Object.hasOwn(meRes.body.data.user, "passwordHash"),
                            false
                        );

                        const crossMeRes = await requestJson(
                            appBaseUrl,
                            "/api/auth/me",
                            {
                                headers: {
                                    "X-Tenant-Host": "globex.localhost",
                                    Authorization: `Bearer ${loginRes.body.data.accessToken}`
                                }
                            }
                        );

                        assert.equal(crossMeRes.status, 403);
                        assert.equal(crossMeRes.body.code, "TENANT_MISMATCH");
                        assert.equal(connectionCalls.length, 2);
                    }
                );

                it(
                    "rejects an Acme token when accessing /me through Globex",
                    async () => {
                        const token = generateAccessToken({
                            id: "test_acme_admin",
                            tenantId: "tenant_acme",
                            role: "admin"
                        });

                        const meRes = await requestJson(
                            appBaseUrl,
                            "/api/auth/me",
                            {
                                headers: {
                                    "X-Tenant-Host": "globex.localhost",
                                    Authorization: `Bearer ${token}`
                                }
                            }
                        );

                        assert.equal(meRes.status, 403);
                    }
                );
            }
        );
    }
);
