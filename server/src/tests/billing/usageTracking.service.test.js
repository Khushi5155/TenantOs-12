const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const TenantUsageSchema = require("../../models/TenantUsage");
const { USAGE_METRICS, USAGE_SYNC_STATUS } = require("../../constants/billing");
const { getUtcDayWindow, recordApiUsage } = require("../../services/usageTracking.service");

function createMasterMockConnection(store) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: 1, configurable: true });
    Object.defineProperty(conn, "name", { value: "tenantos_master", configurable: true });

    const TenantUsage = conn.models.TenantUsage || conn.model("TenantUsage", TenantUsageSchema);

    const matchesFilter = (doc, filter = {}) => {
        for (const [key, value] of Object.entries(filter)) {
            if (value instanceof Date) {
                if (!(doc[key] instanceof Date) || doc[key].getTime() !== value.getTime()) {
                    return false;
                }
            } else if (doc[key] !== value) {
                return false;
            }
        }
        return true;
    };

    TenantUsage.findOneAndUpdate = async (filter, update, options = {}) => {
        if (typeof store.customFindOneAndUpdate === "function") {
            return store.customFindOneAndUpdate(filter, update, options);
        }

        const idx = store.records.findIndex((doc) => matchesFilter(doc, filter));

        if (idx !== -1) {
            const incQty = update.$inc?.quantity || 0;
            const previewDoc = {
                ...store.records[idx],
                quantity: store.records[idx].quantity + incQty,
                updatedAt: new Date()
            };
            const modelInstance = new TenantUsage(previewDoc);
            await modelInstance.validate();

            // Perform read-modify-write atomically after any async yield, matching MongoDB document locks.
            const latest = store.records[idx];
            const committedDoc = {
                ...latest,
                quantity: latest.quantity + incQty,
                updatedAt: new Date()
            };
            store.records[idx] = committedDoc;
            return { ...committedDoc };
        }

        if (!options.upsert) {
            return null;
        }

        const insertFields = update.$setOnInsert || {};
        const candidate = {
            _id: new mongoose.Types.ObjectId(),
            tenantId: insertFields.tenantId ?? filter.tenantId,
            metric: insertFields.metric ?? filter.metric,
            periodStart: insertFields.periodStart ?? filter.periodStart,
            periodEnd: insertFields.periodEnd ?? filter.periodEnd,
            syncStatus: insertFields.syncStatus ?? USAGE_SYNC_STATUS.PENDING,
            syncedAt: insertFields.syncedAt ?? null,
            quantity: update.$inc?.quantity || 0,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const modelInstance = new TenantUsage(candidate);
        await modelInstance.validate();

        // Check unique window index atomically at commit time (post-await) to simulate MongoDB race behavior.
        const commitConflict = store.records.find(
            (doc) =>
                doc.tenantId === candidate.tenantId &&
                doc.metric === candidate.metric &&
                doc.periodStart.getTime() === candidate.periodStart.getTime() &&
                doc.periodEnd.getTime() === candidate.periodEnd.getTime()
        );

        if (commitConflict) {
            const dupErr = new Error(
                "E11000 duplicate key error collection: tenantos_master.tenant_usage index: unique_tenant_usage_window"
            );
            dupErr.code = 11000;
            dupErr.keyPattern = { tenantId: 1, metric: 1, periodStart: 1, periodEnd: 1 };
            throw dupErr;
        }

        store.records.push(candidate);
        return { ...candidate };
    };

    TenantUsage.findOne = (filter) => {
        const exec = async () => {
            const found = store.records.find((doc) => matchesFilter(doc, filter)) || null;
            return found ? { ...found } : null;
        };
        return {
            select: () => ({ lean: exec }),
            lean: exec
        };
    };

    return conn;
}

describe("Week 4 Phase 2: Usage Tracking Service", () => {
    const cleanups = [];
    let store;
    let masterConn;

    beforeEach(() => {
        store = { records: [], customFindOneAndUpdate: null };
        masterConn = createMasterMockConnection(store);
        cleanups.push(masterConn);
    });

    after(async () => {
        await Promise.all(cleanups.map((conn) => conn.close().catch(() => {})));
    });

    it("1 & 2. computes exact half-open UTC day windows including midnight boundary", () => {
        const beforeMidnight = getUtcDayWindow(new Date("2026-12-25T23:59:59.999Z"));
        assert.equal(beforeMidnight.periodStart.toISOString(), "2026-12-25T00:00:00.000Z");
        assert.equal(beforeMidnight.periodEnd.toISOString(), "2026-12-26T00:00:00.000Z");

        const atMidnight = getUtcDayWindow(new Date("2026-12-26T00:00:00.000Z"));
        assert.equal(atMidnight.periodStart.toISOString(), "2026-12-26T00:00:00.000Z");
        assert.equal(atMidnight.periodEnd.toISOString(), "2026-12-27T00:00:00.000Z");
        assert.equal(beforeMidnight.periodEnd.getTime(), atMidnight.periodStart.getTime());
    });

    it("3, 4 & 5. creates new pending daily bucket and atomically increments existing pending bucket", async () => {
        const t1 = new Date("2026-12-26T02:15:00.000Z");
        const t2 = new Date("2026-12-26T22:45:00.000Z");
        const nextDay = new Date("2026-12-27T00:00:00.000Z");

        const first = await recordApiUsage({
            tenantId: "tenant_acme",
            metric: USAGE_METRICS.API_REQUESTS,
            quantity: 1,
            timestamp: t1,
            connection: masterConn
        });
        assert.equal(first.recorded, true);
        assert.equal(first.outcome, "created");
        assert.equal(first.usage.quantity, 1);

        const second = await recordApiUsage({
            tenantId: "tenant_acme",
            metric: USAGE_METRICS.API_REQUESTS,
            quantity: 3,
            timestamp: t2,
            connection: masterConn
        });
        assert.equal(second.recorded, true);
        assert.equal(second.outcome, "incremented");
        assert.equal(second.usage.quantity, 4);

        const dayTwo = await recordApiUsage({
            tenantId: "tenant_acme",
            metric: USAGE_METRICS.API_REQUESTS,
            quantity: 1,
            timestamp: nextDay,
            connection: masterConn
        });
        assert.equal(dayTwo.recorded, true);
        assert.equal(dayTwo.outcome, "created");
        assert.equal(dayTwo.usage.quantity, 1);
        assert.equal(store.records.length, 2);
    });

    it("6. keeps tenant aggregation strictly separate between tenants", async () => {
        const ts = new Date("2026-12-26T10:00:00.000Z");
        await recordApiUsage({ tenantId: "tenant_acme", quantity: 2, timestamp: ts, connection: masterConn });
        await recordApiUsage({ tenantId: "tenant_globex", quantity: 5, timestamp: ts, connection: masterConn });
        await recordApiUsage({ tenantId: "tenant_acme", quantity: 1, timestamp: ts, connection: masterConn });

        const acme = store.records.find((r) => r.tenantId === "tenant_acme");
        const globex = store.records.find((r) => r.tenantId === "tenant_globex");
        assert.equal(acme.quantity, 3);
        assert.equal(globex.quantity, 5);
    });

    it("7, 8 & 9. rejects invalid tenantId, metric, quantity, timestamp, and non-master connection", async () => {
        for (const validTenant of ["tenant_acme", "tenant-123", "A", "Org_99"]) {
            const validRes = await recordApiUsage({ tenantId: validTenant, connection: masterConn });
            assert.equal(validRes.recorded, true);
        }

        for (const badTenant of [
            "",
            "   ",
            "tenant acme",
            "../admin",
            "$ne",
            "tenant.acme",
            "_leading",
            "-leading",
            null,
            123,
            "a".repeat(129)
        ]) {
            await assert.rejects(
                () => recordApiUsage({ tenantId: badTenant, connection: masterConn }),
                { code: "INVALID_TENANT_ID", statusCode: 400 }
            );
        }

        for (const badMetric of ["", "unknown_metric", null, 42, " api_requests "]) {
            await assert.rejects(
                () => recordApiUsage({ tenantId: "tenant_acme", metric: badMetric, connection: masterConn }),
                { code: "INVALID_USAGE_METRIC", statusCode: 400 }
            );
        }

        for (const badQty of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, "1", null]) {
            await assert.rejects(
                () => recordApiUsage({ tenantId: "tenant_acme", quantity: badQty, connection: masterConn }),
                { code: "INVALID_USAGE_QUANTITY", statusCode: 400 }
            );
        }

        assert.throws(
            () => getUtcDayWindow("not-a-date"),
            { code: "INVALID_TIMESTAMP", statusCode: 400 }
        );

        await assert.rejects(
            () =>
                recordApiUsage({
                    tenantId: "tenant_acme",
                    connection: { readyState: 1, name: "tenantos_acme" }
                }),
            { code: "BILLING_DATABASE_UNAVAILABLE", statusCode: 503 }
        );
    });

    it("10, 11, 12 & 17. never modifies processing, synced, or failed batches and reports closed_batch explicitly", async () => {
        const ts = new Date("2026-12-26T12:00:00.000Z");
        const { periodStart, periodEnd } = getUtcDayWindow(ts);

        for (const status of [
            USAGE_SYNC_STATUS.PROCESSING,
            USAGE_SYNC_STATUS.SYNCED,
            USAGE_SYNC_STATUS.FAILED
        ]) {
            store.records = [
                {
                    _id: new mongoose.Types.ObjectId(),
                    tenantId: "tenant_acme",
                    metric: USAGE_METRICS.API_REQUESTS,
                    quantity: 42,
                    periodStart,
                    periodEnd,
                    syncStatus: status,
                    syncedAt: status === USAGE_SYNC_STATUS.SYNCED ? new Date() : null
                }
            ];

            const outcome = await recordApiUsage({
                tenantId: "tenant_acme",
                metric: USAGE_METRICS.API_REQUESTS,
                quantity: 1,
                timestamp: ts,
                connection: masterConn
            });

            assert.equal(outcome.recorded, false);
            assert.equal(outcome.outcome, "closed_batch");
            assert.equal(outcome.code, "USAGE_BATCH_CLOSED");
            assert.equal(outcome.syncStatus, status);
            assert.equal(outcome.requestedQuantity, 1);
            assert.equal(store.records.length, 1);
            assert.equal(store.records[0].quantity, 42);
            assert.equal(store.records[0].syncStatus, status);
        }
    });

    it("13. retries cleanly with upsert=false when concurrent E11000 occurs on first insert", async () => {
        const ts = new Date("2026-12-26T09:00:00.000Z");
        const { periodStart, periodEnd } = getUtcDayWindow(ts);
        let calls = 0;

        store.records = [
            {
                _id: new mongoose.Types.ObjectId(),
                tenantId: "tenant_acme",
                metric: USAGE_METRICS.API_REQUESTS,
                quantity: 1,
                periodStart,
                periodEnd,
                syncStatus: USAGE_SYNC_STATUS.PENDING,
                syncedAt: null
            }
        ];

        store.customFindOneAndUpdate = async (filter, update, options) => {
            calls += 1;
            if (calls === 1) {
                assert.equal(options.upsert, true);
                assert.equal(filter.syncStatus, USAGE_SYNC_STATUS.PENDING);
                const err = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                err.code = 11000;
                err.keyPattern = { tenantId: 1, metric: 1, periodStart: 1, periodEnd: 1 };
                throw err;
            }

            assert.equal(calls, 2);
            assert.equal(options.upsert, false);
            assert.equal(filter.syncStatus, USAGE_SYNC_STATUS.PENDING);
            store.records[0].quantity += update.$inc.quantity;
            return { ...store.records[0] };
        };

        const outcome = await recordApiUsage({
            tenantId: "tenant_acme",
            quantity: 1,
            timestamp: ts,
            connection: masterConn
        });

        assert.equal(calls, 2);
        assert.equal(outcome.recorded, true);
        assert.equal(outcome.outcome, "incremented");
        assert.equal(outcome.usage.quantity, 2);
    });

    it("14. handles E11000 followed by zero eligible pending records without infinite retries", async () => {
        const ts = new Date("2026-12-26T09:00:00.000Z");
        let calls = 0;

        store.customFindOneAndUpdate = async (_filter, _update, options) => {
            calls += 1;
            if (calls === 1) {
                assert.equal(options.upsert, true);
                const err = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                err.code = 11000;
                throw err;
            }
            assert.equal(options.upsert, false);
            return null;
        };

        const outcome = await recordApiUsage({
            tenantId: "tenant_acme",
            quantity: 1,
            timestamp: ts,
            connection: masterConn
        });

        assert.equal(calls, 2);
        assert.equal(outcome.recorded, false);
        assert.equal(outcome.outcome, "closed_batch");
        assert.equal(outcome.code, "USAGE_BATCH_CLOSED");
    });

    it("18. recovers when E11000 is followed by batch reopening to pending (and bounds when transitioning again)", async () => {
        const ts = new Date("2026-12-26T09:00:00.000Z");
        const { periodStart, periodEnd } = getUtcDayWindow(ts);

        const batchDoc = {
            _id: new mongoose.Types.ObjectId(),
            tenantId: "tenant_acme",
            metric: USAGE_METRICS.API_REQUESTS,
            quantity: 5,
            periodStart,
            periodEnd,
            syncStatus: USAGE_SYNC_STATUS.PENDING,
            syncedAt: null
        };
        store.records = [batchDoc];

        // Case A: initial upsert hits E11000, first retry sees processing -> returns null, then batch reopens to pending -> single bounded increment succeeds
        let updateCallsA = 0;
        store.customFindOneAndUpdate = async (filter, update, options) => {
            updateCallsA += 1;
            if (updateCallsA === 1) {
                assert.equal(options.upsert, true);
                const err = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                err.code = 11000;
                throw err;
            }
            if (updateCallsA === 2) {
                assert.equal(options.upsert, false);
                return null;
            }
            assert.equal(updateCallsA, 3);
            assert.equal(options.upsert, false);
            assert.equal(filter.syncStatus, USAGE_SYNC_STATUS.PENDING);
            batchDoc.quantity += update.$inc.quantity;
            return { ...batchDoc };
        };

        const recovered = await recordApiUsage({
            tenantId: "tenant_acme",
            quantity: 2,
            timestamp: ts,
            connection: masterConn
        });
        assert.equal(updateCallsA, 3);
        assert.equal(recovered.recorded, true);
        assert.equal(recovered.outcome, "incremented");
        assert.equal(recovered.usage.quantity, 7);

        // Case B: batch appears pending on inspect, then transitions to synced before bounded second retry -> closed_batch without misclassifying pending
        let updateCallsB = 0;
        let findOneCallsB = 0;
        const originalFindOne = masterConn.models.TenantUsage.findOne;
        masterConn.models.TenantUsage.findOne = () => ({
            select: () => ({
                lean: async () => {
                    findOneCallsB += 1;
                    return {
                        ...batchDoc,
                        syncStatus: findOneCallsB === 1
                            ? USAGE_SYNC_STATUS.PENDING
                            : USAGE_SYNC_STATUS.SYNCED
                    };
                }
            })
        });
        store.customFindOneAndUpdate = async (_filter, _update, options) => {
            updateCallsB += 1;
            if (updateCallsB === 1) {
                assert.equal(options.upsert, true);
                const err = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                err.code = 11000;
                throw err;
            }
            assert.equal(options.upsert, false);
            return null;
        };

        const closedAfterTransition = await recordApiUsage({
            tenantId: "tenant_acme",
            quantity: 1,
            timestamp: ts,
            connection: masterConn
        });
        masterConn.models.TenantUsage.findOne = originalFindOne;
        assert.equal(updateCallsB, 3);
        assert.equal(findOneCallsB, 2);
        assert.equal(closedAfterTransition.recorded, false);
        assert.equal(closedAfterTransition.outcome, "closed_batch");
        assert.equal(closedAfterTransition.syncStatus, USAGE_SYNC_STATUS.SYNCED);
    });

    it("19. propagates retry MongoNetworkError safely with redacted credentials and handles unexpected null upsert result", async () => {
        const ts = new Date("2026-12-26T09:00:00.000Z");

        let retryCalls = 0;
        store.customFindOneAndUpdate = async (_filter, _update, options) => {
            retryCalls += 1;
            if (retryCalls === 1) {
                assert.equal(options.upsert, true);
                const err = new Error("E11000 duplicate key error index: unique_tenant_usage_window");
                err.code = 11000;
                throw err;
            }
            const netErr = new Error(
                "MongoNetworkError: failed on mongodb+srv://billing:RetrySecret@cluster.mongodb.net/tenantos_master"
            );
            netErr.name = "MongoNetworkError";
            throw netErr;
        };

        await assert.rejects(
            () => recordApiUsage({ tenantId: "tenant_acme", timestamp: ts, connection: masterConn }),
            (error) => {
                assert.equal(error.code, "USAGE_PERSISTENCE_FAILED");
                assert.equal(error.statusCode, 503);
                assert.equal(error.safeReason.includes("RetrySecret"), false);
                assert.equal(error.safeReason.includes("[REDACTED]"), true);
                return true;
            }
        );
        assert.equal(retryCalls, 2);

        store.customFindOneAndUpdate = async () => null;
        await assert.rejects(
            () => recordApiUsage({ tenantId: "tenant_acme", timestamp: ts, connection: masterConn }),
            { code: "USAGE_PERSISTENCE_FAILED", statusCode: 503 }
        );
    });

    it("15. propagates non-E11000 and unrelated E11000 database errors safely without leaking raw Mongo URIs", async () => {
        store.customFindOneAndUpdate = async () => {
            throw new Error("connection failed to mongodb+srv://admin:SuperSecret@cluster.mongodb.net/tenantos_master");
        };

        await assert.rejects(
            () => recordApiUsage({ tenantId: "tenant_acme", connection: masterConn }),
            (error) => {
                assert.equal(error.code, "USAGE_PERSISTENCE_FAILED");
                assert.equal(error.statusCode, 503);
                assert.equal(error.message, "Unable to persist tenant usage");
                assert.equal(error.safeReason.includes("SuperSecret"), false);
                assert.equal(error.safeReason.includes("[REDACTED]"), true);
                return true;
            }
        );

        let calls = 0;
        store.customFindOneAndUpdate = async () => {
            calls += 1;
            const unrelated = new Error("E11000 duplicate key error index: unique_stripe_usage_event");
            unrelated.code = 11000;
            unrelated.keyPattern = { stripeEventId: 1 };
            throw unrelated;
        };

        await assert.rejects(
            () => recordApiUsage({ tenantId: "tenant_acme", connection: masterConn }),
            { code: "USAGE_PERSISTENCE_FAILED", statusCode: 503 }
        );
        assert.equal(calls, 1);
    });

    it("16. aggregates concurrent identical-day requests into a single pending batch without duplicates", async () => {
        const ts = new Date("2026-12-26T15:30:00.000Z");

        const results = await Promise.all(
            Array.from({ length: 10 }, () =>
                recordApiUsage({
                    tenantId: "tenant_acme",
                    quantity: 1,
                    timestamp: ts,
                    connection: masterConn
                })
            )
        );

        assert.equal(results.every((r) => r.recorded === true), true);
        assert.equal(store.records.length, 1);
        assert.equal(store.records[0].quantity, 10);
    });
});
