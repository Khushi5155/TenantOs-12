const mongoose = require("mongoose");

const MAX_COMMIT_RETRIES = 2;

const createTransactionError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const isUnsupportedTransactionError = (error) => {
    const message = typeof error?.message === "string" ? error.message : "";
    return (
        message.includes("Transaction numbers are only allowed") ||
        message.includes("does not support transactions") ||
        error?.codeName === "IllegalOperation"
    );
};

const isUnknownTransactionCommitResult = (error) => {
    if (!error || typeof error !== "object") {
        return false;
    }

    if (typeof error.hasErrorLabel === "function") {
        return Boolean(error.hasErrorLabel("UnknownTransactionCommitResult"));
    }

    if (
        Array.isArray(error.errorLabels) &&
        error.errorLabels.includes("UnknownTransactionCommitResult")
    ) {
        return true;
    }

    return error.codeName === "UnknownTransactionCommitResult";
};

const validateTenantConnectionSafety = (connection) => {
    if (!connection) {
        return;
    }

    if (connection === mongoose.connection || connection.name === "tenantos_master") {
        throw createTransactionError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Master database connection cannot be used for tenant transactions"
        );
    }

    if (connection.readyState !== undefined && connection.readyState !== 1) {
        throw createTransactionError(
            503,
            "TENANT_DATABASE_UNAVAILABLE",
            "Tenant database is temporarily unavailable"
        );
    }
};

const extractServerTypes = (description) => {
    const servers = description?.servers;
    if (!servers) {
        return [];
    }

    const entries =
        typeof servers.values === "function"
            ? Array.from(servers.values())
            : Array.isArray(servers)
                ? servers
                : typeof servers === "object"
                    ? Object.values(servers)
                    : [];

    return entries
        .map((server) => server?.type)
        .filter((type) => typeof type === "string" && type.length > 0);
};

const detectTransactionSupport = (connection) => {
    if (!connection || typeof connection.startSession !== "function") {
        return { supported: false, reason: "NO_SESSION_SUPPORT" };
    }

    const client =
        connection.client ||
        (typeof connection.getClient === "function"
            ? (() => {
                  try {
                      return connection.getClient();
                  } catch {
                      return null;
                  }
              })()
            : null);

    if (client) {
        const serverTypes = extractServerTypes(client?.topology?.description);

        // Only bypass transactions when server descriptions explicitly confirm Standalone
        // server(s). A "Single" topology without Standalone server descriptions can represent
        // a direct connection to a replica-set member or ambiguous discovery state.
        if (
            serverTypes.length > 0 &&
            serverTypes.every((type) => type === "Standalone")
        ) {
            return { supported: false, reason: "STANDALONE_SERVER" };
        }

        return { supported: true, reason: "SUPPORTED_OR_REQUIRES_SESSION_CHECK" };
    }

    // Mocked mongoose.createConnection() without an underlying MongoClient/Db and without
    // a custom startSession stub cannot open real sessions or transactions.
    if (
        connection.startSession === mongoose.Connection.prototype.startSession &&
        !connection.db
    ) {
        return { supported: false, reason: "UNOPENED_MOCK_CONNECTION" };
    }

    return { supported: true, reason: "CUSTOM_SESSION_PROVIDER" };
};

const validateTransactionSession = (session) => {
    if (
        !session ||
        typeof session !== "object" ||
        typeof session.startTransaction !== "function" ||
        typeof session.commitTransaction !== "function" ||
        typeof session.abortTransaction !== "function" ||
        typeof session.endSession !== "function"
    ) {
        throw createTransactionError(
            500,
            "TRANSACTION_SESSION_INVALID",
            "Tenant database session does not support explicit transactions"
        );
    }
};

const commitTransactionWithRetry = async (session) => {
    for (let attempt = 0; attempt <= MAX_COMMIT_RETRIES; attempt += 1) {
        try {
            await session.commitTransaction();
            return;
        } catch (commitError) {
            const canRetryCommit =
                attempt < MAX_COMMIT_RETRIES &&
                isUnknownTransactionCommitResult(commitError);
            if (!canRetryCommit) {
                throw commitError;
            }
        }
    }
};

/**
 * Execute `fn(session)` strictly once with explicit transaction lifecycle management:
 * startSession -> startTransaction -> fn(session) -> commitTransaction -> abortTransaction -> endSession.
 * Non-transactional `fn(null)` fallback occurs only when standalone/unconnected topology is
 * detected prior to callback execution.
 */
const runWithTenantTransaction = async (connection, fn) => {
    if (typeof fn !== "function") {
        throw new TypeError("Transaction callback must be a function");
    }

    validateTenantConnectionSafety(connection);

    const support = detectTransactionSupport(connection);
    if (!support.supported) {
        return fn(null);
    }

    const session = await connection.startSession();
    let callbackStarted = false;
    let transactionActive = false;
    let fallbackBeforeCallback = false;
    let primaryError = null;

    try {
        validateTransactionSession(session);

        try {
            await session.startTransaction();
            transactionActive = true;
        } catch (startError) {
            if (isUnsupportedTransactionError(startError)) {
                fallbackBeforeCallback = true;
            } else {
                throw startError;
            }
        }

        if (!fallbackBeforeCallback) {
            callbackStarted = true;
            const output = await fn(session);
            await commitTransactionWithRetry(session);
            transactionActive = false;
            return output;
        }
    } catch (error) {
        primaryError = error;

        if (!callbackStarted && isUnsupportedTransactionError(error)) {
            primaryError = null;
            fallbackBeforeCallback = true;
        } else {
            const isStillActive =
                typeof session?.inTransaction === "function"
                    ? session.inTransaction()
                    : transactionActive;

            if (isStillActive && typeof session?.abortTransaction === "function") {
                try {
                    await session.abortTransaction();
                } catch {
                    // Abort errors must not mask the original callback or commit failure.
                } finally {
                    transactionActive = false;
                }
            }

            throw error;
        }
    } finally {
        if (session && typeof session.endSession === "function") {
            try {
                await session.endSession();
            } catch (endError) {
                if (!primaryError && !fallbackBeforeCallback) {
                    throw endError;
                }
            }
        }
    }

    if (fallbackBeforeCallback && !callbackStarted) {
        return fn(null);
    }
};

module.exports = {
    runWithTenantTransaction,
    detectTransactionSupport,
    MAX_COMMIT_RETRIES
};
