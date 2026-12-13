const env = require("../config/env");
const { redactSensitiveText } = require("../utils/redact");

const errorHandler = (err, req, res, next) => {
    const statusCode = err.statusCode || err.status || 500;
    const logPayload = {
        statusCode,
        code: err.code || "INTERNAL_ERROR",
        message: redactSensitiveText(err.message)
    };

    if (env.NODE_ENV !== "production" && err.stack && statusCode >= 500) {
        console.error("Request error:", logPayload, redactSensitiveText(err.stack));
    } else if (statusCode >= 500) {
        console.error("Request error:", logPayload);
    }

    if (res.headersSent) {
        return next(err);
    }

    const errorMessages = {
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
        TENANT_CONNECTION_MISMATCH: "Tenant database is temporarily unavailable",
        TENANT_CONNECTION_LIMIT: "Tenant database is temporarily unavailable",
        ROUTE_NOT_FOUND: "Route not found",
        CORS_ORIGIN_DENIED: "Origin not allowed by CORS"
    };

    const message =
        statusCode === 503
            ? errorMessages[err.code] || "Service temporarily unavailable"
            : statusCode >= 500
                ? "Internal server error"
                : err.type === "entity.parse.failed"
                    ? "Invalid JSON payload"
                    : errorMessages[err.code] || "Something went wrong";

    return res.status(statusCode).json({
        success: false,
        message
    });
};

module.exports = errorHandler;
