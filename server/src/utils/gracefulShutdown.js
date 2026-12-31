const mongoose = require("mongoose");

const {
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");
const {
    drainPendingUsageWrites
} = require("../middleware/trackBillableUsage");

/**
 * Builds a deterministic graceful shutdown handler without binding process
 * signal listeners so shutdown sequencing can be tested directly.
 */
const createGracefulShutdownHandler = (server, options = {}) => {
    const closeTenantPools = options.closeAllTenantConnections || closeAllTenantConnections;
    const drainUsage = options.drainPendingUsageWrites || drainPendingUsageWrites;
    const disconnectMaster = options.disconnectMaster || (() => mongoose.disconnect());
    const usageSyncWorker = options.usageSyncWorker || null;
    const exit = options.exit || ((code) => process.exit(code));
    const logger = options.logger || console;
    const timeoutMs = options.timeoutMs ?? 30000;

    let shuttingDown = false;

    return async (signal) => {
        if (shuttingDown) {
            return;
        }

        shuttingDown = true;

        logger.log(`Received ${signal}. Starting shutdown.`);

        const timeout = setTimeout(() => {
            logger.error("Graceful shutdown timed out");

            // Emergency termination only if graceful
            // request draining or cleanup cannot finish.
            exit(1);
        }, timeoutMs);

        if (typeof timeout.unref === "function") {
            timeout.unref();
        }

        let masterDisconnected = false;

        try {
            // Stop accepting new HTTP requests and immediately halt/drain the
            // usage sync scheduler before draining DB writes or disconnecting pools.
            const serverClosePromise = new Promise((resolve, reject) => {
                server.close((error) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });

            const workerStopPromise =
                usageSyncWorker && typeof usageSyncWorker.stop === "function"
                    ? usageSyncWorker.stop()
                    : Promise.resolve({ drained: true, inFlightWaited: false });

            const [, workerDrain] = await Promise.all([
                serverClosePromise,
                workerStopPromise
            ]);

            logger.log("HTTP server drained");

            if (workerDrain?.inFlightWaited) {
                if (workerDrain.timedOut) {
                    logger.warn("Usage sync worker drain timed out");
                } else {
                    logger.log("Usage sync worker drained");
                }
            }

            const usageDrain = await drainUsage();
            if (usageDrain.timedOut) {
                logger.warn("Usage tracking drain timed out with pending writes:", usageDrain.remaining);
            }

            await closeTenantPools();

            logger.log("Tenant database connections closed");

            masterDisconnected = true;
            await disconnectMaster();

            logger.log("Master database connection closed");

            clearTimeout(timeout);

            logger.log("Graceful shutdown completed");

            exit(0);
        } catch (error) {
            if (!masterDisconnected) {
                try {
                    await disconnectMaster();
                } catch {
                    // Original shutdown error takes precedence.
                }
            }

            clearTimeout(timeout);

            logger.error(
                "Graceful shutdown failed:",
                error?.code || error?.name || "UNKNOWN_ERROR"
            );

            exit(1);
        }
    };
};

const installGracefulShutdown = (server, options = {}) => {
    const shutdown = createGracefulShutdownHandler(server, options);

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));

    return shutdown;
};

module.exports = {
    createGracefulShutdownHandler,
    installGracefulShutdown
};
