const tenantConnectionManager = require("../config/tenantConnectionManager");
const { isValidTenantDatabaseName } = require("../utils/tenantContext");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

/**
 * Resolve and attach the trusted tenant Mongoose connection to req.tenantConnection.
 * Must run after tenantResolver so req.tenant comes only from the master registry.
 */
const tenantDatabase = async (req, res, next) => {
    try {
        delete req.tenantConnection;

        const tenant = req.tenant;

        if (
            !tenant ||
            typeof tenant !== "object" ||
            typeof tenant.tenantId !== "string" ||
            !tenant.tenantId.trim() ||
            typeof tenant.databaseName !== "string" ||
            !tenant.databaseName.trim()
        ) {
            throw createHttpError(
                400,
                "TENANT_CONTEXT_MISSING",
                "Tenant context is required"
            );
        }

        const normalizedDatabaseName = tenant.databaseName.trim();

        if (!isValidTenantDatabaseName(normalizedDatabaseName)) {
            throw createHttpError(
                400,
                "INVALID_TENANT_CONFIGURATION",
                "Invalid tenant database configuration"
            );
        }

        if (tenant.status !== "active") {
            throw createHttpError(
                403,
                "TENANT_INACTIVE",
                "Access unavailable for this tenant"
            );
        }

        const connection = await tenantConnectionManager.getTenantConnection(tenant);

        if (!connection || connection.readyState !== 1) {
            throw createHttpError(
                503,
                "TENANT_DATABASE_UNAVAILABLE",
                "Tenant database is temporarily unavailable"
            );
        }

        if (
            !isValidTenantDatabaseName(connection.name) ||
            connection.name !== normalizedDatabaseName
        ) {
            throw createHttpError(
                403,
                "TENANT_DATABASE_MISMATCH",
                "Tenant database configuration mismatch"
            );
        }

        req.tenantConnection = connection;

        next();
    } catch (error) {
        delete req.tenantConnection;
        next(error);
    }
};

module.exports = {
    tenantDatabase
};
