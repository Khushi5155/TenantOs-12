const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");

const execFileAsync = promisify(execFile);

process.env.NODE_ENV = "test";
process.env.TENANT_HOST_SOURCE = "header";
process.env.TENANT_BASE_DOMAIN = "tenantos.com";
if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const env = require("../config/env");
const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");
const { findTenantBySubdomain } = require("../services/tenant.service");
const { extractTenantSubdomain } = require("../middleware/tenantResolver");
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

function requestJson(baseUrl, requestPath, { method = "GET", headers = {}, body } = {}) {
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

describe("Week 1 Backend Verification Suite", () => {
    let server;
    let baseUrl;
    const originalFindOne = Tenant.findOne;

    before(async () => {
        await new Promise((resolve) => {
            server = app.listen(0, "127.0.0.1", () => {
                const { port } = server.address();
                baseUrl = `http://127.0.0.1:${port}`;
                resolve();
            });
        });
    });

    after(async () => {
        Tenant.findOne = originalFindOne;
        if (server) {
            await new Promise((resolve, reject) => {
                server.close((err) => (err ? reject(err) : resolve()));
            });
        }
    });

    beforeEach(() => {
        Tenant.findOne = (query) => ({
            select: () => ({
                lean: async () => SAMPLE_TENANTS[query.subdomain] || null
            })
        });
    });

    describe("A. Database & Tenant Model", () => {
        it("rejects missing MASTER_DATABASE_URI safely", async () => {
            const originalUri = env.MASTER_DATABASE_URI;
            try {
                env.MASTER_DATABASE_URI = "";
                await assert.rejects(
                    () => connectMasterDatabase(),
                    { message: "MASTER_DATABASE_URI is not configured" }
                );
            } finally {
                env.MASTER_DATABASE_URI = originalUri;
            }
        });

        it("validates Tenant schema rules and defaults", async () => {
            const validDoc = new Tenant({
                tenantId: "tenant_acme",
                companyName: "Acme Corporation",
                subdomain: "ACME",
                databaseName: "tenantos_acme"
            });

            await validDoc.validate();
            assert.equal(validDoc.subdomain, "acme");
            assert.equal(validDoc.status, "active");
            assert.equal(validDoc.branding.logo, null);
            assert.equal(validDoc.branding.primaryColor, "#2563EB");
            assert.equal(validDoc.branding.secondaryColor, "#F8FAFC");

            const invalidDoc = new Tenant({
                tenantId: "tenant_bad",
                companyName: "",
                subdomain: "bad..sub",
                databaseName: "bad_db",
                status: "unknown",
                branding: { primaryColor: "red" }
            });

            await assert.rejects(
                () => invalidDoc.validate(),
                (validationError) => {
                    assert.equal(validationError.name, "ValidationError");
                    assert.ok(validationError.errors.companyName);
                    assert.ok(validationError.errors.subdomain);
                    assert.ok(validationError.errors.databaseName);
                    assert.ok(validationError.errors.status);
                    assert.ok(validationError.errors["branding.primaryColor"]);
                    return true;
                }
            );
        });

        it("normalizes subdomain lookups and skips DB query for invalid formats", async () => {
            const acme = await findTenantBySubdomain("  ACME  ");
            assert.equal(acme.tenantId, "tenant_acme");

            let dbCalled = false;
            Tenant.findOne = () => {
                dbCalled = true;
                return { select: () => ({ lean: async () => null }) };
            };

            const invalidResult = await findTenantBySubdomain("bad.sub");
            assert.equal(invalidResult, null);
            assert.equal(dbCalled, false);

            await assert.rejects(
                () => findTenantBySubdomain(""),
                { message: "Valid subdomain is required" }
            );
        });
    });

    describe("B. Tenant Hostname Extraction", () => {
        it("supports local and production tenant hostnames", () => {
            assert.equal(extractTenantSubdomain("acme.localhost"), "acme");
            assert.equal(extractTenantSubdomain("globex.localhost"), "globex");
            assert.equal(extractTenantSubdomain("acme.tenantos.com"), "acme");
            assert.equal(extractTenantSubdomain("globex.tenantos.com"), "globex");
            assert.equal(extractTenantSubdomain("  ACME.LOCALHOST. "), "acme");
        });

        it("rejects root, nested, and malformed hostnames", () => {
            const invalidHostnames = [
                "",
                "   ",
                null,
                "localhost",
                "tenantos.com",
                "a.b.localhost",
                "a.b.tenantos.com",
                "http://acme.localhost",
                "acme.localhost:5173",
                "acme.localhost/path",
                "acme@localhost",
                "eviltenantos.com",
                "acme.otherdomain.com",
                "-acme.localhost",
                "acme-.localhost",
                "ac--me.localhost",
                `${"a".repeat(64)}.localhost`
            ];

            for (const hostname of invalidHostnames) {
                assert.throws(
                    () => extractTenantSubdomain(hostname),
                    (err) => err.statusCode === 400 && err.code === "INVALID_HOSTNAME",
                    `Expected INVALID_HOSTNAME for: ${String(hostname)}`
                );
            }
        });
    });

    describe("C. API Endpoints, Public Security & Error Handling", () => {
        it("returns healthy response from GET /api/health", async () => {
            const res = await requestJson(baseUrl, "/api/health");
            assert.equal(res.status, 200);
            assert.deepEqual(res.body, {
                success: true,
                message: "TenantOS backend is running"
            });
        });

        it("resolves Acme and Globex without exposing internal fields", async () => {
            const acmeRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "acme.localhost" }
            });
            assert.equal(acmeRes.status, 200);
            assert.deepEqual(acmeRes.body, {
                success: true,
                message: "Tenant resolved successfully",
                data: {
                    tenantId: "tenant_acme",
                    companyName: "Acme Corporation",
                    subdomain: "acme",
                    status: "active",
                    branding: {
                        logo: null,
                        primaryColor: "#2563EB",
                        secondaryColor: "#F8FAFC"
                    }
                }
            });
            assert.equal("databaseName" in acmeRes.body.data, false);
            assert.equal("_id" in acmeRes.body.data, false);

            const globexRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "globex.tenantos.com" }
            });
            assert.equal(globexRes.status, 200);
            assert.equal(globexRes.body.data.tenantId, "tenant_globex");
            assert.equal(globexRes.body.data.branding.primaryColor, "#7C3AED");
            assert.equal("databaseName" in globexRes.body.data, false);
        });

        it("returns 404 for unknown tenant and 403 for inactive tenant", async () => {
            const unknownRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "unknown.localhost" }
            });
            assert.equal(unknownRes.status, 404);
            assert.deepEqual(unknownRes.body, {
                success: false,
                code: "TENANT_NOT_FOUND",
                message: "Tenant not found"
            });

            const inactiveRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                headers: { "X-Tenant-Host": "suspended.localhost" }
            });
            assert.equal(inactiveRes.status, 403);
            assert.deepEqual(inactiveRes.body, {
                success: false,
                code: "TENANT_INACTIVE",
                message: "This organization is currently unavailable"
            });
        });

        it("returns 400 for missing, nested, root, reserved, and invalid hostnames", async () => {
            const cases = [
                {},
                { "X-Tenant-Host": "localhost" },
                { "X-Tenant-Host": "tenantos.com" },
                { "X-Tenant-Host": "a.b.localhost" },
                { "X-Tenant-Host": "www.localhost" },
                { "X-Tenant-Host": "app.tenantos.com" },
                { "X-Tenant-Host": "api.tenantos.com" },
                { "X-Tenant-Host": "bad host" }
            ];

            for (const headers of cases) {
                const res = await requestJson(baseUrl, "/api/tenant/resolve", { headers });
                assert.equal(res.status, 400);
                assert.deepEqual(res.body, {
                    success: false,
                    code: "INVALID_HOSTNAME",
                    message: "Invalid tenant hostname"
                });
            }
        });

        it("returns 404 for unknown routes and safe 500 on database failure", async () => {
            const notFoundRes = await requestJson(baseUrl, "/api/nonexistent");
            assert.equal(notFoundRes.status, 404);
            assert.deepEqual(notFoundRes.body, {
                success: false,
                code: "ROUTE_NOT_FOUND",
                message: "Route not found"
            });

            Tenant.findOne = () => ({
                select: () => ({
                    lean: async () => {
                        throw new Error("Simulated database failure secret=secretuser password=secretpass");
                    }
                })
            });

            const originalConsoleError = console.error;
            const loggedLines = [];
            console.error = (...args) => {
                loggedLines.push(args.map((arg) => JSON.stringify(arg)).join(" "));
            };

            try {
                const dbErrRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                    headers: { "X-Tenant-Host": "acme.localhost" }
                });
                assert.equal(dbErrRes.status, 500);
                assert.deepEqual(dbErrRes.body, {
                    success: false,
                    code: "INTERNAL_ERROR",
                    message: "Internal server error"
                });
                const combinedLogs = loggedLines.join("\n");
                assert.equal(combinedLogs.includes("secretuser"), false);
                assert.equal(combinedLogs.includes("secretpass"), false);
                assert.equal(combinedLogs.includes("[REDACTED]"), true);
            } finally {
                console.error = originalConsoleError;
            }
        });

        it("returns safe 400 for malformed JSON payload", async () => {
            const res = await requestJson(baseUrl, "/api/health", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{bad-json"
            });
            assert.equal(res.status, 400);
            assert.deepEqual(res.body, {
                success: false,
                code: "REQUEST_ERROR",
                message: "Invalid JSON payload"
            });
        });
    });

    describe("D. CORS Configuration", () => {
        it("allows local origins, future valid local subdomains, and preflight", async () => {
            const allowedLocalOrigins = [
                "http://localhost:5173",
                "http://acme.localhost:5173",
                "http://globex.localhost:5173",
                "http://future-tenant-01.localhost:5173"
            ];

            for (const origin of allowedLocalOrigins) {
                const res = await requestJson(baseUrl, "/api/health", {
                    headers: { Origin: origin }
                });
                assert.equal(res.status, 200);
                assert.equal(res.headers["access-control-allow-origin"], origin);
                assert.equal(res.headers["access-control-allow-credentials"], "true");
            }

            const preflightRes = await requestJson(baseUrl, "/api/tenant/resolve", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://acme.localhost:5173",
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "X-Tenant-Host"
                }
            });
            assert.equal(preflightRes.status, 204);
            assert.equal(
                preflightRes.headers["access-control-allow-origin"],
                "http://acme.localhost:5173"
            );
            assert.match(
                preflightRes.headers["access-control-allow-headers"],
                /X-Tenant-Host/i
            );
        });

        it("blocks disallowed and nested local origins with 403 and no CORS headers", async () => {
            const disallowedOrigins = [
                "https://evil.example.com",
                "http://a.b.localhost:5173",
                "http://acme.localhost:3000"
            ];

            for (const origin of disallowedOrigins) {
                const res = await requestJson(baseUrl, "/api/health", {
                    headers: { Origin: origin }
                });
                assert.equal(res.status, 403);
                assert.equal(res.headers["access-control-allow-origin"], undefined);
                assert.deepEqual(res.body, {
                    success: false,
                    code: "CORS_ORIGIN_DENIED",
                    message: "Origin not allowed by CORS"
                });
            }
        });
    });

    describe("E. Production Hardening Verification", () => {
        it("rejects header host source in production and ignores X-Tenant-Host by default", async () => {
            const serverDir = path.resolve(__dirname, "../..");

            await assert.rejects(
                () =>
                    execFileAsync(
                        process.execPath,
                        ["-e", "require('./src/config/env')"],
                        {
                            cwd: serverDir,
                            env: {
                                ...process.env,
                                NODE_ENV: "production",
                                TENANT_HOST_SOURCE: "header",
                                JWT_ACCESS_SECRET: "ephemeral-prod-test-secret"
                            }
                        }
                    )
            );

            const { stdout } = await execFileAsync(
                process.execPath,
                [
                    "-e",
                    [
                        "const http = require('node:http');",
                        "const assert = require('node:assert/strict');",
                        "const env = require('./src/config/env');",
                        "assert.equal(env.TENANT_HOST_SOURCE, 'request');",
                        "assert.equal(env.TENANT_BASE_DOMAINS.includes('localhost'), false);",
                        "const { app } = require('./src/server');",
                        "const srv = app.listen(0, '127.0.0.1', () => {",
                        "  const port = srv.address().port;",
                        "  const req = http.request({ host: '127.0.0.1', port, path: '/api/tenant/resolve', headers: { 'X-Tenant-Host': 'acme.tenantos.com', 'Origin': 'http://acme.localhost:5173' } }, (res) => {",
                        "    let data = ''; res.on('data', c => data += c); res.on('end', () => {",
                        "      console.log(JSON.stringify({ status: res.statusCode, body: JSON.parse(data), acao: res.headers['access-control-allow-origin'] }));",
                        "      srv.close();",
                        "    });",
                        "  });",
                        "  req.end();",
                        "});"
                    ].join(" ")
                ],
                {
                    cwd: serverDir,
                    env: {
                        PATH: process.env.PATH,
                        NODE_ENV: "production",
                        TENANT_HOST_SOURCE: "request",
                        TENANT_BASE_DOMAINS: "tenantos.com,localhost,acme.localhost",
                        CLIENT_ORIGIN: "https://acme.tenantos.com",
                        JWT_ACCESS_SECRET: "ephemeral-prod-test-secret"
                    }
                }
            );

            const result = JSON.parse(stdout.trim());
            assert.equal(result.status, 403);
            assert.equal(result.acao, undefined);

            const { stdout: spoofStdout } = await execFileAsync(
                process.execPath,
                [
                    "-e",
                    [
                        "const http = require('node:http');",
                        "const { app } = require('./src/server');",
                        "const srv = app.listen(0, '127.0.0.1', () => {",
                        "  const port = srv.address().port;",
                        "  const req = http.request({ host: '127.0.0.1', port, path: '/api/tenant/resolve', headers: { 'X-Tenant-Host': 'acme.tenantos.com' } }, (res) => {",
                        "    let data = ''; res.on('data', c => data += c); res.on('end', () => {",
                        "      console.log(JSON.stringify({ status: res.statusCode, body: JSON.parse(data) }));",
                        "      srv.close();",
                        "    });",
                        "  });",
                        "  req.end();",
                        "});"
                    ].join(" ")
                ],
                {
                    cwd: serverDir,
                    env: {
                        PATH: process.env.PATH,
                        NODE_ENV: "production",
                        CLIENT_ORIGIN: "https://acme.tenantos.com",
                        TENANT_HOST_SOURCE: "request",
                        JWT_ACCESS_SECRET: "ephemeral-prod-test-secret"
                    }
                }
            );

            const spoofResult = JSON.parse(spoofStdout.trim());
            assert.equal(spoofResult.status, 400);
            assert.equal(spoofResult.body.message, "Invalid tenant hostname");
        });
    });
});
