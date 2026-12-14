
const mongoose = require("mongoose");
const env = require("./env");
const Tenant = require("../models/Tenant");

// Store one managed connection per tenant.
const tenantConnections = new Map();

const DATABASE_PATTERN = /^tenantos_[a-z0-9_]+$/;

const MAX_TENANT_CONNECTIONS = env.TENANT_MAX_CONNECTIONS;

const POOL_OPTIONS = Object.freeze({
    maxPoolSize: env.TENANT_MAX_POOL_SIZE,
    minPoolSize: env.TENANT_MIN_POOL_SIZE,

    serverSelectionTimeoutMS:
        env.TENANT_SERVER_SELECTION_TIMEOUT_MS,

    connectTimeoutMS:
        env.TENANT_CONNECT_TIMEOUT_MS,

    waitQueueTimeoutMS:
        env.TENANT_WAIT_QUEUE_TIMEOUT_MS,

    maxIdleTimeMS:
        env.TENANT_MAX_IDLE_TIME_MS,

    bufferCommands: false,
    authSource: "admin"
});


const createError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const validateTenant = async (tenant) => {
    if (
        !tenant ||
        typeof tenant.tenantId !== "string" ||
        !tenant.tenantId.trim() ||
        typeof tenant.databaseName !== "string" ||
        !DATABASE_PATTERN.test(tenant.databaseName) ||
        tenant.databaseName === "tenantos_master" ||
        Buffer.byteLength(tenant.databaseName) > 63
    ) {
        throw createError(
            400,
            "INVALID_TENANT_CONFIGURATION",
            "Invalid tenant database configuration"
        );
    }

    if (tenant.status !== "active") {
        throw createError(
            403,
            "TENANT_INACTIVE",
            "Tenant is not active"
        );
    }

    // Verify the tenant against the master registry.
    const registeredTenant = await Tenant.findOne({
        tenantId: tenant.tenantId
    }).lean();

    if (!registeredTenant) {
        throw createError(
            404,
            "TENANT_NOT_FOUND",
            "Tenant is not registered"
        );
    }

    if (registeredTenant.status !== "active") {
        throw createError(
            403,
            "TENANT_INACTIVE",
            "Tenant is not active"
        );
    }

    if (registeredTenant.databaseName !== tenant.databaseName) {
        throw createError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Tenant database configuration does not match"
        );
    }

    return registeredTenant;
};

const getTenantConnection = async (tenant) => {
    const registeredTenant = await validateTenant(tenant);

    const { tenantId, databaseName } = registeredTenant;

    if (!env.MASTER_DATABASE_URI) {
        throw createError(
            500,
            "DATABASE_NOT_CONFIGURED",
            "Database configuration is unavailable"
        );
    }

    const existing = tenantConnections.get(tenantId);

    if (existing) {
        if (existing.databaseName !== databaseName) {
            throw createError(
                503,
                "TENANT_CONNECTION_MISMATCH",
                "Tenant connection configuration has changed"
            );
        }

        const connection = await existing.promise;

        if (connection.readyState === 1) {
            return connection;
        }

        throw createError(
            503,
            "TENANT_DATABASE_UNAVAILABLE",
            "Tenant database is temporarily unavailable"
        );
    }

    if (tenantConnections.size >= MAX_TENANT_CONNECTIONS) {
        throw createError(
            503,
            "TENANT_CONNECTION_LIMIT",
            "Tenant connection capacity reached"
        );
    }

    const entry = {
        databaseName,
        connection: null,
        promise: null
    };

    // Cache the pending promise to prevent duplicate
    // connections during simultaneous requests.
    entry.promise = Promise.resolve().then(async () => {
        try {
            const connection = mongoose.createConnection(
                env.MASTER_DATABASE_URI,
                {
                    ...POOL_OPTIONS,
                    dbName: databaseName
                }
            );

            entry.connection = connection;

            connection.on("error", () => {
                console.error(
                    "Tenant database connection error:",
                    tenantId
                );
            });

            await connection.asPromise();

            return connection;

        } catch (error) {
            if (entry.connection) {
                try {
                    await entry.connection.destroy();
                } catch {
                    console.error(
                        "Tenant connection cleanup failed:",
                        tenantId
                    );
                }
            }

            if (tenantConnections.get(tenantId) === entry) {
                tenantConnections.delete(tenantId);
            }

            throw createError(
                503,
                "TENANT_DATABASE_UNAVAILABLE",
                "Unable to establish tenant database connection"
            );
        }
    });

    tenantConnections.set(tenantId, entry);

    return entry.promise;
};

// Call only after active database operations have finished.
const closeAllTenantConnections = async () => {
    const entries = [...tenantConnections.entries()];

    const results = await Promise.allSettled(
        entries.map(async ([tenantId, entry]) => {
            const connection = await entry.promise;
            await connection.destroy();

            if (tenantConnections.get(tenantId) === entry) {
                tenantConnections.delete(tenantId);
            }
        })
    );

    if (results.some(result => result.status === "rejected")) {
        throw createError(
            500,
            "TENANT_CONNECTION_CLEANUP_FAILED",
            "One or more tenant connections failed to close"
        );
    }
};

module.exports = {
    getTenantConnection,
    closeAllTenantConnections
};
