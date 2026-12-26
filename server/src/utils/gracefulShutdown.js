
const mongoose = require("mongoose");

const {
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");
const {
    drainPendingUsageWrites
} = require("../middleware/trackBillableUsage");

const installGracefulShutdown = (server) => {
    let shuttingDown = false;

    const shutdown = async (signal) => {
        if (shuttingDown) {
            return;
        }

        shuttingDown = true;

        console.log(`Received ${signal}. Starting shutdown.`);

        const timeout = setTimeout(() => {
            console.error("Graceful shutdown timed out");

            // Emergency termination only if graceful
            // request draining or cleanup cannot finish.
            process.exit(1);
        }, 30000);

        try {
            // Stop accepting new requests and wait
            // for active HTTP requests to complete.
            await new Promise((resolve, reject) => {
                server.close((error) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });

            console.log("HTTP server drained");

            const usageDrain = await drainPendingUsageWrites();
            if (usageDrain.timedOut) {
                console.warn("Usage tracking drain timed out with pending writes:", usageDrain.remaining);
            }

            await closeAllTenantConnections();

            console.log("Tenant database connections closed");

            await mongoose.disconnect();

            console.log("Master database connection closed");

            clearTimeout(timeout);

            console.log("Graceful shutdown completed");

            process.exit(0);

        } catch (error) {
            clearTimeout(timeout);

            console.error(
                "Graceful shutdown failed:",
                error.code || error.name
            );

            process.exit(1);
        }
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
};

module.exports = {
    installGracefulShutdown
};
