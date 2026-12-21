const env = require("../config/env");
const { redactSensitiveText } = require("../utils/redact");

const TIMEOUT_ERROR_NAMES = new Set([
    "MongooseServerSelectionError",
    "MongoServerSelectionError",
    "MongoNetworkTimeoutError",
    "MongoWaitQueueTimeoutError",
    "MongoTimeoutError"
]);

const TIMEOUT_ERROR_CODES = new Set([
    "ETIMEDOUT",
    "ESOCKETTIMEDOUT"
]);

const CONNECTION_ERROR_NAMES = new Set([
    "MongoNetworkError",
    "MongoNotConnectedError",
    "MongoTopologyClosedError"
]);

const CONNECTION_ERROR_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ENOTFOUND",
    "EHOSTUNREACH"
]);

const ERROR_MESSAGES = {
    INVALID_HOSTNAME: "Invalid tenant hostname",
    NO_TENANT_SUBDOMAIN: "Invalid tenant hostname",
    TENANT_NOT_FOUND: "Tenant not found",
    TENANT_INACTIVE: "This organization is currently unavailable",
    TENANT_CONTEXT_MISSING: "Tenant context is required",
    TENANT_DB_CONTEXT_MISSING: "Tenant database context is required",
    TENANT_MISMATCH: "Token does not belong to this tenant",
    INVALID_TENANT_CONFIGURATION: "Invalid tenant configuration",
    TENANT_DATABASE_MISMATCH: "Tenant database configuration mismatch",
    TENANT_DATABASE_UNAVAILABLE: "Tenant database is temporarily unavailable",
    TENANT_DATABASE_TIMEOUT: "Tenant database request timed out. Please try again",
    TENANT_CONNECTION_MISMATCH: "Tenant database is temporarily unavailable",
    TENANT_CONNECTION_LIMIT: "Tenant database is temporarily unavailable",
    DATABASE_UNAVAILABLE: "Database service temporarily unavailable",
    DATABASE_TIMEOUT: "Database request timed out. Please try again",
    ROUTE_NOT_FOUND: "Route not found",
    CORS_ORIGIN_DENIED: "Origin not allowed by CORS",
    VALIDATION_ERROR: "Invalid request payload",
    AUTHENTICATION_REQUIRED: "Authentication is required",
    AUTH_TOKEN_MISSING: "Authentication token is required",
    INVALID_TOKEN: "Invalid or expired authentication token",
    INVALID_CREDENTIALS: "Invalid email or password",
    USER_NOT_FOUND: "User account is unavailable",
    USER_INACTIVE: "This account is inactive",
    RATE_LIMIT_EXCEEDED: "Too many login attempts. Please try again later",
    INVALID_PERMISSION: "One or more permission keys are invalid or unsupported",
    ROLE_MODEL_NOT_IMPLEMENTED: "Tenant role storage is not configured",
    ROLE_NOT_FOUND: "Role not found in this tenant workspace",
    INVALID_ROLE_REFERENCE: "Valid tenant role identifier is required",
    FEATURE_NOT_FOUND: "Feature flag not found in this tenant workspace",
    PERMISSION_DENIED: "You do not have permission to perform this action",
    FORBIDDEN: "You do not have permission to perform this action",
    UNAUTHORIZED: "Authentication required",
    FEATURE_DISABLED: "This feature is currently unavailable"
};

const isTimeoutError = (err) => {
    if (!err) {
        return false;
    }

    if (TIMEOUT_ERROR_NAMES.has(err.name) || TIMEOUT_ERROR_CODES.has(err.code)) {
        return true;
    }

    return (
        err.name === "MongooseError" &&
        typeof err.message === "string" &&
        /timed out/i.test(err.message)
    );
};

const isConnectionError = (err) => {
    if (!err) {
        return false;
    }

    return (
        CONNECTION_ERROR_NAMES.has(err.name) ||
        CONNECTION_ERROR_CODES.has(err.code)
    );
};

const classifyError = (err, req) => {
    if (err.statusCode || err.status) {
        const statusCode = err.statusCode || err.status;
        const code = err.code || (statusCode >= 500 ? "INTERNAL_ERROR" : "REQUEST_ERROR");
        const category =
            statusCode === 503
                ? "database_unavailable"
                : statusCode >= 500
                    ? "internal_error"
                    : "request_error";
        return { statusCode, code, category };
    }

    if (isTimeoutError(err)) {
        return {
            statusCode: 503,
            code: req?.tenant ? "TENANT_DATABASE_TIMEOUT" : "DATABASE_TIMEOUT",
            category: "database_timeout"
        };
    }

    if (isConnectionError(err)) {
        return {
            statusCode: 503,
            code: req?.tenant ? "TENANT_DATABASE_UNAVAILABLE" : "DATABASE_UNAVAILABLE",
            category: "database_unavailable"
        };
    }

    return {
        statusCode: 500,
        code: err.code || "INTERNAL_ERROR",
        category: "internal_error"
    };
};

const logError = (err, req, { statusCode, code, category }) => {
    const isProduction = env.NODE_ENV === "production";
    const safeContext = {
        statusCode,
        code,
        category,
        method: req?.method,
        path: req?.path,
        tenantId: req?.tenant?.tenantId || null
    };

    if (isProduction) {
        if (statusCode >= 500) {
            console.error("Request error:", safeContext);
        }
        return;
    }

    const devPayload = {
        ...safeContext,
        message: redactSensitiveText(err?.message || "Unknown error")
    };

    if (statusCode >= 500 && err?.stack) {
        console.error("Request error:", devPayload, redactSensitiveText(err.stack));
    } else if (statusCode >= 500) {
        console.error("Request error:", devPayload);
    } else {
        console.warn("Client request rejected:", devPayload);
    }
};

const errorHandler = (err, req, res, next) => {
    const classification = classifyError(err, req);
    const { statusCode, code } = classification;

    logError(err, req, classification);

    if (res.headersSent) {
        return next(err);
    }

    const message =
        statusCode === 503
            ? ERROR_MESSAGES[code] || "Service temporarily unavailable"
            : statusCode >= 500
                ? "Internal server error"
                : err.type === "entity.parse.failed"
                    ? "Invalid JSON payload"
                    : ERROR_MESSAGES[code] || "Something went wrong";

    return res.status(statusCode).json({
        success: false,
        code,
        message
    });
};

module.exports = errorHandler;
