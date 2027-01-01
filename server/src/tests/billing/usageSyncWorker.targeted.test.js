const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { createUsageSyncWorker } = require("../../services/usageSyncWorker.service");

const usageRecordId = "6b3605f13a3a2e44a8bdda31";

function setup() {
    const connection = mongoose.createConnection();
    Object.defineProperty(connection, "readyState", { value: 1, writable: true, configurable: true });
    Object.defineProperty(connection, "name", { value: "tenantos_master", configurable: true });

    const calls = { recovery: [], eligible: [], webhook: 0, stripe: 0 };

    const worker = createUsageSyncWorker({
        masterConnection: connection,
        env: { STRIPE_METER_EVENT_NAME: "api_requests", BILLING_USAGE_SYNC_ENABLED: false },
        usageSyncStore: {
            LEASE_DURATION_MS: 300000,
            recoverExpiredClaims: async (_conn, opts) => {
                calls.recovery.push(opts);
                return { inspected: 0, recovered: 0 };
            },
            getEligibleUsageRecords: async (_conn, opts) => {
                calls.eligible.push(opts);
                return [{ _id: new mongoose.Types.ObjectId(usageRecordId), tenantId: "tenant_globex" }];
            },
            claimUsageRecord: async () => ({ claimed: false })
        },
        webhookStore: {
            recoverExpiredWebhookClaims: async () => {
                calls.webhook++;
                return { inspected: 0, recovered: 0 };
            }
        },
        stripeService: {
            getStripeMeterEventName: () => "api_requests",
            submitUsageMeterEvent: async () => {
                calls.stripe++;
                throw new Error("Stripe must not be called in this test");
            }
        },
        logger: { warn() {}, error() {} }
    });

    return { worker, calls, connection };
}

test("targeted run scopes recovery and eligible lookup to one usage ID and skips webhook recovery", async () => {
    const { worker, calls, connection } = setup();
    try {
        const result = await worker.runNow({ usageRecordId });
        assert.equal(result.eligibleCount, 1);
        assert.equal(result.claimSkippedCount, 1);
        assert.equal(calls.recovery.length, 1);
        assert.equal(calls.recovery[0].usageRecordId, usageRecordId);
        assert.equal(calls.eligible.length, 1);
        assert.equal(calls.eligible[0].usageRecordId, usageRecordId);
        assert.equal(calls.webhook, 0);
        assert.equal(calls.stripe, 0);
    } finally {
        await connection.close();
    }
});

test("targeted run rejects invalid usage IDs before any recovery or lookup", async () => {
    const { worker, calls, connection } = setup();
    try {
        await assert.rejects(
            worker.runNow({ usageRecordId: "not-an-object-id" }),
            { code: "INVALID_USAGE_ID" }
        );
        assert.equal(calls.recovery.length, 0);
        assert.equal(calls.eligible.length, 0);
        assert.equal(calls.webhook, 0);
        assert.equal(calls.stripe, 0);
    } finally {
        await connection.close();
    }
});
