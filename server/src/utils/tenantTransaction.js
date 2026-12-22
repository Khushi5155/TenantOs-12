/**
 * Execute `fn(session)` inside a MongoDB transaction on the tenant connection
 * when replica-set transactions are supported, falling back cleanly to `fn(null)`
 * on standalone or mocked connections while keeping caller rollback hooks intact.
 */
const runWithTenantTransaction = async (connection, fn) => {
    if (!connection || typeof connection.startSession !== "function") {
        return fn(null);
    }

    let session = null;
    try {
        session = await connection.startSession();
    } catch {
        return fn(null);
    }

    try {
        let output;
        await session.withTransaction(async () => {
            output = await fn(session);
        });
        return output;
    } catch (error) {
        const message = typeof error?.message === "string" ? error.message : "";
        if (
            message.includes("Transaction numbers are only allowed") ||
            message.includes("does not support transactions") ||
            error?.codeName === "IllegalOperation"
        ) {
            return fn(null);
        }
        throw error;
    } finally {
        await session.endSession();
    }
};

module.exports = {
    runWithTenantTransaction
};
