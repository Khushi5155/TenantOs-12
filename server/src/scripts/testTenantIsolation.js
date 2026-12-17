const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const express = require("express");
const mongoose = require("mongoose");

const execFileAsync = promisify(execFile);

process.env.NODE_ENV = "test";
process.env.TENANT_HOST_SOURCE = "header";
process.env.TENANT_BASE_DOMAIN = "tenantos.com";
if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const Tenant = require("../models/Tenant");
const userSchema = require("../models/User");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");
const errorHandler = require("../middleware/errorHandler");
const { assertTenantDatabaseContext, getTenantModel } = require("../utils/tenantContext");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

const createTenantFixtures = () => ({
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

describe("Week 2 Phase 3: Strict Tenant Isolation", () => {
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
    const originalFindOne = Tenant.findOne;

    let publicAppServer;
    let publicBaseUrl;
    let isolationServer;
    let isolationBaseUrl;

    let acmeConnection;
    let globexConnection;
    let connectionCalls;
    let executionOrder;
    let controllerExecuted;

    before(async () => {
        await new Promise((resolve) => {
            publicAppServer = app.listen(0, "127.0.0.1", () => {
                publicBaseUrl = `http://127.0.0.1:${publicAppServer.address().port}`;
                resolve();
            });
        });

        const isolationApp = express();
        isolationApp.use(express.json());

        const trackOrder = (stage) => (req, res, next) => {
            executionOrder.push(stage);
            next();
        };

        // Protected route enforcing full order: tenantResolver -> tenantDatabase -> authMiddleware -> controller
        isolationApp.post(
            "/api/isolated/tenants/:tenantId/databases/:databaseName/records",
            trackOrder("entry"),
            tenantResolver,
            trackOrder("afterResolver"),
            tenantDatabase,
            trackOrder("afterTenantDatabase"),
            authMiddleware,
            trackOrder("afterAuth"),
            (req, res) => {
                controllerExecuted = true;
                executionOrder.push("controller");

                const { tenant, connection } = assertTenantDatabaseContext(req);
                const TenantUser = getTenantModel(req, "User", userSchema);

                res.status(200).json({
                    success: true,
                    resolvedTenantId: tenant.tenantId,
                    resolvedSubdomain: tenant.subdomain,
                    connectedDb: connection.name,
                    authTenantId: req.user.tenantId,
                    modelDb: TenantUser.db.name
                });
            }
        );

        // Route intentionally omitting tenantDatabase to verify guard fails safely
        isolationApp.get(
            "/api/isolated/missing-db-middleware",
            tenantResolver,
            (req, res) => {
                controllerExecuted = true;
                getTenantModel(req, "User", userSchema);
                res.status(200).json({ success: true });
            }
        );

        isolationApp.use(errorHandler);

        await new Promise((resolve) => {
            isolationServer = isolationApp.listen(0, "127.0.0.1", () => {
                isolationBaseUrl = `http://127.0.0.1:${isolationServer.address().port}`;
                resolve();
            });
        });
    });

    after(async () => {
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;

        if (publicAppServer) {
            await new Promise((resolve, reject) => {
                publicAppServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
        if (isolationServer) {
            await new Promise((resolve, reject) => {
                isolationServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
    });

    beforeEach(() => {
        const fixtures = createTenantFixtures();
        connectionCalls = [];
        executionOrder = [];
        controllerExecuted = false;

        acmeConnection = createMockConnection("tenantos_acme", 1);
        globexConnection = createMockConnection("tenantos_globex", 1);

        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => fixtures[query.subdomain] || null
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
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;
    });

    describe("Test Group A — Tenant Database Isolation", () => {
        it("isolates Acme and Globex to strictly separate tenant connections and database names", async () => {
            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });
            const globexToken = generateAccessToken({
                id: "user_globex_1",
                tenantId: "tenant_globex",
                role: "admin"
            });

            const acmeRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: JSON.stringify({})
                }
            );

            assert.equal(acmeRes.status, 200);
            assert.equal(acmeRes.body.resolvedTenantId, "tenant_acme");
            assert.equal(acmeRes.body.connectedDb, "tenantos_acme");
            assert.equal(acmeRes.body.modelDb, "tenantos_acme");
            assert.notEqual(acmeRes.body.connectedDb, "tenantos_globex");

            const globexRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_globex/databases/tenantos_globex/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "globex.localhost",
                        Authorization: `Bearer ${globexToken}`
                    },
                    body: JSON.stringify({})
                }
            );

            assert.equal(globexRes.status, 200);
            assert.equal(globexRes.body.resolvedTenantId, "tenant_globex");
            assert.equal(globexRes.body.connectedDb, "tenantos_globex");
            assert.equal(globexRes.body.modelDb, "tenantos_globex");
            assert.notEqual(globexRes.body.connectedDb, "tenantos_acme");

            assert.notStrictEqual(acmeConnection, globexConnection);
            assert.notEqual(acmeConnection.name, globexConnection.name);
            assert.equal(mongoose.models.User, undefined);
        });

        it("blocks connection manager mismatches where returned connection does not match req.tenant.databaseName", async () => {
            tenantConnectionManager.getTenantConnection = async () => globexConnection;

            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const res = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: JSON.stringify({})
                }
            );

            assert.equal(res.status, 403);
            assert.equal(res.body.message, "Tenant database configuration mismatch");
            assert.equal(controllerExecuted, false);
        });
    });

    describe("Test Group B — Client-Side Tenant Switching Prevention", () => {
        it("ignores client attempts to switch tenant via body, query, params, and custom headers", async () => {
            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const res = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_globex/databases/tenantos_globex/records?tenantId=tenant_globex&databaseName=tenantos_globex",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        "X-Tenant-Id": "tenant_globex",
                        "X-Database-Name": "tenantos_globex",
                        "X-Forwarded-Host": "globex.tenantos.com",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: JSON.stringify({
                        tenantId: "tenant_globex",
                        subdomain: "globex",
                        databaseName: "tenantos_globex",
                        tenantDatabase: "tenantos_master"
                    })
                }
            );

            assert.equal(res.status, 200);
            assert.equal(res.body.resolvedTenantId, "tenant_acme");
            assert.equal(res.body.resolvedSubdomain, "acme");
            assert.equal(res.body.connectedDb, "tenantos_acme");
            assert.equal(res.body.modelDb, "tenantos_acme");
            assert.equal(connectionCalls.length, 1);
            assert.equal(connectionCalls[0].tenantId, "tenant_acme");
            assert.equal(connectionCalls[0].databaseName, "tenantos_acme");
        });

        it("freezes req.tenant after resolution so downstream mutations cannot alter tenant context", async () => {
            const req = { get: () => "acme.localhost" };
            let nextErr;

            await tenantResolver(req, {}, (err) => {
                nextErr = err;
            });

            assert.equal(nextErr, undefined);
            assert.equal(Object.isFrozen(req.tenant), true);

            req.tenant.databaseName = "tenantos_globex";
            req.tenant.tenantId = "tenant_globex";
            assert.equal(req.tenant.databaseName, "tenantos_acme");
            assert.equal(req.tenant.tenantId, "tenant_acme");
        });
    });

    describe("Test Group C — Missing & Invalid Context Enforcement", () => {
        it("rejects missing req.tenant, missing databaseName, inactive tenant, and master DB target", async () => {
            const invalidCases = [
                { tenant: undefined, expectedStatus: 400, expectedCode: "TENANT_CONTEXT_MISSING" },
                { tenant: null, expectedStatus: 400, expectedCode: "TENANT_CONTEXT_MISSING" },
                { tenant: { tenantId: "tenant_acme" }, expectedStatus: 400, expectedCode: "TENANT_CONTEXT_MISSING" },
                {
                    tenant: { tenantId: "tenant_acme", databaseName: "tenantos_master", status: "active" },
                    expectedStatus: 400,
                    expectedCode: "INVALID_TENANT_CONFIGURATION"
                },
                {
                    tenant: { tenantId: "tenant_suspended", databaseName: "tenantos_suspended", status: "inactive" },
                    expectedStatus: 403,
                    expectedCode: "TENANT_INACTIVE"
                }
            ];

            for (const testCase of invalidCases) {
                const req = { tenant: testCase.tenant };
                let err = null;
                await tenantDatabase(req, {}, (e) => {
                    err = e;
                });

                assert.ok(err);
                assert.equal(err.statusCode, testCase.expectedStatus);
                assert.equal(err.code, testCase.expectedCode);
                assert.equal("tenantConnection" in req, false);
                assert.equal(connectionCalls.length, 0);
            }
        });

        it("rejects controller DB access when tenantDatabase middleware was skipped or connection is unready/mismatched", async () => {
            const skippedRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/missing-db-middleware",
                { headers: { "X-Tenant-Host": "acme.localhost" } }
            );
            assert.equal(skippedRes.status, 403);
            assert.equal(skippedRes.body.message, "Tenant database context is required");

            assert.throws(
                () =>
                    assertTenantDatabaseContext({
                        tenant: createTenantFixtures().acme,
                        tenantConnection: createMockConnection("tenantos_acme", 0)
                    }),
                { statusCode: 503, code: "TENANT_DATABASE_UNAVAILABLE" }
            );

            assert.throws(
                () =>
                    assertTenantDatabaseContext({
                        tenant: createTenantFixtures().acme,
                        tenantConnection: createMockConnection("tenantos_globex", 1)
                    }),
                { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
            );

            assert.throws(
                () =>
                    assertTenantDatabaseContext({
                        tenant: createTenantFixtures().acme,
                        tenantConnection: createMockConnection("tenantos_master", 1)
                    }),
                { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
            );

            // Strengthened databaseName format and length validation
            for (const badDbName of [
                "invalid_database",
                "tenantos_master",
                `tenantos_${"a".repeat(60)}`
            ]) {
                assert.throws(
                    () =>
                        assertTenantDatabaseContext({
                            tenant: {
                                ...createTenantFixtures().acme,
                                databaseName: badDbName
                            },
                            tenantConnection: createMockConnection(badDbName, 1)
                        }),
                    { statusCode: 400, code: "INVALID_TENANT_CONFIGURATION" }
                );
            }

            // Strengthened req.user.tenantId validation when req.user exists
            for (const badUser of [
                {},
                { userId: "user_1" },
                { tenantId: "" },
                { tenantId: null },
                { tenantId: 123 },
                { tenantId: "tenant_globex" }
            ]) {
                assert.throws(
                    () =>
                        assertTenantDatabaseContext({
                            tenant: createTenantFixtures().acme,
                            tenantConnection: createMockConnection("tenantos_acme", 1),
                            user: badUser
                        }),
                    { statusCode: 403, code: "TENANT_MISMATCH" }
                );
            }
        });
    });

    describe("Test Group D — Unknown and Inactive Tenants", () => {
        it("rejects unknown (404) and inactive (403) tenants before tenantDatabase or controller runs", async () => {
            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const unknownRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "nonexistent.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: "{}"
                }
            );
            assert.equal(unknownRes.status, 404);
            assert.equal(connectionCalls.length, 0);
            assert.equal(controllerExecuted, false);

            const inactiveRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "suspended.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: "{}"
                }
            );
            assert.equal(inactiveRes.status, 403);
            assert.equal(connectionCalls.length, 0);
            assert.equal(controllerExecuted, false);
        });
    });

    describe("Test Group E — Database Failure Resilience", () => {
        it("returns safe 503 on connection failure without leaking internal error details and keeps server healthy for other tenants", async () => {
            tenantConnectionManager.getTenantConnection = async (tenant) => {
                if (tenant.tenantId === "tenant_acme") {
                    const err = new Error(
                        "Simulated tenant database connection failure (internal test detail)"
                    );
                    err.statusCode = 503;
                    err.code = "TENANT_DATABASE_UNAVAILABLE";
                    throw err;
                }
                return globexConnection;
            };

            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });
            const globexToken = generateAccessToken({
                id: "user_globex_1",
                tenantId: "tenant_globex",
                role: "admin"
            });

            const failRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: "{}"
                }
            );

            assert.equal(failRes.status, 503);
            assert.deepEqual(failRes.body, {
                success: false,
                code: "TENANT_DATABASE_UNAVAILABLE",
                message: "Tenant database is temporarily unavailable"
            });
            assert.equal(controllerExecuted, false);
            assert.equal(
                JSON.stringify(failRes.body).includes("internal test detail"),
                false
            );

            // Subsequent healthy tenant request continues succeeding
            const globexRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_globex/databases/tenantos_globex/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "globex.localhost",
                        Authorization: `Bearer ${globexToken}`
                    },
                    body: "{}"
                }
            );

            assert.equal(globexRes.status, 200);
            assert.equal(globexRes.body.connectedDb, "tenantos_globex");
            assert.equal(controllerExecuted, true);
        });
    });

    describe("Test Group F — Middleware Order & Public Route Preservation", () => {
        it("enforces tenantResolver -> tenantDatabase -> authMiddleware -> controller and rejects cross-tenant JWTs", async () => {
            const acmeToken = generateAccessToken({
                id: "user_acme_1",
                tenantId: "tenant_acme",
                role: "admin"
            });

            const okRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_acme/databases/tenantos_acme/records",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Tenant-Host": "acme.localhost",
                        Authorization: `Bearer ${acmeToken}`
                    },
                    body: "{}"
                }
            );

            assert.equal(okRes.status, 200);
            assert.deepEqual(executionOrder, [
                "entry",
                "afterResolver",
                "afterTenantDatabase",
                "afterAuth",
                "controller"
            ]);

            executionOrder = [];
            controllerExecuted = false;

            // Cross-tenant JWT: Acme token sent to Globex subdomain
            const crossRes = await requestJson(
                isolationBaseUrl,
                "/api/isolated/tenants/tenant_globex/databases/tenantos_globex/records",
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
            assert.equal(controllerExecuted, false);
            assert.deepEqual(executionOrder, [
                "entry",
                "afterResolver",
                "afterTenantDatabase"
            ]);
        });

        it("keeps public health and tenant resolution routes functional without tenant DB context", async () => {
            const healthRes = await requestJson(publicBaseUrl, "/api/health");
            assert.equal(healthRes.status, 200);

            const resolveRes = await requestJson(publicBaseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "globex.localhost" }
            });
            assert.equal(resolveRes.status, 200);
            assert.equal(resolveRes.body.data.tenantId, "tenant_globex");
            assert.equal(connectionCalls.length, 0);
        });

        it("keeps Express trust proxy disabled in production and ignores spoofed X-Forwarded-Host and X-Tenant-Host", async () => {
            const serverDir = path.resolve(__dirname, "../..");

            const { stdout } = await execFileAsync(
                process.execPath,
                [
                    "-e",
                    [
                        "const http = require('node:http');",
                        "const assert = require('node:assert/strict');",
                        "const Tenant = require('./src/models/Tenant');",
                        "const fixtures = {",
                        "  acme: { _id: '1', tenantId: 'tenant_acme', companyName: 'Acme Corporation', subdomain: 'acme', databaseName: 'tenantos_acme', status: 'active', branding: { logo: null, primaryColor: '#2563EB', secondaryColor: '#F8FAFC' } },",
                        "  globex: { _id: '2', tenantId: 'tenant_globex', companyName: 'Globex Corporation', subdomain: 'globex', databaseName: 'tenantos_globex', status: 'active', branding: { logo: null, primaryColor: '#7C3AED', secondaryColor: '#F5F3FF' } }",
                        "};",
                        "Tenant.findOne = (q) => ({ select: () => ({ lean: async () => fixtures[q.subdomain] || null }) });",
                        "const { app } = require('./src/server');",
                        "assert.equal(app.get('trust proxy'), false);",
                        "const srv = app.listen(0, '127.0.0.1', async () => {",
                        "  const port = srv.address().port;",
                        "  const send = (headers) => new Promise((res, rej) => {",
                        "    const req = http.request({ host: '127.0.0.1', port, path: '/api/tenant/resolve', headers }, (r) => {",
                        "      let b = ''; r.on('data', c => b += c); r.on('end', () => res({ status: r.statusCode, body: JSON.parse(b) }));",
                        "    }); req.on('error', rej); req.end();",
                        "  });",
                        "  try {",
                        "    const acmeHost = await send({ Host: 'acme.tenantos.com', 'X-Forwarded-Host': 'globex.tenantos.com', 'X-Tenant-Host': 'globex.tenantos.com' });",
                        "    const fallbackHost = await send({ Host: '127.0.0.1:' + port, 'X-Forwarded-Host': 'acme.tenantos.com', 'X-Tenant-Host': 'acme.tenantos.com' });",
                        "    console.log(JSON.stringify({ acmeHost, fallbackHost }));",
                        "  } finally { srv.close(); }",
                        "});"
                    ].join(" ")
                ],
                {
                    cwd: serverDir,
                    env: {
                        PATH: process.env.PATH,
                        NODE_ENV: "production",
                        TENANT_HOST_SOURCE: "request",
                        CLIENT_ORIGIN: "https://acme.tenantos.com",
                        JWT_ACCESS_SECRET: "ephemeral-prod-proxy-test-secret"
                    }
                }
            );

            const lines = stdout.trim().split(/\r?\n/);
            const output = JSON.parse(lines[lines.length - 1]);
            assert.equal(output.acmeHost.status, 200);
            assert.equal(output.acmeHost.body.data.tenantId, "tenant_acme");
            assert.equal(output.fallbackHost.status, 400);
            assert.equal(output.fallbackHost.body.message, "Invalid tenant hostname");
        });
    });
});
