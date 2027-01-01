/**
 * Stripe Webhook HTTP Controller (`POST /api/webhooks/stripe`).
 *
 * Security & persistence guarantees:
 * - Verifies cryptographic Stripe signature against the exact raw Buffer body.
 * - Claims each event atomically via Member 2's `webhookStore.service.js`.
 * - Resolves tenant identity exclusively from persisted `TenantBilling` mapping.
 * - Retrieves authoritative subscription state from Stripe before updating billing.
 * - Never trusts webhook payload metadata to create a tenant billing row.
 * - Never logs raw webhook bodies, signatures, Stripe secrets, or customer PII.
 */

const mongoose = require("mongoose");

const env = require("../config/env");
const { SUBSCRIPTION_STATUSES } = require("../constants/billing");
const { findPlanByPriceId } = require("../constants/billingPlans");
const { assertMasterDatabaseConnection } = require("../utils/billingModels");
const { redactSensitiveText } = require("../utils/redact");
const stripeService = require("../services/stripe.service");
const webhookStore = require("../services/webhookStore.service");

const SUPPORTED_WEBHOOK_EVENT_TYPES = Object.freeze(new Set([
    "checkout.session.completed",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
    "invoice.paid",
    "invoice.payment_failed"
]));

const CUSTOMER_ID_PATTERN = /^cus_[A-Za-z0-9_-]{3,128}$/;
const SUBSCRIPTION_ID_PATTERN = /^sub_[A-Za-z0-9_-]{3,128}$/;
const PRICE_ID_PATTERN = /^price_[A-Za-z0-9_-]{3,128}$/;
const VALID_BILLING_INTERVALS = new Set(["day", "week", "month", "year"]);
const MAX_STALE_SNAPSHOT_RETRIES = 2;

const sendJsonError = (res, statusCode, code, message, extra = {}) =>
    res.status(statusCode).json({
        success: false,
        code,
        message,
        ...extra
    });

const normalizeStripeId = (value, pattern) => {
    const candidate =
        typeof value === "string"
            ? value.trim()
            : typeof value?.id === "string"
                ? value.id.trim()
                : "";
    return candidate && pattern.test(candidate) ? candidate : null;
};

const toPositiveUtcDateFromEpochSeconds = (epochSeconds) => {
    if (typeof epochSeconds !== "number" || !Number.isFinite(epochSeconds) || epochSeconds <= 0) {
        return null;
    }
    const date = new Date(Math.floor(epochSeconds) * 1000);
    return Number.isFinite(date.getTime()) ? date : null;
};

const extractSubscriptionPeriodBounds = (subscription) => {
    const firstItem = Array.isArray(subscription?.items?.data)
        ? subscription.items.data[0]
        : null;

    const rawStart =
        subscription?.current_period_start ??
        firstItem?.current_period_start ??
        null;
    const rawEnd =
        subscription?.current_period_end ??
        firstItem?.current_period_end ??
        null;

    const billingPeriodStart = toPositiveUtcDateFromEpochSeconds(rawStart);
    const billingPeriodEnd = toPositiveUtcDateFromEpochSeconds(rawEnd);

    return { billingPeriodStart, billingPeriodEnd };
};

/**
 * Normalizes an authoritative Stripe Subscription object into validated fields
 * permitted by `webhookStore.markWebhookSucceeded`.
 */
function normalizeSubscriptionBillingFields(subscription, envSource = env) {
    const stripeSubscriptionId = normalizeStripeId(subscription?.id, SUBSCRIPTION_ID_PATTERN);
    if (!stripeSubscriptionId) {
        const err = new Error("Authoritative Stripe subscription ID is invalid");
        err.code = "INVALID_BILLING_UPDATE";
        throw err;
    }

    const subscriptionStatus =
        typeof subscription?.status === "string" ? subscription.status.trim() : "";
    if (!SUBSCRIPTION_STATUSES.includes(subscriptionStatus)) {
        const err = new Error("Unsupported Stripe subscription status");
        err.code = "INVALID_BILLING_UPDATE";
        throw err;
    }

    const { billingPeriodStart, billingPeriodEnd } =
        extractSubscriptionPeriodBounds(subscription);

    if (Boolean(billingPeriodStart) !== Boolean(billingPeriodEnd)) {
        const err = new Error("Incomplete billing period bounds on Stripe subscription");
        err.code = "INVALID_BILLING_UPDATE";
        throw err;
    }

    if (billingPeriodStart && billingPeriodEnd && billingPeriodStart >= billingPeriodEnd) {
        const err = new Error("Invalid billing period ordering on Stripe subscription");
        err.code = "INVALID_BILLING_UPDATE";
        throw err;
    }

    if (
        ["active", "trialing"].includes(subscriptionStatus) &&
        (!billingPeriodStart || !billingPeriodEnd)
    ) {
        const err = new Error("Active or trialing subscription requires billing period dates");
        err.code = "INVALID_BILLING_UPDATE";
        throw err;
    }

    const firstItem = Array.isArray(subscription?.items?.data)
        ? subscription.items.data[0]
        : null;
    const rawPrice = firstItem?.price || firstItem?.plan || null;
    const stripePriceId = normalizeStripeId(rawPrice?.id ?? rawPrice, PRICE_ID_PATTERN);
    const matchedPlan = stripePriceId ? findPlanByPriceId(stripePriceId, envSource) : null;

    const rawInterval = rawPrice?.recurring?.interval ?? rawPrice?.interval;
    const billingInterval =
        typeof rawInterval === "string" && VALID_BILLING_INTERVALS.has(rawInterval)
            ? rawInterval
            : undefined;

    const rawIntervalCount =
        rawPrice?.recurring?.interval_count ?? rawPrice?.interval_count;
    const billingIntervalCount =
        Number.isSafeInteger(rawIntervalCount) && rawIntervalCount > 0
            ? rawIntervalCount
            : undefined;

    const anchorDate =
        toPositiveUtcDateFromEpochSeconds(subscription?.billing_cycle_anchor) ||
        billingPeriodStart;
    const billingCycleAnchorDay = anchorDate ? anchorDate.getUTCDate() : undefined;

    const fields = {
        stripeSubscriptionId,
        subscriptionStatus,
        billingPeriodStart,
        billingPeriodEnd,
        planName: matchedPlan ? matchedPlan.name : null
    };

    if (stripePriceId) {
        fields.stripePriceId = stripePriceId;
    }
    if (billingInterval) {
        fields.billingInterval = billingInterval;
    }
    if (billingIntervalCount !== undefined) {
        fields.billingIntervalCount = billingIntervalCount;
    }
    if (billingCycleAnchorDay !== undefined) {
        fields.billingCycleAnchorDay = billingCycleAnchorDay;
    }

    return fields;
}

const extractWebhookReferences = (event) => {
    const dataObject = event?.data?.object;
    if (!dataObject || typeof dataObject !== "object") {
        return { error: "Missing webhook data object" };
    }

    const metadataTenantId =
        typeof dataObject?.metadata?.tenantId === "string" && dataObject.metadata.tenantId.trim()
            ? dataObject.metadata.tenantId.trim()
            : null;

    const stripeCustomerId = normalizeStripeId(dataObject.customer, CUSTOMER_ID_PATTERN);

    if (event.type.startsWith("customer.subscription.")) {
        const stripeSubscriptionId = normalizeStripeId(dataObject.id, SUBSCRIPTION_ID_PATTERN);
        if (!stripeCustomerId || !stripeSubscriptionId) {
            return { error: "Subscription webhook event missing valid customer or subscription ID" };
        }
        return { stripeCustomerId, stripeSubscriptionId, metadataTenantId, requiresSubscription: true };
    }

    if (event.type === "checkout.session.completed") {
        const mode = typeof dataObject.mode === "string" ? dataObject.mode : "subscription";
        const stripeSubscriptionId = normalizeStripeId(
            dataObject.subscription,
            SUBSCRIPTION_ID_PATTERN
        );

        if (!stripeCustomerId) {
            return { error: "Checkout completion event missing valid Stripe customer ID" };
        }

        if (mode === "subscription" && !stripeSubscriptionId) {
            return { error: "Subscription checkout event missing valid Stripe subscription ID" };
        }

        return {
            stripeCustomerId,
            stripeSubscriptionId,
            metadataTenantId,
            requiresSubscription: mode === "subscription"
        };
    }

    // invoice.paid | invoice.payment_failed
    const rawSubscription =
        dataObject.subscription ||
        dataObject.parent?.subscription_details?.subscription ||
        null;
    const stripeSubscriptionId = normalizeStripeId(rawSubscription, SUBSCRIPTION_ID_PATTERN);

    if (!stripeCustomerId) {
        return { error: "Invoice webhook event missing valid Stripe customer ID" };
    }

    return {
        stripeCustomerId,
        stripeSubscriptionId,
        metadataTenantId,
        requiresSubscription: false
    };
};

const safeMarkFailed = async ({ store, connection, eventId, claimToken, errorCode, retryable, logger }) => {
    try {
        await store.markWebhookFailed(connection, {
            eventId,
            claimToken,
            errorCode,
            retryable
        });
    } catch (secondaryError) {
        logger?.error?.("Failed to record Stripe webhook failure state:", {
            eventId,
            errorCode,
            error: redactSensitiveText(secondaryError?.message || "Unknown error")
        });
    }
};

/**
 * Resolves verified customer mapping, fetches authoritative subscription state
 * from Stripe, validates customer/tenant association, and finalizes atomically.
 */
async function synchronizeWebhookEvent({
    connection,
    store,
    stripeClient,
    envSource,
    event,
    claimToken,
    logger
}) {
    const refs = extractWebhookReferences(event);
    if (refs.error) {
        await safeMarkFailed({
            store,
            connection,
            eventId: event.id,
            claimToken,
            errorCode: "INVALID_EVENT",
            retryable: false,
            logger
        });
        return { statusCode: 422, code: "WEBHOOK_INVALID_EVENT", message: refs.error };
    }

    for (let attempt = 0; attempt < MAX_STALE_SNAPSHOT_RETRIES; attempt += 1) {
        const billingRecord = await store.findTenantBillingByStripeCustomerId(connection, {
            stripeCustomerId: refs.stripeCustomerId
        });

        if (!billingRecord) {
            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "MAPPING_CONFLICT",
                retryable: false,
                logger
            });
            return {
                statusCode: 422,
                code: "WEBHOOK_CUSTOMER_NOT_MAPPED",
                message: "No persisted billing mapping exists for this Stripe customer"
            };
        }

        if (refs.metadataTenantId && refs.metadataTenantId !== billingRecord.tenantId) {
            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "MAPPING_CONFLICT",
                retryable: false,
                logger
            });
            return {
                statusCode: 422,
                code: "WEBHOOK_MAPPING_CONFLICT",
                message: "Webhook tenant metadata does not match persisted customer mapping"
            };
        }

        if (!refs.stripeSubscriptionId) {
            const finalizedNoOp = await store.markWebhookSucceeded(connection, {
                eventId: event.id,
                claimToken
            });

            if (!finalizedNoOp?.updated) {
                return {
                    statusCode: 503,
                    code: "WEBHOOK_STALE_CLAIM",
                    message: "Webhook processing claim expired or changed"
                };
            }

            return {
                statusCode: 200,
                body: {
                    success: true,
                    received: true,
                    processed: true,
                    eventId: event.id,
                    eventType: event.type,
                    billingUpdated: false
                }
            };
        }

        const expectedUpdatedAt =
            billingRecord.updatedAt instanceof Date
                ? billingRecord.updatedAt
                : new Date(billingRecord.updatedAt);

        let subscription;
        try {
            subscription = await stripeClient.retrieveSubscription({
                subscriptionId: refs.stripeSubscriptionId
            });
        } catch (stripeError) {
            const isConfigOrTransient =
                stripeError?.retryable === true ||
                stripeError?.syncErrorCode === "INVALID_CONFIGURATION";

            logger?.error?.("Stripe webhook subscription retrieval failed", {
                eventId: event.id,
                eventType: event.type,
                errorCode: stripeError?.code || "UNKNOWN",
                statusCode: stripeError?.statusCode || null,
                syncErrorCode: stripeError?.syncErrorCode || null,
                retryable: isConfigOrTransient,
                error: redactSensitiveText(
                    stripeError?.message || "Unknown Stripe retrieval error"
                )
            });

            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "PROCESSING_FAILED",
                retryable: isConfigOrTransient,
                logger
            });

            return {
                statusCode: isConfigOrTransient ? 503 : 422,
                code: stripeError?.code || "WEBHOOK_STRIPE_LOOKUP_FAILED",
                message: "Unable to retrieve authoritative subscription state from Stripe"
            };
        }

        const subCustomerId = normalizeStripeId(subscription?.customer, CUSTOMER_ID_PATTERN);
        const subTenantMetadata =
            typeof subscription?.metadata?.tenantId === "string" && subscription.metadata.tenantId.trim()
                ? subscription.metadata.tenantId.trim()
                : null;

        if (
            !subCustomerId ||
            subCustomerId !== billingRecord.stripeCustomerId ||
            (subTenantMetadata && subTenantMetadata !== billingRecord.tenantId)
        ) {
            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "MAPPING_CONFLICT",
                retryable: false,
                logger
            });
            return {
                statusCode: 422,
                code: "WEBHOOK_MAPPING_CONFLICT",
                message: "Stripe subscription customer mapping does not match persisted tenant billing"
            };
        }

        let fields;
        try {
            fields = normalizeSubscriptionBillingFields(subscription, envSource);
        } catch {
            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "INVALID_EVENT",
                retryable: false,
                logger
            });
            return {
                statusCode: 422,
                code: "WEBHOOK_INVALID_SUBSCRIPTION",
                message: "Retrieved Stripe subscription payload is invalid for billing persistence"
            };
        }

        try {
            const finalized = await store.markWebhookSucceeded(connection, {
                eventId: event.id,
                claimToken,
                billingUpdate: {
                    tenantId: billingRecord.tenantId,
                    stripeCustomerId: billingRecord.stripeCustomerId,
                    expectedUpdatedAt,
                    fields
                }
            });

            if (!finalized?.updated) {
                return {
                    statusCode: 503,
                    code: "WEBHOOK_STALE_CLAIM",
                    message: "Webhook processing claim expired or changed"
                };
            }

            return {
                statusCode: 200,
                body: {
                    success: true,
                    received: true,
                    processed: true,
                    eventId: event.id,
                    eventType: event.type,
                    billingUpdated: true
                }
            };
        } catch (persistError) {
            if (persistError?.code === "STALE_BILLING_SNAPSHOT" && attempt + 1 < MAX_STALE_SNAPSHOT_RETRIES) {
                continue;
            }

            if (persistError?.code === "MAPPING_CONFLICT" || persistError?.code === "INVALID_BILLING_UPDATE") {
                await safeMarkFailed({
                    store,
                    connection,
                    eventId: event.id,
                    claimToken,
                    errorCode: persistError.code === "MAPPING_CONFLICT" ? "MAPPING_CONFLICT" : "INVALID_EVENT",
                    retryable: false,
                    logger
                });
                return {
                    statusCode: 422,
                    code: persistError.code === "MAPPING_CONFLICT" ? "WEBHOOK_MAPPING_CONFLICT" : "WEBHOOK_INVALID_SUBSCRIPTION",
                    message: "Webhook billing state update conflicted with existing subscription mapping"
                };
            }

            logger?.error?.("Stripe webhook billing persistence failed", {
                eventId: event.id,
                eventType: event.type,
                errorCode: persistError?.code || "UNKNOWN",
                error: redactSensitiveText(
                    persistError?.message || "Unknown billing persistence error"
                )
            });

            await safeMarkFailed({
                store,
                connection,
                eventId: event.id,
                claimToken,
                errorCode: "PROCESSING_FAILED",
                retryable: true,
                logger
            });
            return {
                statusCode: 503,
                code: "WEBHOOK_PERSISTENCE_FAILED",
                message: "Unable to persist Stripe webhook billing update"
            };
        }
    }

    return {
        statusCode: 503,
        code: "WEBHOOK_PERSISTENCE_FAILED",
        message: "Concurrent billing update prevented webhook completion"
    };
}

/**
 * Factory creating the Express webhook handler with optional dependency overrides
 * for deterministic unit/integration testing.
 */
function createStripeWebhookHandler(options = {}) {
    const envSource = options.env || env;
    const stripe = options.stripeService || stripeService;
    const store = options.webhookStore || webhookStore;
    const logger = options.logger || console;

    return async function handleStripeWebhook(req, res, next) {
        try {
            let event;
            try {
                event = stripe.verifyStripeWebhookEvent(
                    req.body,
                    req.headers["stripe-signature"],
                    { env: envSource }
                );
            } catch (verifyError) {
                const statusCode = verifyError?.statusCode || 400;
                const code = verifyError?.code || "BILLING_STRIPE_WEBHOOK_SIGNATURE_INVALID";
                const safeMessage =
                    statusCode >= 500
                        ? "Stripe webhook verification is not configured on the server"
                        : "Invalid Stripe webhook request or signature";
                return sendJsonError(res, statusCode, code, safeMessage);
            }

            if (
                !event ||
                typeof event.id !== "string" ||
                typeof event.type !== "string" ||
                typeof event.created !== "number" ||
                !Number.isFinite(event.created) ||
                event.created <= 0
            ) {
                return sendJsonError(res, 400, "WEBHOOK_INVALID_EVENT", "Malformed verified Stripe event");
            }

            if (!SUPPORTED_WEBHOOK_EVENT_TYPES.has(event.type)) {
                return res.status(200).json({
                    success: true,
                    received: true,
                    processed: false,
                    reason: "EVENT_TYPE_IGNORED"
                });
            }

            const connection = options.masterConnection || mongoose.connection;
            assertMasterDatabaseConnection(connection);

            let claim;
            try {
                claim = await store.claimWebhookEvent(connection, {
                    eventId: event.id,
                    eventType: event.type,
                    eventCreated: new Date(event.created * 1000)
                });
            } catch (claimError) {
                if (claimError?.code === "EVENT_CONFLICT") {
                    return sendJsonError(
                        res,
                        409,
                        "WEBHOOK_EVENT_CONFLICT",
                        "Webhook event metadata conflicts with previously recorded event"
                    );
                }
                if (claimError?.code === "INDEX_REQUIRED") {
                    return sendJsonError(
                        res,
                        503,
                        "BILLING_DATABASE_INDEX_REQUIRED",
                        "Webhook deduplication index is not deployed"
                    );
                }
                if (claimError?.code === "INVALID_EVENT") {
                    return sendJsonError(res, 400, "WEBHOOK_INVALID_EVENT", "Invalid Stripe event metadata");
                }
                throw claimError;
            }

            if (!claim?.claimed) {
                if (claim?.reason === "ALREADY_PROCESSED") {
                    return res.status(200).json({
                        success: true,
                        received: true,
                        processed: false,
                        deduplicated: true,
                        reason: "ALREADY_PROCESSED"
                    });
                }

                if (claim?.reason === "TERMINAL_FAILURE" || claim?.reason === "ATTEMPTS_EXHAUSTED") {
                    return sendJsonError(
                        res,
                        422,
                        `WEBHOOK_${claim.reason}`,
                        "Webhook event failed permanently and requires operator review",
                        { received: true, reason: claim.reason }
                    );
                }

                return sendJsonError(
                    res,
                    503,
                    "WEBHOOK_BUSY_OR_NOT_DUE",
                    "Webhook event is currently being processed or awaiting retry",
                    { received: true, reason: claim?.reason || "BUSY_OR_NOT_DUE" }
                );
            }

            const stripeClient =
                options.stripeClient || stripe.createStripeClient({ env: envSource });

            const outcome = await synchronizeWebhookEvent({
                connection,
                store,
                stripeClient,
                envSource,
                event,
                claimToken: claim.claimToken,
                logger
            });

            if (outcome.statusCode === 200) {
                return res.status(200).json(outcome.body);
            }

            return sendJsonError(res, outcome.statusCode, outcome.code, outcome.message, {
                received: true
            });
        } catch (error) {
            return next(error);
        }
    };
}

const handleStripeWebhook = createStripeWebhookHandler();

module.exports = {
    SUPPORTED_WEBHOOK_EVENT_TYPES,
    normalizeSubscriptionBillingFields,
    createStripeWebhookHandler,
    handleStripeWebhook
};
