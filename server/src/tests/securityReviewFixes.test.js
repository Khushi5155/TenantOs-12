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

const { runWithTenantTransaction, MAX_COMMIT_RETRIES } = require("../utils/tenantTransaction");
const { parsePagination } = require("../validators/role.validator");
const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const tenantConnectionManager = require("../config/tenantConnectionManager");
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");
const { generateAccessToken } = require("../utils/token");
const { app } = require("../server");

function createExplicitSessionStub(overrides = {}) {
    let active = false;
    const events = [];
    const session = {
        id: "explicit-sess-1",
        events,
        inTransaction() {
            return active;
        },
        async startTransaction() {
            events.push("startTransaction");
            if (overrides.startTransaction) {
                await overrides.startTransaction();
            }
            active = true;
        },
        async commitTransaction() {
            events.push("commitTransaction");
            if (overrides.commitTransaction) {
                await overrides.commitTransaction();
            }
            active = false;
        },
        async abortTransaction() {
            events.push("abortTransaction");
            try {
                if (overrides.abortTransaction) {
                    await overrides.abortTransaction();
                }
            } finally {
                active = false;
            }
        },
        async endSession() {
            events.push("endSession");
            if (overrides.endSession) {
                await overrides.endSession();
            }
        }
    };
    return session;
}

describe("Security Review Fixes: tenantTransaction.js", () => {
    it("executes explicit lifecycle once with session on success and cleans up session", async () => {
        let callCount = 0;
        const fakeSession = createExplicitSessionStub();
        const connection = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => fakeSession
        };

        const result = await runWithTenantTransaction(connection, async (session) => {
            callCount += 1;
            assert.strictEqual(session, fakeSession);
            fakeSession.events.push("callback");
            return "committed";
        });

        assert.equal(result, "committed");
        assert.equal(callCount, 1);
        assert.deepEqual(fakeSession.events, [
            "startTransaction",
            "callback",
            "commitTransaction",
            "endSession"
        ]);
    });

    it("rejects master DB or unready tenant connections without weakening isolation", async () => {
        let callCount = 0;
        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    { name: "tenantos_master", readyState: 1, startSession: async () => createExplicitSessionStub() },
                    async () => {
                        callCount += 1;
                    }
                ),
            (err) => err.statusCode === 403 && err.code === "TENANT_DATABASE_MISMATCH"
        );
        await assert.rejects(
            () =>
                runWithTenantTransaction(mongoose.connection, async () => {
                    callCount += 1;
                }),
            (err) => err.statusCode === 403 && err.code === "TENANT_DATABASE_MISMATCH"
        );
        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    { name: "tenantos_acme", readyState: 0, startSession: async () => createExplicitSessionStub() },
                    async () => {
                        callCount += 1;
                    }
                ),
            (err) => err.statusCode === 503 && err.code === "TENANT_DATABASE_UNAVAILABLE"
        );
        assert.equal(callCount, 0);
    });

    it("falls back safely once only for unsupported standalone topology before callback execution", async () => {
        let count = 0;
        const resNull = await runWithTenantTransaction(null, async (session) => {
            count += 1;
            assert.equal(session, null);
            return "no-conn";
        });
        assert.equal(resNull, "no-conn");
        assert.equal(count, 1);

        const mockConn = mongoose.createConnection();
        Object.defineProperty(mockConn, "readyState", { value: 1, configurable: true });
        count = 0;
        await runWithTenantTransaction(mockConn, async (session) => {
            count += 1;
            assert.equal(session, null);
        });
        assert.equal(count, 1);

        const standaloneConn = {
            name: "tenantos_acme",
            readyState: 1,
            client: {
                topology: {
                    description: {
                        type: "Single",
                        servers: new Map([["127.0.0.1:27017", { type: "Standalone" }]])
                    }
                }
            },
            startSession: async () => {
                assert.fail("startSession should not run on explicitly confirmed Standalone server");
            }
        };
        count = 0;
        await runWithTenantTransaction(standaloneConn, async (session) => {
            count += 1;
            assert.equal(session, null);
        });
        assert.equal(count, 1);

        // Direct connection to a replica-set member (topology "Single", server "RSPrimary")
        // and ambiguous "Single" topology without server metadata must attempt transactions.
        for (const description of [
            { type: "Single", servers: new Map([["rs1:27017", { type: "RSPrimary" }]]) },
            { type: "Single" },
            { type: "Single", servers: new Map([["rs1:27017", { type: "Unknown" }]]) }
        ]) {
            const txSession = createExplicitSessionStub();
            const conn = {
                name: "tenantos_acme",
                readyState: 1,
                client: { topology: { description } },
                startSession: async () => txSession
            };
            let calls = 0;
            const res = await runWithTenantTransaction(conn, async (session) => {
                calls += 1;
                assert.strictEqual(session, txSession);
                return "tx-used";
            });
            assert.equal(res, "tx-used");
            assert.equal(calls, 1);
            assert.deepEqual(txSession.events, [
                "startTransaction",
                "commitTransaction",
                "endSession"
            ]);
        }

        const fakeSession = createExplicitSessionStub({
            async startTransaction() {
                throw new Error("Transaction numbers are only allowed on a replica set member or mongos");
            }
        });
        const unsupportedAtStartConn = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => fakeSession
        };
        count = 0;
        const fallbackResult = await runWithTenantTransaction(unsupportedAtStartConn, async (session) => {
            count += 1;
            assert.equal(session, null);
            return "standalone-fallback";
        });
        assert.equal(fallbackResult, "standalone-fallback");
        assert.equal(count, 1);
        assert.deepEqual(fakeSession.events, ["startTransaction", "endSession"]);
    });

    it("aborts active transaction on callback failure without fallback, masks neither error, and cleans up session", async () => {
        let callCount = 0;
        const fakeSession = createExplicitSessionStub();
        const connection = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => fakeSession
        };

        await assert.rejects(
            () =>
                runWithTenantTransaction(connection, async () => {
                    callCount += 1;
                    throw Object.assign(new Error("Simulated audit failure"), { statusCode: 503 });
                }),
            { message: "Simulated audit failure" }
        );

        assert.equal(callCount, 1);
        assert.deepEqual(fakeSession.events, [
            "startTransaction",
            "abortTransaction",
            "endSession"
        ]);
    });

    it("does not mask the original callback error when abortTransaction or endSession also fail", async () => {
        let callCount = 0;
        const fakeSession = createExplicitSessionStub({
            async abortTransaction() {
                throw new Error("Abort failed due to disconnect");
            },
            async endSession() {
                throw new Error("EndSession failed due to disconnect");
            }
        });
        const connection = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => fakeSession
        };

        await assert.rejects(
            () =>
                runWithTenantTransaction(connection, async () => {
                    callCount += 1;
                    throw new Error("Primary business error");
                }),
            { message: "Primary business error" }
        );

        assert.equal(callCount, 1);
        assert.deepEqual(fakeSession.events, [
            "startTransaction",
            "abortTransaction",
            "endSession"
        ]);
    });

    it("propagates startSession failure and commit failure without rerunning callback or falling back", async () => {
        let callCount = 0;
        const startSessionFailConn = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => {
                throw new Error("MongoNetworkError: topology unavailable");
            }
        };

        await assert.rejects(
            () =>
                runWithTenantTransaction(startSessionFailConn, async () => {
                    callCount += 1;
                }),
            { message: "MongoNetworkError: topology unavailable" }
        );
        assert.equal(callCount, 0);

        const fakeSession = createExplicitSessionStub({
            async commitTransaction() {
                throw Object.assign(new Error("WriteConflict"), { codeName: "WriteConflict" });
            }
        });
        const commitFailConn = {
            name: "tenantos_acme",
            readyState: 1,
            startSession: async () => fakeSession
        };

        await assert.rejects(
            () =>
                runWithTenantTransaction(commitFailConn, async () => {
                    callCount += 1;
                }),
            { message: "WriteConflict" }
        );
        assert.equal(callCount, 1);
        assert.deepEqual(fakeSession.events, [
            "startTransaction",
            "commitTransaction",
            "abortTransaction",
            "endSession"
        ]);
    });

    it("propagates non-unsupported startTransaction network error without executing callback or fallback and cleans up session", async () => {
        let callCount = 0;
        const networkFailSession = createExplicitSessionStub({
            async startTransaction() {
                const err = new Error("MongoNetworkError: connection closed during startTransaction");
                err.name = "MongoNetworkError";
                throw err;
            }
        });

        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    { name: "tenantos_acme", readyState: 1, startSession: async () => networkFailSession },
                    async () => {
                        callCount += 1;
                    }
                ),
            {
                name: "MongoNetworkError",
                message: "MongoNetworkError: connection closed during startTransaction"
            }
        );

        assert.equal(callCount, 0);
        assert.deepEqual(networkFailSession.events, ["startTransaction", "endSession"]);
    });

    it("retries only commitTransaction on UnknownTransactionCommitResult within bounds and never reruns callback", async () => {
        // Case A: Commit uncertainty succeeds on retry -> callback executed strictly once
        let callCountA = 0;
        let commitAttemptsA = 0;
        const recoverSession = createExplicitSessionStub({
            async commitTransaction() {
                commitAttemptsA += 1;
                if (commitAttemptsA === 1) {
                    const err = new Error("Commit result unknown");
                    err.errorLabels = ["UnknownTransactionCommitResult"];
                    throw err;
                }
            }
        });

        const recovered = await runWithTenantTransaction(
            { name: "tenantos_acme", readyState: 1, startSession: async () => recoverSession },
            async () => {
                callCountA += 1;
                return "ok-after-commit-retry";
            }
        );

        assert.equal(recovered, "ok-after-commit-retry");
        assert.equal(callCountA, 1);
        assert.equal(commitAttemptsA, 2);
        assert.equal(recoverSession.events.includes("abortTransaction"), false);
        assert.equal(recoverSession.events.at(-1), "endSession");

        // Case B: Commit uncertainty persists past MAX_COMMIT_RETRIES -> throws without rerunning fn
        let callCountB = 0;
        let commitAttemptsB = 0;
        const exhaustSession = createExplicitSessionStub({
            async commitTransaction() {
                commitAttemptsB += 1;
                const err = new Error("Persistent commit uncertainty");
                err.hasErrorLabel = (label) => label === "UnknownTransactionCommitResult";
                throw err;
            }
        });

        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    { name: "tenantos_acme", readyState: 1, startSession: async () => exhaustSession },
                    async () => {
                        callCountB += 1;
                    }
                ),
            { message: "Persistent commit uncertainty" }
        );

        assert.equal(callCountB, 1);
        assert.equal(commitAttemptsB, MAX_COMMIT_RETRIES + 1);
        assert.equal(exhaustSession.events.at(-1), "endSession");
    });

    it("never falls back to fn(null) on post-start unsupported error and rejects invalid session objects", async () => {
        let callCount = 0;
        const postStartUnsupportedSession = createExplicitSessionStub({
            async commitTransaction() {
                throw new Error("Transaction numbers are only allowed on a replica set member or mongos");
            }
        });

        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    { name: "tenantos_acme", readyState: 1, startSession: async () => postStartUnsupportedSession },
                    async () => {
                        callCount += 1;
                    }
                ),
            /Transaction numbers are only allowed/
        );
        assert.equal(callCount, 1);
        assert.equal(postStartUnsupportedSession.events.at(-1), "endSession");

        let endCalled = 0;
        await assert.rejects(
            () =>
                runWithTenantTransaction(
                    {
                        name: "tenantos_acme",
                        readyState: 1,
                        startSession: async () => ({
                            async endSession() {
                                endCalled += 1;
                            }
                        })
                    },
                    async () => {
                        callCount += 1;
                    }
                ),
            (err) => err.code === "TRANSACTION_SESSION_INVALID"
        );
        assert.equal(callCount, 1);
        assert.equal(endCalled, 1);
    });
});

describe("Security Review Fixes: parsePagination()", () => {
    it("preserves defaults and accepts valid scalar decimal integers up to bounds", () => {
        assert.deepEqual(parsePagination(), { page: 1, limit: 20, skip: 0 });
        assert.deepEqual(parsePagination({}), { page: 1, limit: 20, skip: 0 });
        assert.deepEqual(parsePagination({ page: "2", limit: "25" }), { page: 2, limit: 25, skip: 25 });
        assert.deepEqual(parsePagination({ page: 10000, limit: 100 }), {
            page: 10000,
            limit: 100,
            skip: 999900
        });
    });

    it("rejects arrays, objects, empty strings, decimals, scientific notation, and out-of-range inputs with 400", () => {
        const invalidCases = [
            null,
            [],
            { page: ["1"] },
            { limit: ["20"] },
            { page: {} },
            { limit: { valueOf: () => 10 } },
            { page: "" },
            { limit: "   " },
            { page: "1.0" },
            { limit: "10.5" },
            { page: 1.5 },
            { limit: 20.25 },
            { page: "1e2" },
            { limit: "1E2" },
            { page: "0x10" },
            { page: "+1" },
            { page: "-1" },
            { page: "0" },
            { limit: "0" },
            { page: true },
            { limit: null },
            { page: NaN },
            { page: Infinity },
            { page: 10001 },
            { limit: 101 },
            { page: "9007199254740992" }
        ];

        for (const badQuery of invalidCases) {
            assert.throws(
                () => parsePagination(badQuery),
                (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR",
                `Expected 400 VALIDATION_ERROR for ${JSON.stringify(badQuery)}`
            );
        }
    });

    describe("HTTP route pagination hardening (/api/roles & /api/users)", () => {
        const originalFindOne = Tenant.findOne;
        const originalGetTenantConnection = tenantConnectionManager.getTenantConnection;
        const adminId = new mongoose.Types.ObjectId();
        const adminRoleId = new mongoose.Types.ObjectId();
        let server;
        let baseUrl;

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
            if (server) await new Promise((resolve) => server.close(resolve));
        });

        beforeEach(() => {
            const conn = mongoose.createConnection();
            Object.defineProperty(conn, "readyState", { value: 1, configurable: true });
            Object.defineProperty(conn, "name", { value: "tenantos_acme", configurable: true });

            const User = conn.models.User || conn.model("User", UserSchema);
            const Role = conn.models.Role || conn.model("Role", RoleSchema);

            User.findById = () => ({
                select: () => ({
                    lean: async () => ({ _id: adminId, role: "admin", roleId: adminRoleId, status: "active" })
                })
            });
            Role.findById = () => ({
                select: () => ({
                    lean: async () => ({
                        _id: adminRoleId,
                        name: "Admin",
                        slug: "admin",
                        permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                        isSystem: true,
                        status: "active"
                    })
                })
            });

            Tenant.findOne = (q) => ({
                select: () => ({
                    lean: async () =>
                        q.subdomain === "acme"
                            ? {
                                  _id: "675a00000000000000000001",
                                  tenantId: "tenant_acme",
                                  subdomain: "acme",
                                  databaseName: "tenantos_acme",
                                  status: "active"
                              }
                            : null
                })
            });
            tenantConnectionManager.getTenantConnection = async () => conn;
        });

        afterEach(() => {
            Tenant.findOne = originalFindOne;
            tenantConnectionManager.getTenantConnection = originalGetTenantConnection;
        });

        it("returns HTTP 400 VALIDATION_ERROR on malformed pagination query strings", async () => {
            const token = generateAccessToken({ id: adminId.toString(), tenantId: "tenant_acme", role: "admin" });

            for (const reqPath of [
                "/api/roles?page=1&page=2",
                "/api/roles?limit=1e2",
                "/api/users?page=1.0",
                "/api/users?page=10001"
            ]) {
                const res = await new Promise((resolve, reject) => {
                    const url = new URL(reqPath, baseUrl);
                    const req = http.request(
                        url,
                        { headers: { "X-Tenant-Host": "acme.localhost", Authorization: `Bearer ${token}` } },
                        (r) => {
                            let raw = "";
                            r.on("data", (c) => (raw += c));
                            r.on("end", () => resolve({ status: r.statusCode, body: JSON.parse(raw) }));
                        }
                    );
                    req.on("error", reject);
                    req.end();
                });

                assert.equal(res.status, 400, `Expected 400 for ${reqPath}`);
                assert.equal(res.body.code, "VALIDATION_ERROR");
            }
        });
    });
});
