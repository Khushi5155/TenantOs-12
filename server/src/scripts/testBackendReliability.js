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
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const errorHandler = require("../middleware/errorHandler");
const { assertTenantDatabaseContext } = require("../utils/tenantContext");
const { redactSensitiveText } = require("../utils/redact");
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

describe("Week 2 Phase 4: Backend Error Handling & Reliability", () => {
    const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
    const originalFindOne = Tenant.findOne;

    let publicServer;
    let publicBaseUrl;
    let testServer;
    let testBaseUrl;

    let acmeConnection;
    let globexConnection;
    let controllerExecuted;
    let simulatedControllerError;

    before(async () => {
        await new Promise((resolve) => {
            publicServer = app.listen(0, "127.0.0.1", () => {
                publicBaseUrl = `http://127.0.0.1:${publicServer.address().port}`;
                resolve();
            });
        });

        const testApp = express();
        testApp.use(express.json());

        testApp.get(
            "/api/reliability/tenant-data",
            tenantResolver,
            tenantDatabase,
            async (req, res, next) => {
                try {
                    if (simulatedControllerError) {
                        throw simulatedControllerError;
                    }

                    controllerExecuted = true;
                    const { tenant, connection } = assertTenantDatabaseContext(req);

                    res.status(200).json({
                        success: true,
                        tenantId: tenant.tenantId,
                        databaseName: connection.name
                    });
                } catch (err) {
                    next(err);
                }
            }
        );

        testApp.get(
            "/api/reliability/direct-db-middleware",
            (req, res, next) => {
                if (req.headers["x-test-bad-tenant"] === "master") {
                    req.tenant = {
                        tenantId: "tenant_acme",
                        databaseName: "tenantos_master",
                        status: "active"
                    };
                } else if (req.headers["x-test-bad-tenant"] === "invalid_name") {
                    req.tenant = {
                        tenantId: "tenant_acme",
                        databaseName: "invalid_db",
                        status: "active"
                    };
                }
                next();
            },
            tenantDatabase,
            (req, res) => {
                controllerExecuted = true;
                res.status(200).json({ success: true });
            }
        );

        testApp.use(errorHandler);

        await new Promise((resolve) => {
            testServer = testApp.listen(0, "127.0.0.1", () => {
                testBaseUrl = `http://127.0.0.1:${testServer.address().port}`;
                resolve();
            });
        });
    });

    after(async () => {
        tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        Tenant.findOne = originalFindOne;

        if (publicServer) {
            await new Promise((resolve, reject) => {
                publicServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
        if (testServer) {
            await new Promise((resolve, reject) => {
                testServer.close((err) => (err ? reject(err) : resolve()));
            });
        }
    });

    beforeEach(() => {
        const fixtures = createFixtures();
        controllerExecuted = false;
        simulatedControllerError = null;

        acmeConnection = createMockConnection("tenantos_acme", 1);
        globexConnection = createMockConnection("tenantos_globex", 1);

        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => fixtures[query.subdomain] || null
            })
        });

        tenantConnectionManager.getTenantConnection = async (tenant) => {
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

    describe("Group A — Tenant Resolution & Context Errors", () => {
        it("returns 404 for unknown tenant and 403 for inactive tenant", async () => {
            const unknownRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "unknown.localhost" }
            });
            assert.equal(unknownRes.status, 404);
            assert.deepEqual(unknownRes.body, {
                success: false,
                code: "TENANT_NOT_FOUND",
                message: "Tenant not found"
            });
            assert.equal(controllerExecuted, false);

            const inactiveRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "suspended.localhost" }
            });
            assert.equal(inactiveRes.status, 403);
            assert.deepEqual(inactiveRes.body, {
                success: false,
                code: "TENANT_INACTIVE",
                message: "This organization is currently unavailable"
            });
            assert.equal(controllerExecuted, false);
        });

        it("rejects missing tenant context and invalid tenant configurations with 400", async () => {
            const missingRes = await requestJson(testBaseUrl, "/api/reliability/direct-db-middleware");
            assert.equal(missingRes.status, 400);
            assert.deepEqual(missingRes.body, {
                success: false,
                code: "TENANT_CONTEXT_MISSING",
                message: "Tenant context is required"
            });
            assert.equal(controllerExecuted, false);

            for (const headerValue of ["master", "invalid_name"]) {
                const badConfigRes = await requestJson(
                    testBaseUrl,
                    "/api/reliability/direct-db-middleware",
                    { headers: { "x-test-bad-tenant": headerValue } }
                );
                assert.equal(badConfigRes.status, 400);
                assert.deepEqual(badConfigRes.body, {
                    success: false,
                    code: "INVALID_TENANT_CONFIGURATION",
                    message: "Invalid tenant configuration"
                });
                assert.equal(controllerExecuted, false);
            }
        });
    });

    describe("Group B — Tenant Database Connection Failures", () => {
        it("forwards acquisition failure, leaves req.tenantConnection absent, skips controller, and returns 503", async () => {
            tenantConnectionManager.getTenantConnection = async () => {
                const err = new Error("Simulated connection manager rejection on cluster node");
                err.statusCode = 503;
                err.code = "TENANT_DATABASE_UNAVAILABLE";
                throw err;
            };

            const req = {
                tenant: createFixtures().acme,
                tenantConnection: { stale: true }
            };
            let forwardedError = null;
            await tenantDatabase(req, {}, (err) => {
                forwardedError = err;
            });

            assert.ok(forwardedError);
            assert.equal(forwardedError.statusCode, 503);
            assert.equal("tenantConnection" in req, false);

            const res = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(res.status, 503);
            assert.deepEqual(res.body, {
                success: false,
                code: "TENANT_DATABASE_UNAVAILABLE",
                message: "Tenant database is temporarily unavailable"
            });
            assert.equal(controllerExecuted, false);
        });
    });

    describe("Group C — Connection Timeout Handling", () => {
        it("classifies MongoDB selection, network, and Mongoose buffering timeouts as controlled 503 responses", async () => {
            const timeoutErrors = [
                Object.assign(new Error("Server selection timed out after 10000 ms"), {
                    name: "MongooseServerSelectionError"
                }),
                Object.assign(new Error("Socket connection timed out after 10000 ms"), {
                    name: "MongoNetworkTimeoutError"
                }),
                Object.assign(new Error("Wait queue timed out waiting for pool connection"), {
                    name: "MongoWaitQueueTimeoutError"
                }),
                Object.assign(new Error("Operation users.findOne() buffering timed out after 10000ms"), {
                    name: "MongooseError"
                })
            ];

            for (const timeoutErr of timeoutErrors) {
                tenantConnectionManager.getTenantConnection = async () => {
                    throw timeoutErr;
                };

                const res = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                    headers: { "X-Tenant-Host": "acme.localhost" }
                });

                assert.equal(res.status, 503);
                assert.deepEqual(res.body, {
                    success: false,
                    code: "TENANT_DATABASE_TIMEOUT",
                    message: "Tenant database request timed out. Please try again"
                });
                assert.equal(JSON.stringify(res.body).includes("10000"), false);
                assert.equal(JSON.stringify(res.body).includes("stack"), false);
                assert.equal(controllerExecuted, false);
            }

            // Verify Express server stays operational after timeouts
            tenantConnectionManager.getTenantConnection = async () => globexConnection;
            const healthyRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "globex.localhost" }
            });
            assert.equal(healthyRes.status, 200);
            assert.equal(healthyRes.body.databaseName, "tenantos_globex");
        });
    });

    describe("Group D — Connection State and Recovery", () => {
        it("rejects unready, mismatched, and master connections", async () => {
            tenantConnectionManager.getTenantConnection = async () =>
                createMockConnection("tenantos_acme", 0);
            const unreadyRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(unreadyRes.status, 503);
            assert.equal(controllerExecuted, false);

            tenantConnectionManager.getTenantConnection = async () =>
                createMockConnection("tenantos_globex", 1);
            const mismatchRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(mismatchRes.status, 403);
            assert.equal(mismatchRes.body.message, "Tenant database configuration mismatch");
            assert.equal(controllerExecuted, false);

            tenantConnectionManager.getTenantConnection = async () =>
                createMockConnection("tenantos_master", 1);
            const masterRes = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(masterRes.status, 403);
            assert.equal(masterRes.body.message, "Tenant database configuration mismatch");
            assert.equal(controllerExecuted, false);
        });

        it("isolates Acme transient failure from Globex and recovers when Acme becomes healthy again", async () => {
            let acmeHealthy = false;
            tenantConnectionManager.getTenantConnection = async (tenant) => {
                if (tenant.tenantId === "tenant_acme") {
                    if (!acmeHealthy) {
                        const err = new Error("Transient network failure for tenant_acme");
                        err.name = "MongoNetworkError";
                        throw err;
                    }
                    return acmeConnection;
                }
                return globexConnection;
            };

            const acmeFail = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(acmeFail.status, 503);
            assert.equal(controllerExecuted, false);

            // Globex must remain completely unaffected and receive only tenantos_globex
            const globexOk = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "globex.localhost" }
            });
            assert.equal(globexOk.status, 200);
            assert.equal(globexOk.body.tenantId, "tenant_globex");
            assert.equal(globexOk.body.databaseName, "tenantos_globex");

            // Acme recovers once transient failure clears
            acmeHealthy = true;
            controllerExecuted = false;
            const acmeRecovered = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(acmeRecovered.status, 200);
            assert.equal(acmeRecovered.body.tenantId, "tenant_acme");
            assert.equal(acmeRecovered.body.databaseName, "tenantos_acme");
        });
    });

    describe("Group E — Error Response Security & Logging", () => {
        it("redacts sensitive values in dev logs and returns safe 500 on unexpected controller errors", async () => {
            const redacted = redactSensitiveText(
                "Auth failed Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig password=my_dev_pass secret=my_dev_secret"
            );
            assert.equal(redacted.includes("eyJhbGciOiJIUzI1NiJ9"), false);
            assert.equal(redacted.includes("my_dev_pass"), false);
            assert.equal(redacted.includes("my_dev_secret"), false);
            assert.equal(redacted.includes("[REDACTED]"), true);

            simulatedControllerError = new Error(
                "Unexpected internal query error token=secret_dev_token on internal-host-09"
            );

            const originalConsoleError = console.error;
            const logged = [];
            console.error = (...args) => logged.push(args.map((a) => JSON.stringify(a)).join(" "));

            let res;
            try {
                res = await requestJson(testBaseUrl, "/api/reliability/tenant-data", {
                    headers: { "X-Tenant-Host": "acme.localhost" }
                });
            } finally {
                console.error = originalConsoleError;
            }

            assert.equal(res.status, 500);
            assert.deepEqual(res.body, {
                success: false,
                code: "INTERNAL_ERROR",
                message: "Internal server error"
            });
            assert.equal(JSON.stringify(res.body).includes("internal-host-09"), false);
            assert.equal(JSON.stringify(res.body).includes("secret_dev_token"), false);

            const logOutput = logged.join("\n");
            assert.equal(logOutput.includes("secret_dev_token"), false);
            assert.equal(logOutput.includes("[REDACTED]"), true);
            assert.equal(logOutput.includes("tenant_acme"), true);
        });

        it("omits raw internal error messages and stack traces from production logs and responses", async () => {
            const serverDir = path.resolve(__dirname, "../..");

            const { stdout } = await execFileAsync(
                process.execPath,
                [
                    "-e",
                    [
                        "const http = require('node:http');",
                        "const express = require('express');",
                        "const errorHandler = require('./src/middleware/errorHandler');",
                        "const logs = [];",
                        "console.error = (...a) => logs.push(JSON.stringify(a));",
                        "const app = express();",
                        "app.get('/boom', (req, res, next) => { next(new Error('INTERNAL_SENSITIVE_CLUSTER_MSG')); });",
                        "app.get('/timeout', (req, res, next) => { const e = new Error('INTERNAL_TIMEOUT_HOST_99'); e.name = 'MongooseServerSelectionError'; next(e); });",
                        "app.use(errorHandler);",
                        "const srv = app.listen(0, '127.0.0.1', async () => {",
                        "  const port = srv.address().port;",
                        "  const get = (p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, r => { let b=''; r.on('data', c => b+=c); r.on('end', () => res({ status: r.statusCode, body: JSON.parse(b) })); }).on('error', rej));",
                        "  try {",
                        "    const boom = await get('/boom');",
                        "    const timeout = await get('/timeout');",
                        "    console.log(JSON.stringify({ boom, timeout, logs: logs.join('\\n') }));",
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
                        JWT_ACCESS_SECRET: "ephemeral-prod-reliability-secret"
                    }
                }
            );

            const out = JSON.parse(stdout.trim());
            assert.equal(out.boom.status, 500);
            assert.deepEqual(out.boom.body, {
                success: false,
                code: "INTERNAL_ERROR",
                message: "Internal server error"
            });
            assert.equal(out.timeout.status, 503);
            assert.deepEqual(out.timeout.body, {
                success: false,
                code: "DATABASE_TIMEOUT",
                message: "Database request timed out. Please try again"
            });
            assert.equal(out.logs.includes("INTERNAL_SENSITIVE_CLUSTER_MSG"), false);
            assert.equal(out.logs.includes("INTERNAL_TIMEOUT_HOST_99"), false);
            assert.equal(out.logs.includes("at "), false);
        });

        it("delegates cleanly to next(err) if response headers were already sent", () => {
            let delegatedError = null;
            const res = {
                headersSent: true,
                status() {
                    throw new Error("Should not write status after headersSent");
                }
            };
            const expectedErr = new Error("Post-header failure");

            errorHandler(expectedErr, { method: "GET", path: "/stream" }, res, (err) => {
                delegatedError = err;
            });

            assert.strictEqual(delegatedError, expectedErr);
        });
    });

    describe("Group F — Regression Checks", () => {
        it("preserves public /api/health and /api/tenant/resolve without tenant DB connections", async () => {
            let managerCalled = false;
            tenantConnectionManager.getTenantConnection = async () => {
                managerCalled = true;
                return acmeConnection;
            };

            const healthRes = await requestJson(publicBaseUrl, "/api/health");
            assert.equal(healthRes.status, 200);
            assert.equal(healthRes.body.success, true);

            const resolveRes = await requestJson(publicBaseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(resolveRes.status, 200);
            assert.equal(resolveRes.body.data.tenantId, "tenant_acme");
            assert.equal(managerCalled, false);
        });
    });
});
