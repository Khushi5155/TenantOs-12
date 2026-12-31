const {
    installGracefulShutdown
} = require("./utils/gracefulShutdown");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const env = require("./config/env");
const connectMasterDatabase = require("./config/database");
const {
    getStripeSecretKey,
    getStripeMeterEventName
} = require("./services/stripe.service");

// Register the Tenant model
require("./models/Tenant");

const apiRoutes = require("./routes");
const stripeWebhookRoutes = require("./routes/stripeWebhookRoutes");
const notFound = require("./middleware/notFound");
const errorHandler = require("./middleware/errorHandler");
const { createUsageSyncWorker } = require("./services/usageSyncWorker.service");
const { redactSensitiveText } = require("./utils/redact");

const app = express();

app.use(helmet());

// Allow configured production origins and local tenant origins.
const allowedOrigins = env.CLIENT_ORIGIN
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => Boolean(origin) && origin !== "*");

const LOCAL_TENANT_ORIGIN_PATTERN =
    /^http:\/\/([a-z0-9]+(?:-[a-z0-9]+)*)\.localhost:5173$/;

const isAllowedOrigin = (origin) => {
    if (!origin) {
        return true;
    }

    if (allowedOrigins.includes(origin)) {
        return true;
    }

    if (env.NODE_ENV !== "production") {
        const match = LOCAL_TENANT_ORIGIN_PATTERN.exec(origin);
        if (match && match[1].length <= 63) {
            return true;
        }
    }

    return false;
};

app.use(
    cors({
        origin: (origin, callback) => {
            if (isAllowedOrigin(origin)) {
                return callback(null, true);
            }

            const error = new Error("Origin not allowed by CORS");
            error.statusCode = 403;
            error.code = "CORS_ORIGIN_DENIED";
            return callback(error);
        },

        methods: [
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS"
        ],

        allowedHeaders: [
            "Content-Type",
            "Authorization",
            "X-Tenant-Host"
        ],

        credentials: true
    })
);

// Mount raw-body Stripe webhook route BEFORE global express.json() so Stripe
// signature verification receives the exact unmodified raw Buffer payload.
app.use("/api/webhooks/stripe", stripeWebhookRoutes);

app.use(express.json());

app.use("/api", apiRoutes);

app.use(notFound);

app.use(errorHandler);

const startServer = async () => {
    try {
        if (env.BILLING_USAGE_SYNC_ENABLED) {
            getStripeSecretKey(env);
            getStripeMeterEventName(env);
        }

        await connectMasterDatabase();

        const server = app.listen(env.PORT, () => {
            console.log(`Server running on port ${env.PORT}`);
        });

        const usageSyncWorker = env.BILLING_USAGE_SYNC_ENABLED
            ? createUsageSyncWorker({ env })
            : null;

        if (usageSyncWorker) {
            usageSyncWorker.start();
            console.log("Billing usage sync scheduler started", {
                intervalMs: env.BILLING_USAGE_SYNC_INTERVAL_MS,
                batchSize: env.BILLING_USAGE_SYNC_BATCH_SIZE
            });
        }

        installGracefulShutdown(server, { usageSyncWorker });

        return server;
    } catch (error) {
        const safeMessage =
            typeof error?.message === "string"
                ? redactSensitiveText(error.message)
                : "Unknown startup error";
        console.error("TenantOS startup failed:", safeMessage);
        process.exit(1);
    }
};

if (require.main === module) {
    startServer();
}

module.exports = {
    app,
    startServer
};
