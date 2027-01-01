/**
 * Scheduled usage-synchronization worker and reconciled acceptance bridge.
 *
 * Reuses Member 2 persistence contracts (`usageSyncStore.service.js`,
 * `webhookStore.service.js`, `usageReconciliation.service.js`) and Member 1's
 * centralized Stripe service (`submitUsageMeterEvent`, `getStripeMeterEventName`).
 * Never constructs a second Stripe SDK client, never reconstructs claimed
 * payloads, and never automatically retries uncertain Stripe outcomes.
 */

const os = require("node:os");
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const env = require("../config/env");
const { assertMasterDatabaseConnection, getTenantUsageModel } = require("../utils/billingModels");
const { redactSensitiveText } = require("../utils/redact");
const usageSyncStore = require("./usageSyncStore.service");
const webhookStore = require("./webhookStore.service");
const usageReconciliation = require("./usageReconciliation.service");
const stripeService = require("./stripe.service");

const VALID_FAILURE_TYPES = new Set(["retryable", "permanent", "uncertain"]);
const VALID_SYNC_ERROR_CODES = new Set([
    "NETWORK_ERROR",
    "RATE_LIMIT",
    "PROVIDER_ERROR",
    "INVALID_CONFIGURATION",
    "DATABASE_ERROR",
    "LEASE_EXPIRED",
    "UNKNOWN_OUTCOME"
]);

const createWorkerError = (code, message) => {
    const error = new Error(message);
    error.code = code;
    return error;
};

const safeErrorSummary = (error) => {
    if (!error) {
        return "Unknown error";
    }
    const codePrefix = error.code ? `[${error.code}] ` : "";
    const msg = typeof error.message === "string" && error.message.trim()
        ? redactSensitiveText(error.message.trim())
        : error.name || "Error";
    return `${codePrefix}${msg}`;
};

const normalizeTimestampToUnixSeconds = (timestamp) => {
    if (timestamp instanceof Date && Number.isFinite(timestamp.getTime())) {
        return Math.floor(timestamp.getTime() / 1000);
    }
    if (typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0) {
        return timestamp >= 1e12 ? Math.floor(timestamp / 1000) : Math.floor(timestamp);
    }
    if (typeof timestamp === "string" && timestamp.trim()) {
        const ms = Date.parse(timestamp.trim());
        if (Number.isFinite(ms) && ms > 0) {
            return Math.floor(ms / 1000);
        }
    }
    return null;
};

const isClaimFrozenPayloadValid = (claim, configuredMeterEventName) => {
    if (!claim || !claim.claimed || !claim.payload || typeof claim.claimToken !== "string") {
        return false;
    }

    if (claim.meterEventName !== configuredMeterEventName) {
        return false;
    }

    const { customerId, quantity, timestamp, identifier } = claim.payload;
    if (typeof customerId !== "string" || !customerId.trim()) {
        return false;
    }
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        return false;
    }
    if (normalizeTimestampToUnixSeconds(timestamp) === null) {
        return false;
    }
    if (
        typeof identifier !== "string" ||
        !identifier.trim() ||
        identifier !== claim.idempotencyKey
    ) {
        return false;
    }

    return true;
};

const resolveFailureClassification = (error) => {
    const failureType = VALID_FAILURE_TYPES.has(error?.failureType)
        ? error.failureType
        : "uncertain";
    const errorCode = VALID_SYNC_ERROR_CODES.has(error?.syncErrorCode)
        ? error.syncErrorCode
        : "UNKNOWN_OUTCOME";
    return { failureType, errorCode };
};

const isLeaseStillActive = (leaseExpiresAt, nowMs = Date.now(), minRemainingMs = 0) => {
    if (!(leaseExpiresAt instanceof Date) && typeof leaseExpiresAt !== "string") {
        return true;
    }
    const expiresMs = new Date(leaseExpiresAt).getTime();
    if (!Number.isFinite(expiresMs)) {
        return false;
    }
    return expiresMs - nowMs > minRemainingMs;
};

const buildDefaultWorkerId = () =>
    `usage-sync-${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

const runLeaseRecovery = async ({
    connection,
    batchSize,
    usageRecordId,
    recoverWebhooks,
    store,
    webhooks,
    logger,
    stats
}) => {
    const usageRecovery = await store.recoverExpiredClaims(connection, {
        limit: batchSize,
        ...(usageRecordId ? { usageRecordId } : {})
    });
    stats.recoveredUsageClaims = Number(usageRecovery?.recovered || 0);

    if (!recoverWebhooks || typeof webhooks?.recoverExpiredWebhookClaims !== "function") {
        return;
    }

    try {
        const webhookRecovery = await webhooks.recoverExpiredWebhookClaims(connection, {
            limit: batchSize
        });
        stats.recoveredWebhookClaims = Number(webhookRecovery?.recovered || 0);
    } catch (error) {
        stats.webhookRecoveryError = safeErrorSummary(error);
        logger?.warn?.("Expired webhook claim recovery skipped with error:", stats.webhookRecoveryError);
    }
};

const recordPostAcceptanceFinalizationFailure = async ({
    connection,
    store,
    usageRecordId,
    claimToken,
    idempotencyKey,
    reason,
    logger,
    stats
}) => {
    stats.finalizationFailureCount += 1;
    stats.uncertainCount += 1;

    try {
        await store.markUsageFailed(connection, {
            usageRecordId,
            claimToken,
            failureType: "uncertain",
            errorCode: "DATABASE_ERROR"
        });
    } catch (secondaryError) {
        logger?.error?.("Failed to persist uncertain post-acceptance fallback state:", {
            usageRecordId: String(usageRecordId),
            idempotencyKey,
            error: safeErrorSummary(secondaryError)
        });
    }

    stats.finalizationFailures.push({
        usageRecordId: String(usageRecordId),
        idempotencyKey,
        stripeAccepted: true,
        reconciliationRequired: true,
        reason
    });

    logger?.warn?.("Stripe meter event accepted but database finalization did not complete:", {
        usageRecordId: String(usageRecordId),
        idempotencyKey,
        reason
    });
};

/**
 * Processes one claimed usage record without ever modifying or reconstructing
 * its frozen submission payload.
 */
async function processClaimedUsageRecord({
    connection,
    record,
    claim,
    meterEventName,
    minRemainingLeaseMs,
    store,
    stripe,
    logger,
    stats
}) {
    if (!isClaimFrozenPayloadValid(claim, meterEventName)) {
        await store.markUsageFailed(connection, {
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            failureType: "permanent",
            errorCode: "INVALID_CONFIGURATION"
        });
        stats.permanentFailedCount += 1;
        return;
    }

    if (!isLeaseStillActive(claim.leaseExpiresAt, Date.now(), minRemainingLeaseMs)) {
        await store.markUsageFailed(connection, {
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            failureType: "uncertain",
            errorCode: "LEASE_EXPIRED"
        });
        stats.uncertainCount += 1;
        return;
    }

    let stripeResult;
    try {
        stripeResult = await stripe.submitUsageMeterEvent(claim.payload);
    } catch (stripeError) {
        const { failureType, errorCode } = resolveFailureClassification(stripeError);
        try {
            const failResult = await store.markUsageFailed(connection, {
                usageRecordId: record._id,
                claimToken: claim.claimToken,
                failureType,
                errorCode
            });
            if (!failResult?.updated) {
                stats.staleClaimCount += 1;
                return;
            }
            if (failureType === "retryable") {
                stats.retriedScheduledCount += 1;
            } else if (failureType === "permanent") {
                stats.permanentFailedCount += 1;
            } else {
                stats.uncertainCount += 1;
            }
        } catch (dbFailError) {
            stats.finalizationFailureCount += 1;
            logger?.error?.("Failed to persist classified Stripe failure:", {
                usageRecordId: String(record._id),
                idempotencyKey: claim.idempotencyKey,
                error: safeErrorSummary(dbFailError)
            });
        }
        return;
    }

    const acceptedIdentifier = stripeResult?.identifier;
    if (acceptedIdentifier !== claim.payload.identifier) {
        await recordPostAcceptanceFinalizationFailure({
            connection,
            store,
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            idempotencyKey: claim.idempotencyKey,
            reason: "IDENTIFIER_MISMATCH_AFTER_SUBMISSION",
            logger,
            stats
        });
        return;
    }

    try {
        const syncResult = await store.markUsageSynced(connection, {
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            stripeEventId: acceptedIdentifier
        });

        if (syncResult?.updated) {
            stats.syncedCount += 1;
            return;
        }

        stats.finalizationFailureCount += 1;
        stats.staleClaimCount += 1;
        stats.finalizationFailures.push({
            usageRecordId: String(record._id),
            idempotencyKey: claim.idempotencyKey,
            stripeAccepted: true,
            reconciliationRequired: true,
            reason: syncResult?.reason || "STALE_OR_INVALID_CLAIM"
        });
        logger?.warn?.("Stripe meter event accepted after claim lease became stale:", {
            usageRecordId: String(record._id),
            idempotencyKey: claim.idempotencyKey,
            reason: syncResult?.reason || "STALE_OR_INVALID_CLAIM"
        });
    } catch (syncError) {
        await recordPostAcceptanceFinalizationFailure({
            connection,
            store,
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            idempotencyKey: claim.idempotencyKey,
            reason: safeErrorSummary(syncError),
            logger,
            stats
        });
    }
}

/**
 * Reconciles an uncertain `TenantUsage` batch ONLY after the caller supplies
 * independently verified Stripe evidence matching all five frozen fields
 * (`customerId`, `meterEventName`, `quantity`, `timestamp`, `identifier`).
 * Never invokes Stripe submission or resolves timeouts automatically.
 */
async function reconcileVerifiedAcceptedUsage(
    evidence,
    options = {}
) {
    if (!evidence || typeof evidence !== "object") {
        throw createWorkerError("INVALID_EVIDENCE", "Verification evidence is required");
    }

    if (evidence.verifiedWithStripe !== true) {
        throw createWorkerError(
            "UNVERIFIED_STRIPE_EVIDENCE",
            "Reconciliation requires independently verified Stripe acceptance evidence"
        );
    }

    const {
        usageRecordId,
        identifier,
        customerId,
        meterEventName,
        quantity,
        timestamp
    } = evidence;

    const evidenceUnixSeconds = normalizeTimestampToUnixSeconds(timestamp);
    if (
        !usageRecordId ||
        typeof identifier !== "string" ||
        !identifier.trim() ||
        typeof customerId !== "string" ||
        !customerId.trim() ||
        typeof meterEventName !== "string" ||
        !meterEventName.trim() ||
        !Number.isSafeInteger(quantity) ||
        quantity <= 0 ||
        evidenceUnixSeconds === null
    ) {
        throw createWorkerError(
            "INCOMPLETE_VERIFICATION_EVIDENCE",
            "Evidence must specify verified customer, meter, quantity, timestamp, and identifier"
        );
    }

    const connection = options.masterConnection || mongoose.connection;
    assertMasterDatabaseConnection(connection);

    const TenantUsage = getTenantUsageModel(connection);
    const usageDoc = await TenantUsage.findById(usageRecordId).lean();
    if (!usageDoc) {
        return { updated: false, reason: "NOT_FOUND" };
    }

    const frozenUnixSeconds = normalizeTimestampToUnixSeconds(usageDoc.syncTimestamp);
    const payloadMatchesFrozen =
        usageDoc.idempotencyKey === identifier.trim() &&
        usageDoc.syncCustomerId === customerId.trim() &&
        usageDoc.syncMeterEventName === meterEventName.trim() &&
        usageDoc.quantity === quantity &&
        frozenUnixSeconds === evidenceUnixSeconds;

    if (!payloadMatchesFrozen) {
        throw createWorkerError(
            "EVIDENCE_PAYLOAD_MISMATCH",
            "Verified Stripe evidence does not match frozen usage batch fields"
        );
    }

    const reconciliationSvc = options.usageReconciliation || usageReconciliation;
    return reconciliationSvc.reconcileAcceptedUsage(connection, {
        usageRecordId,
        acceptedIdentifier: identifier.trim()
    });
}

/**
 * Creates a concurrency-safe usage synchronization worker and optional interval scheduler.
 */
function createUsageSyncWorker(options = {}) {
    const envSource = options.env || env;
    const workerId =
        typeof options.workerId === "string" && options.workerId.trim()
            ? options.workerId.trim()
            : buildDefaultWorkerId();
    const intervalMs = options.intervalMs ?? envSource.BILLING_USAGE_SYNC_INTERVAL_MS ?? 60000;
    const batchSize = options.batchSize ?? envSource.BILLING_USAGE_SYNC_BATCH_SIZE ?? 50;
    const enabled = options.enabled ?? Boolean(envSource.BILLING_USAGE_SYNC_ENABLED);
    const leaseDurationMs = options.leaseDurationMs ?? usageSyncStore.LEASE_DURATION_MS;
    const minRemainingLeaseMs = options.minRemainingLeaseMs ?? 0;
    const recoverWebhooks = options.recoverWebhooks !== false;
    const logger = options.logger || console;

    const store = options.usageSyncStore || usageSyncStore;
    const webhooks = options.webhookStore || webhookStore;
    const stripe = options.stripeService || stripeService;

    let timer = null;
    let inFlightRun = null;
    let stopping = false;
    let started = false;
    let lastResult = null;

    const executeCycle = async (runOptions = {}) => {
        const connection = runOptions.masterConnection || options.masterConnection || mongoose.connection;
        assertMasterDatabaseConnection(connection);

        const now = runOptions.now instanceof Date ? runOptions.now : new Date();
        const usageRecordId = runOptions.usageRecordId;

        if (
            usageRecordId !== undefined &&
            !mongoose.Types.ObjectId.isValid(usageRecordId)
        ) {
            throw createWorkerError("INVALID_USAGE_ID", "Invalid usage record ID");
        }

        const stats = {
            skipped: false,
            workerId,
            recoveredUsageClaims: 0,
            recoveredWebhookClaims: 0,
            eligibleCount: 0,
            claimedCount: 0,
            syncedCount: 0,
            retriedScheduledCount: 0,
            permanentFailedCount: 0,
            uncertainCount: 0,
            staleClaimCount: 0,
            finalizationFailureCount: 0,
            claimSkippedCount: 0,
            stoppedEarly: false,
            finalizationFailures: []
        };

        await runLeaseRecovery({
            connection,
            batchSize,
            usageRecordId,
            recoverWebhooks: usageRecordId ? false : recoverWebhooks,
            store,
            webhooks,
            logger,
            stats
        });

        const meterEventName = stripe.getStripeMeterEventName(envSource);
        const eligibleRecords = await store.getEligibleUsageRecords(connection, {
            limit: batchSize,
            now,
            ...(usageRecordId ? { usageRecordId } : {})
        });

        stats.eligibleCount = Array.isArray(eligibleRecords) ? eligibleRecords.length : 0;

        for (const record of eligibleRecords || []) {
            if (stopping) {
                stats.stoppedEarly = true;
                break;
            }

            const claim = await store.claimUsageRecord(connection, {
                usageRecordId: record._id,
                workerId,
                meterEventName,
                leaseDurationMs
            });

            if (!claim?.claimed) {
                stats.claimSkippedCount += 1;
                continue;
            }

            stats.claimedCount += 1;

            await processClaimedUsageRecord({
                connection,
                record,
                claim,
                meterEventName,
                minRemainingLeaseMs,
                store,
                stripe,
                logger,
                stats
            });
        }

        lastResult = stats;
        return stats;
    };

    const runNow = async (runOptions = {}) => {
        if (stopping) {
            return { skipped: true, reason: "WORKER_STOPPING" };
        }
        if (inFlightRun) {
            return { skipped: true, reason: "WORKER_ALREADY_RUNNING" };
        }

        const promise = executeCycle(runOptions).finally(() => {
            if (inFlightRun === promise) {
                inFlightRun = null;
            }
        });
        inFlightRun = promise;
        return promise;
    };

    const start = () => {
        if (!enabled) {
            return { started: false, reason: "DISABLED" };
        }
        if (started) {
            return { started: true, alreadyRunning: true };
        }

        stopping = false;
        started = true;
        timer = setInterval(() => {
            runNow().catch((error) => {
                logger?.error?.("Usage sync worker tick failed:", safeErrorSummary(error));
            });
        }, intervalMs);

        if (typeof timer.unref === "function") {
            timer.unref();
        }

        if (options.runOnStart === true) {
            runNow().catch((error) => {
                logger?.error?.("Initial usage sync worker run failed:", safeErrorSummary(error));
            });
        }

        return { started: true, intervalMs, batchSize, workerId };
    };

    const stop = async (stopOptions = {}) => {
        stopping = true;
        started = false;

        if (timer) {
            clearInterval(timer);
            timer = null;
        }

        if (!inFlightRun) {
            return { drained: true, inFlightWaited: false, timedOut: false };
        }

        const drainTimeoutMs = stopOptions.drainTimeoutMs ?? 15000;
        let timeoutHandle = null;
        let timedOut = false;

        try {
            await Promise.race([
                inFlightRun.catch(() => undefined),
                new Promise((resolve) => {
                    timeoutHandle = setTimeout(() => {
                        timedOut = true;
                        resolve();
                    }, drainTimeoutMs);
                    if (typeof timeoutHandle.unref === "function") {
                        timeoutHandle.unref();
                    }
                })
            ]);
        } finally {
            if (timeoutHandle) {
                clearTimeout(timeoutHandle);
            }
        }

        return {
            drained: !timedOut,
            inFlightWaited: true,
            timedOut
        };
    };

    return {
        start,
        stop,
        runNow,
        isStarted: () => started,
        isRunning: () => Boolean(inFlightRun),
        isStopping: () => stopping,
        getStatus: () => ({
            workerId,
            enabled: Boolean(enabled),
            started,
            running: Boolean(inFlightRun),
            stopping,
            intervalMs,
            batchSize,
            lastResult
        })
    };
}

module.exports = {
    createUsageSyncWorker,
    reconcileVerifiedAcceptedUsage
};
