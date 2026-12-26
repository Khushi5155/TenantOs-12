const mongoose = require("mongoose");
const {
    USAGE_METRICS,
    USAGE_SYNC_STATUS,
    VALID_USAGE_METRICS,
    DAY_IN_MS
} = require("../constants/billing");
const { getTenantUsageModel } = require("../utils/billingModels");
const { redactSensitiveText } = require("../utils/redact");

const VALID_METRIC_SET = new Set(VALID_USAGE_METRICS);
const MAX_TENANT_ID_LENGTH = 128;
const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

const createUsageError = (statusCode, code, message, safeReason = null) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    if (safeReason) {
        error.safeReason = safeReason;
    }
    return error;
};

const normalizeTimestamp = (timestamp) => {
    if (timestamp === undefined) {
        return new Date();
    }

    if (timestamp instanceof Date) {
        if (!Number.isFinite(timestamp.getTime())) {
            throw createUsageError(400, "INVALID_TIMESTAMP", "Usage timestamp must be a valid Date");
        }
        return new Date(timestamp.getTime());
    }

    if (
        typeof timestamp === "number" ||
        (typeof timestamp === "string" && timestamp.trim().length > 0)
    ) {
        const parsed = new Date(timestamp);
        if (Number.isFinite(parsed.getTime())) {
            return parsed;
        }
    }

    throw createUsageError(400, "INVALID_TIMESTAMP", "Usage timestamp must be a valid Date");
};

/**
 * Compute half-open UTC day bucket [periodStart, periodEnd) covering timestamp.
 */
const getUtcDayWindow = (timestamp = new Date()) => {
    const date = normalizeTimestamp(timestamp);
    const periodStart = new Date(
        Date.UTC(
            date.getUTCFullYear(),
            date.getUTCMonth(),
            date.getUTCDate(),
            0,
            0,
            0,
            0
        )
    );
    const periodEnd = new Date(periodStart.getTime() + DAY_IN_MS);

    return {
        periodStart,
        periodEnd
    };
};

const validateTenantId = (tenantId) => {
    if (typeof tenantId !== "string") {
        throw createUsageError(400, "INVALID_TENANT_ID", "Valid tenantId is required");
    }

    const trimmed = tenantId.trim();
    if (
        !trimmed ||
        trimmed.length > MAX_TENANT_ID_LENGTH ||
        !TENANT_ID_PATTERN.test(trimmed)
    ) {
        throw createUsageError(400, "INVALID_TENANT_ID", "Valid tenantId is required");
    }

    return trimmed;
};

const validateMetric = (metric) => {
    if (typeof metric !== "string" || !VALID_METRIC_SET.has(metric)) {
        throw createUsageError(400, "INVALID_USAGE_METRIC", "Unsupported usage metric");
    }
    return metric;
};

const validateQuantity = (quantity) => {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw createUsageError(
            400,
            "INVALID_USAGE_QUANTITY",
            "Quantity must be a positive safe integer"
        );
    }
    return quantity;
};

const isRelevantDuplicateKeyError = (error) => {
    if (!error || (error.code !== 11000 && error.code !== 11001)) {
        return false;
    }

    if (error.keyPattern && typeof error.keyPattern === "object") {
        const keys = Object.keys(error.keyPattern);
        if (keys.includes("stripeEventId") && !keys.includes("tenantId")) {
            return false;
        }
    }

    if (
        typeof error.message === "string" &&
        error.message.includes("unique_stripe_usage_event")
    ) {
        return false;
    }

    return true;
};

const unwrapResultDocument = (result) => {
    if (!result || typeof result !== "object") {
        return null;
    }

    const doc = Object.prototype.hasOwnProperty.call(result, "value")
        ? result.value
        : result;

    if (!doc) {
        return null;
    }

    return typeof doc.toObject === "function" ? doc.toObject() : doc;
};

const serializeUsageRecord = (doc) => ({
    id: doc._id || null,
    tenantId: doc.tenantId,
    metric: doc.metric,
    quantity: doc.quantity,
    periodStart: doc.periodStart,
    periodEnd: doc.periodEnd,
    syncStatus: doc.syncStatus,
    syncedAt: doc.syncedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null
});

const buildClosedBatchOutcome = ({
    batch,
    tenantId,
    metric,
    quantity,
    periodStart,
    periodEnd
}) => {
    const syncStatus = batch?.syncStatus && batch.syncStatus !== USAGE_SYNC_STATUS.PENDING
        ? batch.syncStatus
        : null;

    return {
        recorded: false,
        outcome: "closed_batch",
        code: "USAGE_BATCH_CLOSED",
        reason: syncStatus
            ? `Usage batch is finalized with status '${syncStatus}'`
            : "No eligible pending batch available for this usage window",
        syncStatus,
        batchId: batch?._id ? String(batch._id) : null,
        tenantId,
        metric,
        requestedQuantity: quantity,
        periodStart,
        periodEnd
    };
};

const resolveMasterUsageModel = (connection) => {
    try {
        return getTenantUsageModel(connection);
    } catch (error) {
        throw createUsageError(
            503,
            "BILLING_DATABASE_UNAVAILABLE",
            error?.message || "Master billing database is unavailable",
            redactSensitiveText(error?.message || "Master billing database is unavailable")
        );
    }
};

/**
 * Atomically record usage in the central master TenantUsage collection for a
 * UTC daily window [periodStart, periodEnd), incrementing only `pending` batches.
 */
const recordApiUsage = async ({
    tenantId,
    metric = USAGE_METRICS.API_REQUESTS,
    quantity = 1,
    timestamp = new Date(),
    connection = mongoose.connection
} = {}) => {
    const normalizedTenantId = validateTenantId(tenantId);
    const validatedMetric = validateMetric(metric);
    const validatedQuantity = validateQuantity(quantity);
    const { periodStart, periodEnd } = getUtcDayWindow(timestamp);

    const TenantUsage = resolveMasterUsageModel(connection);

    const baseFilter = {
        tenantId: normalizedTenantId,
        metric: validatedMetric,
        periodStart,
        periodEnd
    };

    const pendingFilter = {
        ...baseFilter,
        syncStatus: USAGE_SYNC_STATUS.PENDING
    };

    const upsertUpdate = {
        $inc: { quantity: validatedQuantity },
        $setOnInsert: {
            tenantId: normalizedTenantId,
            metric: validatedMetric,
            periodStart,
            periodEnd,
            syncStatus: USAGE_SYNC_STATUS.PENDING,
            syncedAt: null
        }
    };

    try {
        const result = await TenantUsage.findOneAndUpdate(
            pendingFilter,
            upsertUpdate,
            {
                upsert: true,
                new: true,
                setDefaultsOnInsert: true
            }
        );

        const doc = unwrapResultDocument(result);
        if (!doc) {
            throw createUsageError(
                503,
                "USAGE_PERSISTENCE_FAILED",
                "Unable to persist tenant usage"
            );
        }

        const updatedExisting = result?.lastErrorObject?.updatedExisting;
        const isCreated =
            typeof updatedExisting === "boolean"
                ? !updatedExisting
                : doc.quantity === validatedQuantity;

        return {
            recorded: true,
            outcome: isCreated ? "created" : "incremented",
            code: isCreated ? "USAGE_CREATED" : "USAGE_INCREMENTED",
            usage: serializeUsageRecord(doc),
            periodStart,
            periodEnd
        };
    } catch (error) {
        if (error?.statusCode === 503 && error?.code === "USAGE_PERSISTENCE_FAILED") {
            throw error;
        }

        if (!isRelevantDuplicateKeyError(error)) {
            throw createUsageError(
                503,
                "USAGE_PERSISTENCE_FAILED",
                "Unable to persist tenant usage",
                redactSensitiveText(error?.message || "Unknown database error")
            );
        }

        // Single bounded non-upsert retry when concurrent first-insert or finalized-batch E11000 occurs.
        try {
            const retriedResult = await TenantUsage.findOneAndUpdate(
                pendingFilter,
                { $inc: { quantity: validatedQuantity } },
                {
                    upsert: false,
                    new: true
                }
            );

            const retriedDoc = unwrapResultDocument(retriedResult);
            if (retriedDoc) {
                return {
                    recorded: true,
                    outcome: "incremented",
                    code: "USAGE_INCREMENTED",
                    usage: serializeUsageRecord(retriedDoc),
                    periodStart,
                    periodEnd
                };
            }

            const existingBatch = typeof TenantUsage.findOne === "function"
                ? await TenantUsage.findOne(baseFilter)
                    .select("_id tenantId metric periodStart periodEnd syncStatus quantity")
                    .lean()
                : null;

            // If the batch concurrently reopened to pending (e.g. stale processing lock released), perform one bounded conditional increment.
            if (existingBatch && existingBatch.syncStatus === USAGE_SYNC_STATUS.PENDING) {
                const reopenedResult = await TenantUsage.findOneAndUpdate(
                    pendingFilter,
                    { $inc: { quantity: validatedQuantity } },
                    {
                        upsert: false,
                        new: true
                    }
                );

                const reopenedDoc = unwrapResultDocument(reopenedResult);
                if (reopenedDoc) {
                    return {
                        recorded: true,
                        outcome: "incremented",
                        code: "USAGE_INCREMENTED",
                        usage: serializeUsageRecord(reopenedDoc),
                        periodStart,
                        periodEnd
                    };
                }

                const recheckedBatch = typeof TenantUsage.findOne === "function"
                    ? await TenantUsage.findOne(baseFilter)
                        .select("_id tenantId metric periodStart periodEnd syncStatus quantity")
                        .lean()
                    : null;

                if (recheckedBatch && recheckedBatch.syncStatus !== USAGE_SYNC_STATUS.PENDING) {
                    return buildClosedBatchOutcome({
                        batch: recheckedBatch,
                        tenantId: normalizedTenantId,
                        metric: validatedMetric,
                        quantity: validatedQuantity,
                        periodStart,
                        periodEnd
                    });
                }

                throw createUsageError(
                    503,
                    "USAGE_PERSISTENCE_FAILED",
                    "Unable to persist tenant usage during concurrent batch transition"
                );
            }

            return buildClosedBatchOutcome({
                batch: existingBatch,
                tenantId: normalizedTenantId,
                metric: validatedMetric,
                quantity: validatedQuantity,
                periodStart,
                periodEnd
            });
        } catch (retryError) {
            if (retryError?.statusCode === 503 && retryError?.code === "USAGE_PERSISTENCE_FAILED") {
                throw retryError;
            }
            throw createUsageError(
                503,
                "USAGE_PERSISTENCE_FAILED",
                "Unable to persist tenant usage",
                redactSensitiveText(retryError?.message || "Retry database error")
            );
        }
    }
};

module.exports = {
    getUtcDayWindow,
    recordApiUsage
};
