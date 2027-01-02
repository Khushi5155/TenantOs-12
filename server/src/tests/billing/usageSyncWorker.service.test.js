const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
    createUsageSyncWorker,
    reconcileVerifiedAcceptedUsage
} = require("../../services/usageSyncWorker.service");
const {
    createGracefulShutdownHandler
} = require("../../utils/gracefulShutdown");
const TenantUsageSchema = require("../../models/TenantUsage");

function createMockMasterConnection(name = "tenantos_master", readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: name, configurable: true });
    return conn;
}

function buildSampleClaim(usageId, overrides = {}) {
    const idStr = String(usageId);
    const idempotencyKey = `usage_${idStr}_v1`;
    const periodEnd = new Date("2026-12-29T00:00:00.000Z");
    const syncTimestamp = new Date(periodEnd.getTime() - 1000);

    return {
        claimed: true,
        claimToken: overrides.claimToken || "claim-token-uuid-1",
        leaseExpiresAt: overrides.leaseExpiresAt || new Date(Date.now() + 300000),
        attemptCount: overrides.attemptCount || 1,
        idempotencyKey,
        meterEventName: overrides.meterEventName || "tenantos_api_requests",
        payload: overrides.payload || {
            customerId: "cus_acme_12345",
            quantity: 42,
            timestamp: syncTimestamp,
            identifier: idempotencyKey
        }
    };
}

describe("Week 4 — Usage Sync Worker Service", () => {
    it("1. successfully recovers leases, claims usage, submits frozen payload, and marks synced", async () => {
        const usageId = new mongoose.Types.ObjectId();
        const masterConnection = createMockMasterConnection();
        const claim = buildSampleClaim(usageId);
        const callOrder = [];

        const worker = createUsageSyncWorker({
            masterConnection,
            workerId: "worker-test-1",
            batchSize: 25,
            env: {
                STRIPE_METER_EVENT_NAME: "tenantos_api_requests",
                BILLING_USAGE_SYNC_ENABLED: false
            },
            usageSyncStore: {
                LEASE_DURATION_MS: 300000,
                recoverExpiredClaims: async () => {
                    callOrder.push("recoverUsage");
                    return { inspected: 1, recovered: 1, reconciliationRequired: 1 };
                },
                getEligibleUsageRecords: async (_conn, opts) => {
                    callOrder.push(`eligible:${opts.limit}`);
                    return [{ _id: usageId, tenantId: "tenant_acme", quantity: 42 }];
                },
                claimUsageRecord: async (_conn, params) => {
                    callOrder.push(`claim:${params.meterEventName}`);
                    return claim;
                },
                markUsageSynced: async (_conn, params) => {
                    callOrder.push(`synced:${params.claimToken}:${params.stripeEventId}`);
                    return {
                        updated: true,
                        syncStatus: "synced",
                        attemptCount: 1,
                        idempotencyKey: params.stripeEventId,
                        nextRetryAt: null,
                        reconciliationRequired: false
                    };
                },
                markUsageFailed: async () => {
                    throw new Error("Should not fail on success");
                }
            },
            webhookStore: {
                recoverExpiredWebhookClaims: async () => {
                    callOrder.push("recoverWebhook");
                    return { inspected: 2, recovered: 1 };
                }
            },
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: async (submittedPayload) => {
                    assert.deepEqual(submittedPayload, claim.payload);
                    callOrder.push(`stripe:${submittedPayload.identifier}`);
                    return {
                        submitted: true,
                        identifier: claim.payload.identifier,
                        eventName: "tenantos_api_requests"
                    };
                }
            }
        });

        const result = await worker.runNow();

        assert.equal(result.skipped, false);
        assert.equal(result.recoveredUsageClaims, 1);
        assert.equal(result.recoveredWebhookClaims, 1);
        assert.equal(result.eligibleCount, 1);
        assert.equal(result.claimedCount, 1);
        assert.equal(result.syncedCount, 1);
        assert.deepEqual(callOrder, [
            "recoverUsage",
            "recoverWebhook",
            "eligible:25",
            "claim:tenantos_api_requests",
            `stripe:${claim.idempotencyKey}`,
            `synced:${claim.claimToken}:${claim.idempotencyKey}`
        ]);
    });

    it("2, 3 & 4. persists rate-limit retries, permanent failures, and uncertain outcomes cleanly without auto-retrying uncertain events", async () => {
        const masterConnection = createMockMasterConnection();
        const idRate = new mongoose.Types.ObjectId();
        const idPerm = new mongoose.Types.ObjectId();
        const idUncertain = new mongoose.Types.ObjectId();

        const claimByRecord = new Map([
            [String(idRate), buildSampleClaim(idRate, { claimToken: "tok-rate" })],
            [String(idPerm), buildSampleClaim(idPerm, { claimToken: "tok-perm" })],
            [String(idUncertain), buildSampleClaim(idUncertain, { claimToken: "tok-uncertain" })]
        ]);

        const markFailedCalls = [];
        const stripeCalls = [];

        const worker = createUsageSyncWorker({
            masterConnection,
            env: { STRIPE_METER_EVENT_NAME: "tenantos_api_requests" },
            webhookStore: { recoverExpiredWebhookClaims: async () => ({ inspected: 0, recovered: 0 }) },
            usageSyncStore: {
                LEASE_DURATION_MS: 300000,
                recoverExpiredClaims: async () => ({ inspected: 0, recovered: 0, reconciliationRequired: 0 }),
                getEligibleUsageRecords: async () => [
                    { _id: idRate },
                    { _id: idPerm },
                    { _id: idUncertain }
                ],
                claimUsageRecord: async (_conn, { usageRecordId }) => claimByRecord.get(String(usageRecordId)),
                markUsageSynced: async () => {
                    throw new Error("markUsageSynced should not be called on failures");
                },
                markUsageFailed: async (_conn, params) => {
                    markFailedCalls.push(params);
                    return { updated: true, syncStatus: "failed" };
                }
            },
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: async ({ identifier }) => {
                    stripeCalls.push(identifier);
                    if (identifier.includes(String(idRate))) {
                        throw Object.assign(new Error("429"), {
                            failureType: "retryable",
                            syncErrorCode: "RATE_LIMIT"
                        });
                    }
                    if (identifier.includes(String(idPerm))) {
                        throw Object.assign(new Error("400"), {
                            failureType: "permanent",
                            syncErrorCode: "PROVIDER_ERROR"
                        });
                    }
                    throw Object.assign(new Error("Timeout"), {
                        failureType: "uncertain",
                        syncErrorCode: "UNKNOWN_OUTCOME"
                    });
                }
            }
        });

        const result = await worker.runNow();

        assert.equal(result.retriedScheduledCount, 1);
        assert.equal(result.permanentFailedCount, 1);
        assert.equal(result.uncertainCount, 1);
        assert.equal(stripeCalls.length, 3, "uncertain outcome must never trigger an automatic retry");
        assert.deepEqual(markFailedCalls, [
            { usageRecordId: idRate, claimToken: "tok-rate", failureType: "retryable", errorCode: "RATE_LIMIT" },
            { usageRecordId: idPerm, claimToken: "tok-perm", failureType: "permanent", errorCode: "PROVIDER_ERROR" },
            { usageRecordId: idUncertain, claimToken: "tok-uncertain", failureType: "uncertain", errorCode: "UNKNOWN_OUTCOME" }
        ]);
    });

    it("5 & 6. prevents duplicate concurrent invocations on same worker and respects competing concurrent claims", async () => {
        const masterConnection = createMockMasterConnection();
        const usageId = new mongoose.Types.ObjectId();
        let releaseStripe;
        const stripeGate = new Promise((resolve) => {
            releaseStripe = resolve;
        });

        const worker = createUsageSyncWorker({
            masterConnection,
            env: { STRIPE_METER_EVENT_NAME: "tenantos_api_requests" },
            webhookStore: { recoverExpiredWebhookClaims: async () => ({ inspected: 0, recovered: 0 }) },
            usageSyncStore: {
                LEASE_DURATION_MS: 300000,
                recoverExpiredClaims: async () => ({ inspected: 0, recovered: 0, reconciliationRequired: 0 }),
                getEligibleUsageRecords: async () => [{ _id: usageId }],
                claimUsageRecord: async () => buildSampleClaim(usageId),
                markUsageSynced: async () => ({ updated: true, syncStatus: "synced" }),
                markUsageFailed: async () => ({ updated: true })
            },
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: async (payload) => {
                    await stripeGate;
                    return { submitted: true, identifier: payload.identifier };
                }
            }
        });

        const firstRunPromise = worker.runNow();
        await new Promise((r) => setTimeout(r, 15));

        const duplicateRun = await worker.runNow();
        assert.deepEqual(duplicateRun, { skipped: true, reason: "WORKER_ALREADY_RUNNING" });

        releaseStripe();
        const firstRun = await firstRunPromise;
        assert.equal(firstRun.syncedCount, 1);

        // Two competing workers where only one wins claimUsageRecord
        let sharedClaimed = false;
        let stripeSubmissions = 0;
        const sharedStore = {
            LEASE_DURATION_MS: 300000,
            recoverExpiredClaims: async () => ({ inspected: 0, recovered: 0, reconciliationRequired: 0 }),
            getEligibleUsageRecords: async () => [{ _id: usageId }],
            claimUsageRecord: async () => {
                if (sharedClaimed) {
                    return { claimed: false, reason: "NOT_ELIGIBLE" };
                }
                sharedClaimed = true;
                return buildSampleClaim(usageId);
            },
            markUsageSynced: async () => ({ updated: true, syncStatus: "synced" }),
            markUsageFailed: async () => ({ updated: true })
        };
        const competingDeps = {
            masterConnection,
            env: { STRIPE_METER_EVENT_NAME: "tenantos_api_requests" },
            webhookStore: { recoverExpiredWebhookClaims: async () => ({ inspected: 0, recovered: 0 }) },
            usageSyncStore: sharedStore,
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: async (payload) => {
                    stripeSubmissions += 1;
                    return { submitted: true, identifier: payload.identifier };
                }
            }
        };

        const workerA = createUsageSyncWorker({ ...competingDeps, workerId: "worker-a" });
        const workerB = createUsageSyncWorker({ ...competingDeps, workerId: "worker-b" });

        const [resA, resB] = await Promise.all([workerA.runNow(), workerB.runNow()]);
        assert.equal(resA.syncedCount + resB.syncedCount, 1);
        assert.equal(resA.claimSkippedCount + resB.claimSkippedCount, 1);
        assert.equal(stripeSubmissions, 1);
    });

    it("7 & 8. handles stale claim-token on finalization and DB finalization failure after Stripe acceptance safely", async () => {
        const masterConnection = createMockMasterConnection();
        const idStale = new mongoose.Types.ObjectId();
        const idDbErr = new mongoose.Types.ObjectId();
        const failFallbacks = [];
        const logs = { warn: [], error: [] };
        let stripeAttempts = 0;

        const worker = createUsageSyncWorker({
            masterConnection,
            env: { STRIPE_METER_EVENT_NAME: "tenantos_api_requests" },
            logger: {
                warn: (...args) => logs.warn.push(args),
                error: (...args) => logs.error.push(args)
            },
            webhookStore: { recoverExpiredWebhookClaims: async () => ({ inspected: 0, recovered: 0 }) },
            usageSyncStore: {
                LEASE_DURATION_MS: 300000,
                recoverExpiredClaims: async () => ({ inspected: 0, recovered: 0, reconciliationRequired: 0 }),
                getEligibleUsageRecords: async () => [{ _id: idStale }, { _id: idDbErr }],
                claimUsageRecord: async (_conn, { usageRecordId }) => buildSampleClaim(usageRecordId),
                markUsageSynced: async (_conn, { usageRecordId }) => {
                    if (String(usageRecordId) === String(idStale)) {
                        return { updated: false, reason: "STALE_OR_INVALID_CLAIM" };
                    }
                    throw new Error("mongodb+srv://user:secretpass@cluster.mongodb.net write interrupted");
                },
                markUsageFailed: async (_conn, params) => {
                    failFallbacks.push(params);
                    return { updated: true, syncStatus: "failed" };
                }
            },
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: async (payload) => {
                    stripeAttempts += 1;
                    return { submitted: true, identifier: payload.identifier };
                }
            }
        });

        const result = await worker.runNow();

        assert.equal(stripeAttempts, 2, "must not auto-resubmit Stripe after DB finalization failure");
        assert.equal(result.syncedCount, 0);
        assert.equal(result.staleClaimCount, 1);
        assert.equal(result.finalizationFailureCount, 2);
        assert.equal(result.finalizationFailures.length, 2);
        assert.equal(result.finalizationFailures[1].stripeAccepted, true);
        assert.equal(result.finalizationFailures[1].reconciliationRequired, true);
        assert.equal(failFallbacks.length, 1);
        assert.equal(failFallbacks[0].failureType, "uncertain");
        assert.equal(failFallbacks[0].errorCode, "DATABASE_ERROR");

        const serializedLogs = JSON.stringify(logs);
        assert.ok(!serializedLogs.includes("secretpass"), "DB credentials must be redacted from logs");
    });

    it("9. requires verified matching evidence across all 5 frozen fields before calling reconciliation helper", async () => {
        const masterConnection = createMockMasterConnection();
        const TenantUsage =
            masterConnection.models.TenantUsage ||
            masterConnection.model("TenantUsage", TenantUsageSchema);

        const usageId = new mongoose.Types.ObjectId();
        const idempotencyKey = `usage_${usageId}_v1`;
        const syncTimestamp = new Date("2026-12-28T23:59:59.000Z");

        TenantUsage.findById = () => ({
            lean: async () => ({
                _id: usageId,
                idempotencyKey,
                syncCustomerId: "cus_acme_12345",
                syncMeterEventName: "tenantos_api_requests",
                quantity: 99,
                syncTimestamp
            })
        });

        await assert.rejects(
            () => reconcileVerifiedAcceptedUsage({ verifiedWithStripe: false }, { masterConnection }),
            (err) => err.code === "UNVERIFIED_STRIPE_EVIDENCE"
        );

        await assert.rejects(
            () =>
                reconcileVerifiedAcceptedUsage(
                    {
                        verifiedWithStripe: true,
                        usageRecordId: usageId,
                        identifier: idempotencyKey,
                        customerId: "cus_acme_12345",
                        meterEventName: "tenantos_api_requests",
                        quantity: 100, // mismatch
                        timestamp: syncTimestamp
                    },
                    { masterConnection }
                ),
            (err) => err.code === "EVIDENCE_PAYLOAD_MISMATCH"
        );

        const mismatchCases = [
            {
                name: "identifier",
                evidence: { identifier: `${idempotencyKey}_wrong` }
            },
            {
                name: "customerId",
                evidence: { customerId: "cus_other_customer" }
            },
            {
                name: "meterEventName",
                evidence: { meterEventName: "another_meter" }
            },
            {
                name: "timestamp",
                evidence: { timestamp: new Date(syncTimestamp.getTime() + 1000) }
            }
        ];

        for (const mismatchCase of mismatchCases) {
            await assert.rejects(
                () =>
                    reconcileVerifiedAcceptedUsage(
                        {
                            verifiedWithStripe: true,
                            usageRecordId: usageId,
                            identifier: idempotencyKey,
                            customerId: "cus_acme_12345",
                            meterEventName: "tenantos_api_requests",
                            quantity: 99,
                            timestamp: syncTimestamp,
                            ...mismatchCase.evidence
                        },
                        { masterConnection }
                    ),
                (err) => err.code === "EVIDENCE_PAYLOAD_MISMATCH",
                `${mismatchCase.name} mismatch must be rejected`
            );
        }

        let reconciledWith = null;
        const reconciled = await reconcileVerifiedAcceptedUsage(
            {
                verifiedWithStripe: true,
                usageRecordId: usageId,
                identifier: idempotencyKey,
                customerId: "cus_acme_12345",
                meterEventName: "tenantos_api_requests",
                quantity: 99,
                timestamp: Math.floor(syncTimestamp.getTime() / 1000)
            },
            {
                masterConnection,
                usageReconciliation: {
                    reconcileAcceptedUsage: async (_conn, params) => {
                        reconciledWith = params;
                        return { updated: true, syncStatus: "synced", idempotencyKey, attemptCount: 2 };
                    }
                }
            }
        );

        assert.equal(reconciled.updated, true);
        assert.deepEqual(reconciledWith, { usageRecordId: usageId, acceptedIdentifier: idempotencyKey });
    });

    it("10. drains active worker batches and orders graceful shutdown correctly (disabled by default)", async () => {
        const defaultWorker = createUsageSyncWorker({
            env: {
                BILLING_USAGE_SYNC_ENABLED: false,
                BILLING_USAGE_SYNC_INTERVAL_MS: 60000,
                BILLING_USAGE_SYNC_BATCH_SIZE: 50
            }
        });
        assert.deepEqual(defaultWorker.start(), { started: false, reason: "DISABLED" });

        const masterConnection = createMockMasterConnection();
        const usageId = new mongoose.Types.ObjectId();
        let resolveStripe;
        const worker = createUsageSyncWorker({
            masterConnection,
            env: {
                BILLING_USAGE_SYNC_ENABLED: true,
                BILLING_USAGE_SYNC_INTERVAL_MS: 60000,
                BILLING_USAGE_SYNC_BATCH_SIZE: 50,
                STRIPE_METER_EVENT_NAME: "tenantos_api_requests"
            },
            webhookStore: { recoverExpiredWebhookClaims: async () => ({ inspected: 0, recovered: 0 }) },
            usageSyncStore: {
                LEASE_DURATION_MS: 300000,
                recoverExpiredClaims: async () => ({ inspected: 0, recovered: 0, reconciliationRequired: 0 }),
                getEligibleUsageRecords: async () => [{ _id: usageId }],
                claimUsageRecord: async () => buildSampleClaim(usageId),
                markUsageSynced: async () => ({ updated: true, syncStatus: "synced" })
            },
            stripeService: {
                getStripeMeterEventName: () => "tenantos_api_requests",
                submitUsageMeterEvent: (payload) =>
                    new Promise((resolve) => {
                        resolveStripe = () => resolve({ submitted: true, identifier: payload.identifier });
                    })
            }
        });

        const sequence = [];
        const exitCodes = [];
        const shutdown = createGracefulShutdownHandler(
            {
                close: (cb) => {
                    sequence.push("http_close");
                    cb();
                }
            },
            {
                usageSyncWorker: {
                    stop: async () => {
                        const res = await worker.stop({ drainTimeoutMs: 2000 });
                        sequence.push("worker_drained");
                        return res;
                    }
                },
                drainPendingUsageWrites: async () => {
                    sequence.push("usage_writes_drained");
                    return { drained: true, timedOut: false, remaining: 0 };
                },
                closeAllTenantConnections: async () => {
                    sequence.push("tenant_dbs_closed");
                },
                disconnectMaster: async () => {
                    sequence.push("master_db_closed");
                },
                exit: (code) => exitCodes.push(code),
                logger: { log: () => {}, warn: () => {}, error: () => {} }
            }
        );

        const activeRun = worker.runNow();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(worker.isRunning(), true);

        const shutdownPromise = shutdown("SIGTERM");
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(exitCodes.length, 0, "shutdown must wait for active worker batch before disconnecting DBs");

        resolveStripe();
        await activeRun;
        await shutdownPromise;

        assert.deepEqual(exitCodes, [0]);
        assert.deepEqual(sequence, [
            "http_close",
            "worker_drained",
            "usage_writes_drained",
            "tenant_dbs_closed",
            "master_db_closed"
        ]);
    });
});
