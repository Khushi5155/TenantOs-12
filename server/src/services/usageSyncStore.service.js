const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const {
    getBillingModels
} = require("../utils/billingModels");

const LEASE_DURATION_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

const IDENTIFIER_PATTERN =
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

const ERROR_MESSAGES = {
    NETWORK_ERROR: "Network error",
    RATE_LIMIT: "Stripe rate limit exceeded",
    PROVIDER_ERROR: "Stripe request failed",
    INVALID_CONFIGURATION: "Invalid billing configuration",
    DATABASE_ERROR: "Database operation failed",
    LEASE_EXPIRED: "Processing lease expired",
    UNKNOWN_OUTCOME: "Unknown synchronization outcome"
};

function createError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function generateIdempotencyKey(usageRecordId) {
    const id = String(usageRecordId);

    if (!/^[a-fA-F0-9]{24}$/.test(id)) {
        throw createError(
            "INVALID_USAGE_ID",
            "Invalid usage record ID"
        );
    }

    return `usage_${id.toLowerCase()}_v1`;
}

function validateDate(value) {
    if (
        !(value instanceof Date) ||
        !Number.isFinite(value.getTime())
    ) {
        throw createError(
            "INVALID_DATE",
            "Valid Date required"
        );
    }

    return value;
}

function eligibleFilter(now) {
    return {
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
                    $lt: MAX_ATTEMPTS
                }
            }
        ]
    };
}

async function getEligibleUsageRecords(
    connection,
    { limit = 100, now = new Date(), usageRecordId } = {}
) {
    validateDate(now);

    if (!Number.isSafeInteger(limit) ||
        limit < 1 || limit > 500) {
        throw createError(
            "INVALID_LIMIT",
            "Limit must be between 1 and 500"
        );
    }

    const { TenantUsage } =
        getBillingModels(connection);

    const filter = eligibleFilter(now);
    if (usageRecordId !== undefined) {
        generateIdempotencyKey(usageRecordId);
        filter._id = new mongoose.Types.ObjectId(String(usageRecordId));
    }

    return TenantUsage.find(filter)
        .sort({ periodEnd: 1, _id: 1 })
        .limit(limit)
        .lean();
}

async function claimUsageRecord(
    connection,
    {
        usageRecordId,
        workerId,
        meterEventName,
        leaseDurationMs = LEASE_DURATION_MS
    }
) {
    const idempotencyKey =
        generateIdempotencyKey(usageRecordId);

    if (typeof workerId !== "string" ||
        !workerId.trim() ||
        workerId.length > 128) {
        throw createError(
            "INVALID_WORKER",
            "Valid worker ID required"
        );
    }

    if (typeof meterEventName !== "string" ||
        !meterEventName.trim()) {
        throw createError(
            "INVALID_CONFIGURATION",
            "Meter event name required"
        );
    }

    if (!Number.isSafeInteger(leaseDurationMs) ||
        leaseDurationMs < 60000 ||
        leaseDurationMs > 900000) {
        throw createError(
            "INVALID_LEASE",
            "Invalid claim lease duration"
        );
    }

    const {
        TenantUsage,
        TenantBilling,
        UsageSyncLog
    } = getBillingModels(connection);

    const claimToken = randomUUID();

    return connection.transaction(async session => {
        const now = new Date();

        const usage = await TenantUsage.findOne({
            _id: usageRecordId,
            ...eligibleFilter(now)
        }).session(session);

        if (!usage) {
            return {
                claimed: false,
                reason: "NOT_ELIGIBLE"
            };
        }

        const billing = await TenantBilling.findOne({
            tenantId: usage.tenantId
        }).session(session);

        if (!billing?.stripeCustomerId ||
            !["active", "trialing"].includes(
                billing.subscriptionStatus
            )) {
            return {
                claimed: false,
                reason: "BILLING_NOT_READY"
            };
        }

        if (
            usage.idempotencyKey &&
            usage.idempotencyKey !== idempotencyKey
        ) {
            throw createError(
                "IDENTIFIER_CONFLICT",
                "Existing identifier does not match"
            );
        }

        if (
            usage.syncCustomerId &&
            usage.syncCustomerId !== billing.stripeCustomerId
        ) {
            throw createError(
                "CUSTOMER_MAPPING_CHANGED",
                "Stored customer mapping changed"
            );
        }

        if (
            usage.syncMeterEventName &&
            usage.syncMeterEventName !== meterEventName
        ) {
            throw createError(
                "METER_CONFIGURATION_CHANGED",
                "Stored meter configuration changed"
            );
        }

        const attemptCount =
            (usage.attemptCount || 0) + 1;

        if (attemptCount > MAX_ATTEMPTS) {
            return {
                claimed: false,
                reason: "ATTEMPTS_EXHAUSTED"
            };
        }

        const leaseExpiresAt = new Date(
            now.getTime() + leaseDurationMs
        );

        usage.syncStatus = "processing";
        usage.claimToken = claimToken;
        usage.workerId = workerId;
        usage.leaseExpiresAt = leaseExpiresAt;
        usage.attemptCount = attemptCount;
        usage.idempotencyKey = idempotencyKey;
        usage.finalizedAt = usage.finalizedAt || now;
        usage.nextRetryAt = null;
        usage.failureType = undefined;
        usage.lastErrorCode = undefined;

        usage.syncCustomerId =
            usage.syncCustomerId ||
            billing.stripeCustomerId;

        usage.syncMeterEventName =
            usage.syncMeterEventName ||
            meterEventName;

        usage.syncTimestamp =
            usage.syncTimestamp ||
            new Date(usage.periodEnd.getTime() - 1000);

        await usage.save({ session });

        await UsageSyncLog.create([{
            tenantId: usage.tenantId,
            usageRecordId: usage._id,
            metric: usage.metric,
            quantity: usage.quantity,
            periodStart: usage.periodStart,
            periodEnd: usage.periodEnd,
            status: "processing",
            attemptCount,
            idempotencyKey,
            claimToken,
            attemptedAt: now
        }], { session });

        return {
            claimed: true,
            claimToken,
            leaseExpiresAt,
            attemptCount,
            idempotencyKey,
            usage: usage.toObject(),
            payload: {
                customerId: usage.syncCustomerId,
                quantity: usage.quantity,
                timestamp: usage.syncTimestamp,
                identifier: idempotencyKey
            },
            meterEventName: usage.syncMeterEventName
        };
    });
}

function clearClaim(usage) {
    usage.claimToken = null;
    usage.workerId = null;
    usage.leaseExpiresAt = null;
}

async function finalizeUsage(
    connection,
    {
        usageRecordId,
        claimToken,
        stripeEventId,
        failureType,
        errorCode,
        expired = false
    }
) {
    generateIdempotencyKey(usageRecordId);

    if (typeof claimToken !== "string" ||
        !claimToken.trim()) {
        throw createError(
            "INVALID_CLAIM_TOKEN",
            "Claim token required"
        );
    }

    const success = failureType === undefined;

    if (success) {
        if (typeof stripeEventId !== "string" ||
            !IDENTIFIER_PATTERN.test(stripeEventId)) {
            throw createError(
                "INVALID_STRIPE_IDENTIFIER",
                "Valid Stripe identifier required"
            );
        }
    } else {
        if (
            !["retryable", "permanent", "uncertain"]
                .includes(failureType) ||
            !Object.hasOwn(ERROR_MESSAGES, errorCode)
        ) {
            throw createError(
                "INVALID_FAILURE",
                "Invalid failure classification"
            );
        }
    }

    const {
        TenantUsage,
        UsageSyncLog
    } = getBillingModels(connection);

    return connection.transaction(async session => {
        const now = new Date();

        const usage = await TenantUsage.findOne({
            _id: usageRecordId,
            syncStatus: "processing",
            claimToken,
            leaseExpiresAt: expired
                ? { $lte: now, $ne: null }
                : { $gt: now }
        }).session(session);

        if (!usage) {
            return {
                updated: false,
                reason: "STALE_OR_INVALID_CLAIM"
            };
        }

        const log = await UsageSyncLog.findOne({
            usageRecordId: usage._id,
            tenantId: usage.tenantId,
            attemptCount: usage.attemptCount,
            claimToken,
            status: "processing"
        }).session(session);

        if (!log) {
            throw createError(
                "SYNC_LOG_NOT_FOUND",
                "Processing attempt log missing"
            );
        }

        if (success) {
            if (stripeEventId !== usage.idempotencyKey) {
                throw createError(
                    "IDENTIFIER_CONFLICT",
                    "Accepted identifier does not match"
                );
            }

            usage.syncStatus = "synced";
            usage.stripeEventId = stripeEventId;
            usage.syncedAt = now;
            usage.nextRetryAt = null;
            usage.failureType = undefined;
            usage.lastErrorCode = undefined;

            log.status = "success";
            log.stripeEventId = stripeEventId;
            log.completedAt = now;
        } else {
            usage.syncStatus = "failed";
            usage.failureType = failureType;
            usage.lastErrorCode = errorCode;
            usage.nextRetryAt = null;

            if (
                failureType === "retryable" &&
                usage.attemptCount < MAX_ATTEMPTS
            ) {
                const delay =
                    60000 * (2 ** (usage.attemptCount - 1));

                usage.nextRetryAt = new Date(
                    now.getTime() + delay
                );
            }

            log.status = "failed";
            log.failureType = failureType;
            log.errorCode = errorCode;
            log.errorMessage =
                ERROR_MESSAGES[errorCode];
        }

        clearClaim(usage);

        await usage.save({ session });
        await log.save({ session });

        return {
            updated: true,
            syncStatus: usage.syncStatus,
            attemptCount: usage.attemptCount,
            idempotencyKey: usage.idempotencyKey,
            nextRetryAt: usage.nextRetryAt,
            reconciliationRequired:
                usage.failureType === "uncertain"
        };
    });
}

async function markUsageSynced(
    connection,
    {
        usageRecordId,
        claimToken,
        stripeEventId
    }
) {
    return finalizeUsage(connection, {
        usageRecordId,
        claimToken,
        stripeEventId
    });
}

async function markUsageFailed(
    connection,
    {
        usageRecordId,
        claimToken,
        failureType,
        errorCode
    }
) {
    return finalizeUsage(connection, {
        usageRecordId,
        claimToken,
        failureType: failureType || "uncertain",
        errorCode: errorCode || "UNKNOWN_OUTCOME"
    });
}

async function recoverExpiredClaims(
    connection,
    { limit = 100, usageRecordId } = {}
) {
    if (!Number.isSafeInteger(limit) ||
        limit < 1 || limit > 500) {
        throw createError(
            "INVALID_LIMIT",
            "Limit must be between 1 and 500"
        );
    }

    const { TenantUsage } =
        getBillingModels(connection);

    const filter = {
        syncStatus: "processing",
        leaseExpiresAt: {
            $ne: null,
            $lte: new Date()
        }
    };

    if (usageRecordId !== undefined) {
        generateIdempotencyKey(usageRecordId);
        filter._id = usageRecordId;
    }

    const expired = await TenantUsage.find(filter)
        .sort({ leaseExpiresAt: 1 })
        .limit(limit)
        .lean();

    let recovered = 0;

    for (const usage of expired) {
        const result = await finalizeUsage(
            connection,
            {
                usageRecordId: usage._id,
                claimToken: usage.claimToken,
                failureType: "uncertain",
                errorCode: "LEASE_EXPIRED",
                expired: true
            }
        );

        if (result.updated) {
            recovered++;
        }
    }

    return {
        inspected: expired.length,
        recovered,
        reconciliationRequired: recovered
    };
}

module.exports = {
    LEASE_DURATION_MS,
    MAX_ATTEMPTS,
    generateIdempotencyKey,
    getEligibleUsageRecords,
    claimUsageRecord,
    markUsageSynced,
    markUsageFailed,
    recoverExpiredClaims
};