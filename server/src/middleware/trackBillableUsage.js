const { USAGE_METRICS } = require("../constants/billing");
const { recordApiUsage } = require("../services/usageTracking.service");
const { redactSensitiveText } = require("../utils/redact");

const USAGE_TRACKING_SYMBOL = Symbol.for("tenantos.billableUsageHookAttached");
const USAGE_PROMISE_SYMBOL = Symbol.for("tenantos.billableUsagePromise");

// Bounded by active HTTP finish callbacks currently awaiting master DB persistence.
const inFlightUsageWrites = new Set();

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

/**
 * Isolated response counting policy (Phase 1 baseline D1: completed 2xx responses only).
 * Keeping this policy in one pure function allows team confirmation changes without modifying the service.
 */
const defaultShouldCountResponse = (req, res) => {
    const requestPrematurelyDestroyed = Boolean(req?.destroyed && req?.complete !== true);
    const responseSocketDestroyed = Boolean(res?.destroyed || res?.socket?.destroyed);

    return Boolean(
        res &&
        res.writableFinished &&
        !responseSocketDestroyed &&
        !req?.aborted &&
        !requestPrematurelyDestroyed &&
        Number.isInteger(res.statusCode) &&
        res.statusCode >= 200 &&
        res.statusCode < 300
    );
};

/**
 * Drain currently active post-response usage persistence promises during graceful shutdown.
 * Does not guarantee durability across crashes; avoids cutting off live writes before mongoose.disconnect().
 */
const drainPendingUsageWrites = async ({ timeoutMs = 5000 } = {}) => {
    if (inFlightUsageWrites.size === 0) {
        return { drained: 0, remaining: 0, timedOut: false };
    }

    const active = [...inFlightUsageWrites];
    let timer = null;

    const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
        if (typeof timer.unref === "function") {
            timer.unref();
        }
    });

    const outcome = await Promise.race([
        Promise.allSettled(active).then(() => "drained"),
        timeoutPromise
    ]);

    if (timer) {
        clearTimeout(timer);
    }

    return {
        drained: outcome === "drained" ? active.length : active.length - inFlightUsageWrites.size,
        remaining: inFlightUsageWrites.size,
        timedOut: outcome === "timeout"
    };
};

const getPendingUsageWriteCount = () => inFlightUsageWrites.size;

const buildSafeRequestPath = (req) => {
    const base = typeof req?.baseUrl === "string" ? req.baseUrl : "";
    const routePath = typeof req?.path === "string" ? req.path : "";
    return `${base}${routePath}` || null;
};

const validateBillableRequestContext = (req, { requireAuthorization = true } = {}) => {
    if (
        !req?.tenant ||
        typeof req.tenant !== "object" ||
        typeof req.tenant.tenantId !== "string" ||
        !req.tenant.tenantId.trim()
    ) {
        throw createHttpError(400, "TENANT_CONTEXT_MISSING", "Tenant context is required");
    }

    if (req.tenant.status !== "active") {
        throw createHttpError(
            403,
            "TENANT_INACTIVE",
            "This organization is currently unavailable"
        );
    }

    if (
        !req.user ||
        typeof req.user !== "object" ||
        typeof req.user.userId !== "string" ||
        !req.user.userId.trim() ||
        typeof req.user.tenantId !== "string" ||
        !req.user.tenantId.trim()
    ) {
        throw createHttpError(401, "UNAUTHORIZED", "Authentication required");
    }

    if (req.user.tenantId.trim() !== req.tenant.tenantId.trim()) {
        throw createHttpError(403, "TENANT_MISMATCH", "Token does not belong to this tenant");
    }

    if (requireAuthorization && (!req.authorization || typeof req.authorization !== "object")) {
        throw createHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to perform this action"
        );
    }

    return req.tenant.tenantId.trim();
};

/**
 * Create an explicit post-RBAC billable API usage tracking middleware.
 * Expected order:
 * tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission -> trackBillableUsage -> controller
 */
const createUsageTrackingMiddleware = ({
    metric = USAGE_METRICS.API_REQUESTS,
    recordUsage = recordApiUsage,
    shouldCountResponse = defaultShouldCountResponse,
    requireAuthorization = true,
    logger = console,
    onClosedBatch = null,
    onPersistenceError = null
} = {}) => {
    return (req, res, next) => {
        let trustedTenantId;
        try {
            trustedTenantId = validateBillableRequestContext(req, { requireAuthorization });
        } catch (error) {
            return next(error);
        }

        if (req[USAGE_TRACKING_SYMBOL]) {
            return next();
        }

        Object.defineProperty(req, USAGE_TRACKING_SYMBOL, {
            value: true,
            configurable: true
        });

        res.once("finish", () => {
            if (!shouldCountResponse(req, res)) {
                return;
            }

            const trackingPromise = Promise.resolve()
                .then(() =>
                    recordUsage({
                        tenantId: trustedTenantId,
                        metric,
                        quantity: 1,
                        timestamp: new Date()
                    })
                )
                .then((result) => {
                    if (result && result.recorded === false) {
                        const warningContext = {
                            code: result.code || "USAGE_BATCH_CLOSED",
                            tenantId: trustedTenantId,
                            metric,
                            syncStatus: result.syncStatus || null,
                            periodStart: result.periodStart || null,
                            periodEnd: result.periodEnd || null
                        };
                        if (typeof logger?.warn === "function") {
                            logger.warn("Billable usage hit finalized batch:", warningContext);
                        }
                        if (typeof onClosedBatch === "function") {
                            onClosedBatch(result, req, res);
                        }
                    }
                    return result;
                })
                .catch((error) => {
                    const rawDetail = error?.safeReason || error?.message || "Usage persistence failed";
                    const safeContext = {
                        code: error?.code || "USAGE_PERSISTENCE_FAILED",
                        tenantId: trustedTenantId,
                        metric,
                        method: req?.method || null,
                        path: buildSafeRequestPath(req),
                        statusCode: res?.statusCode || null,
                        message: redactSensitiveText(String(rawDetail))
                    };
                    if (typeof logger?.error === "function") {
                        logger.error("Usage tracking persistence error:", safeContext);
                    }
                    if (typeof onPersistenceError === "function") {
                        onPersistenceError(error, safeContext, req, res);
                    }
                    return null;
                });

            Object.defineProperty(req, USAGE_PROMISE_SYMBOL, {
                value: trackingPromise,
                configurable: true
            });

            inFlightUsageWrites.add(trackingPromise);
            trackingPromise.finally(() => {
                inFlightUsageWrites.delete(trackingPromise);
            });
        });

        return next();
    };
};

const trackBillableUsage = createUsageTrackingMiddleware();

module.exports = {
    USAGE_TRACKING_SYMBOL,
    USAGE_PROMISE_SYMBOL,
    defaultShouldCountResponse,
    drainPendingUsageWrites,
    getPendingUsageWriteCount,
    createUsageTrackingMiddleware,
    trackBillableUsage
};
