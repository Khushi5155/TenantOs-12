const DATABASE_PATTERN = /^tenantos_[a-z0-9_]+$/;
const MAX_DATABASE_NAME_BYTES = 63;

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const isValidTenantDatabaseName = (databaseName) => {
    return (
        typeof databaseName === "string" &&
        databaseName.length > 0 &&
        databaseName !== "tenantos_master" &&
        Buffer.byteLength(databaseName, "utf8") <= MAX_DATABASE_NAME_BYTES &&
        DATABASE_PATTERN.test(databaseName)
    );
};

/**
 * Enforce that a tenant-specific controller or service operates strictly within
 * the server-resolved tenant context and its matching Mongoose connection.
 */
const assertTenantDatabaseContext = (req) => {
    const tenant = req?.tenant;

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

    if (req.user !== undefined && req.user !== null) {
        if (
            typeof req.user !== "object" ||
            typeof req.user.tenantId !== "string" ||
            !req.user.tenantId.trim() ||
            req.user.tenantId.trim() !== tenant.tenantId.trim()
        ) {
            throw createHttpError(
                403,
                "TENANT_MISMATCH",
                "Token does not belong to this tenant"
            );
        }
    }

    const connection = req.tenantConnection;

    if (!connection) {
        throw createHttpError(
            403,
            "TENANT_DB_CONTEXT_MISSING",
            "Tenant database context is required"
        );
    }

    if (connection.readyState !== 1) {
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

    return {
        tenant,
        connection
    };
};

/**
 * Retrieve or register a Mongoose model strictly on req.tenantConnection,
 * preventing accidental fallback to the master Mongoose connection.
 */
const getTenantModel = (req, modelName, schema) => {
    if (typeof modelName !== "string" || !modelName.trim() || !schema) {
        throw new Error("Valid modelName and schema are required");
    }

    const { connection } = assertTenantDatabaseContext(req);

    return (
        connection.models[modelName] ||
        connection.model(modelName, schema)
    );
};

module.exports = {
    assertTenantDatabaseContext,
    getTenantModel,
    isValidTenantDatabaseName
};
