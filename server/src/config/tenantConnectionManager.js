
const mongoose = require("mongoose");
const env = require("./env");
const Tenant = require("../models/Tenant");

// Managed tenant connections.
const tenantConnections = new Map();

let closingAll = false;
let closeAllPromise = null;

const DATABASE_PATTERN = /^tenantos_[a-z0-9_]+$/;

const MAX_TENANT_CONNECTIONS =
    env.TENANT_MAX_CONNECTIONS;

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

// Create controlled application errors.
const createError = (statusCode, code, message) => {
    const error = new Error(message);

    error.statusCode = statusCode;
    error.code = code;

    return error;
};

// Validate tenant against the master database.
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

    if (
        registeredTenant.databaseName !==
        tenant.databaseName
    ) {
        throw createError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Tenant database configuration does not match"
        );
    }

    return registeredTenant;
};

// Verify that a connection can safely be returned.
const assertConnectionAvailable = (
    tenantId,
    entry,
    connection
) => {
    if (
        closingAll ||
        entry.closingPromise ||
        tenantConnections.get(tenantId) !== entry ||
        !connection ||
        connection.readyState !== 1
    ) {
        throw createError(
            503,
            "TENANT_DATABASE_UNAVAILABLE",
            "Tenant database is temporarily unavailable"
        );
    }
};

// Obtain or create a tenant-specific connection.
const getTenantConnection = async (tenant) => {
    const registeredTenant =
        await validateTenant(tenant);

    if (closingAll) {
        throw createError(
            503,
            "TENANT_DATABASE_UNAVAILABLE",
            "Tenant connections are being closed"
        );
    }

    const {
        tenantId,
        databaseName
    } = registeredTenant;

    if (!env.MASTER_DATABASE_URI) {
        throw createError(
            500,
            "DATABASE_NOT_CONFIGURED",
            "Database configuration is unavailable"
        );
    }

    const existing =
        tenantConnections.get(tenantId);

    // Reuse an existing managed connection.
    if (existing) {
        if (existing.closingPromise) {
            throw createError(
                503,
                "TENANT_DATABASE_UNAVAILABLE",
                "Tenant connection is being closed"
            );
        }

        if (existing.databaseName !== databaseName) {
            throw createError(
                503,
                "TENANT_CONNECTION_MISMATCH",
                "Tenant connection configuration has changed"
            );
        }

        const connection = await existing.promise;

        assertConnectionAvailable(
            tenantId,
            existing,
            connection
        );

        return connection;
    }

    // Prevent unlimited connection creation.
    if (
        tenantConnections.size >=
        MAX_TENANT_CONNECTIONS
    ) {
        throw createError(
            503,
            "TENANT_CONNECTION_LIMIT",
            "Tenant connection capacity reached"
        );
    }

    const entry = {
        databaseName,
        connection: null,
        promise: null,
        closingPromise: null,
        state: "connecting",
        established: false
    };

    // Cache the pending promise to coordinate
    // simultaneous requests for the same tenant.
    entry.promise = Promise.resolve().then(
        async () => {
            try {
                const connection =
                    mongoose.createConnection(
                        env.MASTER_DATABASE_URI,
                        {
                            ...POOL_OPTIONS,
                            dbName: databaseName
                        }
                    );

                entry.connection = connection;

                // Connection lifecycle events.
                connection.on("connected", () => {
                    entry.state = "connected";
                });

                connection.on("disconnected", () => {
                    entry.state = "disconnected";
                });

                connection.on("reconnected", () => {
                    entry.state = "connected";
                });

                connection.on("close", () => {
                    entry.state = "closed";

                    if (
                        entry.established &&
                        !entry.closingPromise &&
                        tenantConnections.get(tenantId) === entry
                    ) {
                        tenantConnections.delete(tenantId);
                    }
                });

                connection.on("error", () => {
                    console.error(
                        "Tenant database connection error:",
                        tenantId
                    );
                });

                await connection.asPromise();

                entry.established = true;
                entry.state = "connected";

                return connection;

            } catch (error) {
                entry.state = "failed";

                // Clean up failed connection attempts.
                if (entry.connection) {
                    try {
                        await entry.connection.destroy();

                    } catch {
                        console.error(
                            "Tenant connection cleanup failed:",
                            tenantId
                        );

                        // Retain failed resources for controlled
                        // cleanup rather than losing their reference.
                        throw createError(
                            503,
                            "TENANT_DATABASE_UNAVAILABLE",
                            "Tenant database connection cleanup required"
                        );
                    }
                }

                if (
                    tenantConnections.get(tenantId) === entry
                ) {
                    tenantConnections.delete(tenantId);
                }

                throw createError(
                    503,
                    "TENANT_DATABASE_UNAVAILABLE",
                    "Unable to establish tenant database connection"
                );
            }
        }
    );

    tenantConnections.set(tenantId, entry);

    const connection = await entry.promise;

    assertConnectionAvailable(
        tenantId,
        entry,
        connection
    );

    return connection;
};

// Return a safe snapshot of connection state.
const getTenantConnectionState = (tenantId) => {
    const entry = tenantConnections.get(tenantId);

    if (!entry) {
        return {
            tenantId,
            state: "not_cached",
            readyState: null,
            cached: false
        };
    }

    return {
        tenantId,

        state: entry.closingPromise
            ? "closing"
            : entry.state,

        readyState: entry.connection
            ? entry.connection.readyState
            : null,

        cached: true
    };
};

// Internal controlled connection cleanup.
// Active database operations must finish first.
const closeEntry = (tenantId, entry) => {
    if (entry.closingPromise) {
        return entry.closingPromise;
    }

    entry.closingPromise = Promise.resolve().then(
        async () => {
            try {
                let connection;

                try {
                    connection = await entry.promise;

                } catch (error) {
                    // A failed connection may already
                    // have been cleaned up.
                    if (
                        tenantConnections.get(tenantId) !== entry
                    ) {
                        return;
                    }

                    connection = entry.connection;

                    if (!connection) {
                        tenantConnections.delete(tenantId);
                        entry.state = "closed";
                        return;
                    }
                }

                await connection.destroy();

                if (
                    tenantConnections.get(tenantId) === entry
                ) {
                    tenantConnections.delete(tenantId);
                }

                entry.state = "closed";

            } catch (error) {
                entry.closingPromise = null;

                throw createError(
                    500,
                    "TENANT_CONNECTION_CLEANUP_FAILED",
                    "Unable to close tenant connection"
                );
            }
        }
    );

    return entry.closingPromise;
};

// Close one tenant connection.
// Caller must ensure active tenant operations have finished.
const closeTenantConnection = async (tenantId) => {
    const entry = tenantConnections.get(tenantId);

    if (!entry) {
        return false;
    }

    await closeEntry(tenantId, entry);

    return true;
};

// Close all managed tenant connections.
// Call after HTTP requests and database operations drain.
const closeAllTenantConnections = () => {
    if (closeAllPromise) {
        return closeAllPromise;
    }

    closingAll = true;

    closeAllPromise = Promise.resolve()
        .then(async () => {
            const entries = [
                ...tenantConnections.entries()
            ];

            const results = await Promise.allSettled(
                entries.map(([tenantId, entry]) =>
                    closeEntry(tenantId, entry)
                )
            );

            if (
                results.some(
                    result => result.status === "rejected"
                )
            ) {
                throw createError(
                    500,
                    "TENANT_CONNECTION_CLEANUP_FAILED",
                    "One or more tenant connections failed to close"
                );
            }
        })
        .finally(() => {
            closingAll = false;
            closeAllPromise = null;
        });

    return closeAllPromise;
};

module.exports = {
    getTenantConnection,
    getTenantConnectionState,
    closeTenantConnection,
    closeAllTenantConnections
};
