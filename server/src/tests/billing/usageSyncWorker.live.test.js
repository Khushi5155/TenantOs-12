const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase =
    require("../../config/database");

const { getBillingModels } =
    require("../../utils/billingModels");

const usageSyncStore =
    require("../../services/usageSyncStore.service");

const {
    createUsageSyncWorker
} = require("../../services/usageSyncWorker.service");

test("Live usage worker integration with MongoDB and mocked Stripe", {
    skip: process.env.RUN_LIVE_BILLING_TESTS !== "1"
}, async () => {
    if (process.env.NODE_ENV === "production") {
        throw new Error("Live billing tests must never run in production");
    }

    let connection;
    let models;
    let usage;

    const suffix = randomUUID().replace(/-/g, "");
    const tenantId = `sync_worker_test_${suffix}`;
    const submittedEvents = [];

    try {
        connection = await connectMasterDatabase();
        models = getBillingModels(connection);

        const {
            TenantUsage,
            TenantBilling,
            UsageSyncLog
        } = models;

        assert.equal(connection.name, "tenantos_master");
        assert.equal(connection.readyState, 1);

        const periodEnd = new Date();
        periodEnd.setUTCHours(0, 0, 0, 0);

        const periodStart = new Date(
            periodEnd.getTime() - 86400000
        );

        await TenantBilling.create({
            tenantId,
            stripeCustomerId: `cus_test_${suffix}`,
            stripeSubscriptionId: `sub_test_${suffix}`,
            stripePriceId: "price_test_sync",
            subscriptionStatus: "active",
            billingPeriodStart: periodStart,
            billingPeriodEnd: new Date(
                periodEnd.getTime() + 30 * 86400000
            )
        });

        usage = await TenantUsage.create({
            tenantId,
            metric: "api_requests",
            quantity: 37,
            periodStart,
            periodEnd,
            syncStatus: "pending",
            finalizedAt: null
        });

        console.log("PASS 1: Isolated billing and usage fixtures created");

        // Preserve real claim/finalization methods while restricting
        // eligible reads and expired-claim recovery to this fixture.
        // Keep real store methods for claiming and finalization while isolating
        // batch selection and lease recovery strictly to this test fixture.
        const isolatedUsageStore = {
            ...usageSyncStore,

            getEligibleUsageRecords: async (
                dbConnection,
                options = {}
            ) => {
                const now = options.now instanceof Date ? options.now : new Date();
                const limit = options.limit || 10;

                return TenantUsage.find({
                    tenantId,
                    periodEnd: { $lte: now },
                    $or: [
                        {
                            syncStatus: "pending",
                            finalizedAt: null
                        },
                        {
                            syncStatus: "failed",
                            failureType: "retryable",
                            nextRetryAt: {
                                $ne: null,
                                $lte: now
                            },
                            attemptCount: {
                                $lt: usageSyncStore.MAX_ATTEMPTS
                            }
                        }
                    ]
                })
                    .sort({ periodEnd: 1, _id: 1 })
                    .limit(limit)
                    .lean();
            },

            recoverExpiredClaims: async (
                dbConnection,
                options = {}
            ) => usageSyncStore.recoverExpiredClaims(
                dbConnection,
                {
                    ...options,
                    usageRecordId: usage._id
                }
            )
        };

        const worker = createUsageSyncWorker({
            masterConnection: connection,
            env: {},
            workerId: `integration-worker-${suffix}`,
            batchSize: 10,
            intervalMs: 60000,
            recoverWebhooks: false,
            usageSyncStore: isolatedUsageStore,
            env: {
                STRIPE_METER_EVENT_NAME: "test_api_requests",
                BILLING_USAGE_SYNC_ENABLED: false
            },

            stripeService: {
                getStripeMeterEventName: () => "test_api_requests",

                submitUsageMeterEvent: async (payload) => {
                    submittedEvents.push({ ...payload });

                    return {
                        submitted: true,
                        identifier: payload.identifier
                    };
                }
            },

            logger: {
                info() {},
                warn() {},
                error(...args) {
                    console.error("[worker]", ...args);
                }
            }
        });

        const result = await worker.runNow();

        assert.equal(result.skipped, false);
        assert.equal(result.eligibleCount, 1);
        assert.equal(result.claimedCount, 1);
        assert.equal(result.syncedCount, 1);
        assert.equal(result.permanentFailedCount, 0);
        assert.equal(result.uncertainCount, 0);
        assert.equal(result.finalizationFailureCount, 0);
        assert.equal(submittedEvents.length, 1);

        console.log("PASS 2: Worker claimed and processed usage record");

        const submitted = submittedEvents[0];

        assert.equal(
            submitted.customerId,
            `cus_test_${suffix}`
        );
        assert.equal(submitted.quantity, 37);

        assert.equal(
            submitted.identifier,
            `usage_${usage._id.toString()}_v1`
        );
        assert.ok(
            submitted.timestamp instanceof Date,
            "Worker must preserve the Date timestamp from the persistence claim"
        );
        assert.equal(
            submitted.timestamp.getTime(),
            periodEnd.getTime() - 1000
        );
        assert.ok(
            Number.isSafeInteger(
                Math.floor(submitted.timestamp.getTime() / 1000)
            )
        );

        assert.ok(submitted.timestamp.getTime() > 0);

        console.log("PASS 3: Correct Stripe meter payload submitted");

        const persisted = await TenantUsage.findOne({
            _id: usage._id,
            tenantId
        }).lean();

        assert.equal(persisted.syncStatus, "synced");
        assert.equal(persisted.quantity, 37);

        assert.equal(
            persisted.stripeEventId,
            submitted.identifier
        );

        assert.ok(persisted.syncedAt instanceof Date);
        assert.ok(persisted.finalizedAt instanceof Date);

        console.log("PASS 4: MongoDB usage record finalized");

        const successLogs = await UsageSyncLog.countDocuments({
            tenantId,
            usageRecordId: usage._id,
            status: "success"
        });

        assert.equal(successLogs, 1);

        console.log("PASS 5: Successful synchronization log persisted");

        const secondCycle = await worker.runNow();

        assert.equal(secondCycle.skipped, false);
        assert.equal(secondCycle.eligibleCount, 0);
        assert.equal(secondCycle.claimedCount, 0);
        assert.equal(secondCycle.syncedCount, 0);
        assert.equal(submittedEvents.length, 1);

        console.log("PASS 6: Second cycle did not submit duplicate event");
        console.log("\nAll live worker integration checks passed.");
    } finally {
        try {
            if (connection && models) {
                await models.UsageSyncLog.deleteMany({ tenantId });
                await models.TenantUsage.deleteMany({ tenantId });
                await models.TenantBilling.deleteMany({ tenantId });

                console.log("Isolated worker fixtures cleaned successfully");
            }
        } finally {
            if (connection || mongoose.connection.readyState !== 0) {
                await mongoose.disconnect();
            }
        }
    }
});
