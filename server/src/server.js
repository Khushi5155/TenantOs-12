
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const env = require("./config/env");
const connectMasterDatabase = require("./config/database");

// Register the Tenant model
require("./models/Tenant");

const apiRoutes = require("./routes");
const notFound = require("./middleware/notFound");
const errorHandler = require("./middleware/errorHandler");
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

app.use(express.json());

app.use("/api", apiRoutes);

app.use(notFound);

app.use(errorHandler);

const startServer = async () => {
    try {
        await connectMasterDatabase();

        const server = app.listen(env.PORT, () => {
            console.log("--------------------------------");
            console.log("TenantOS Backend Started");
            console.log("--------------------------------");
            console.log(`Environment: ${env.NODE_ENV}`);
            console.log(`Port: ${env.PORT}`);
            console.log(`Health: http://localhost:${env.PORT}/api/health`);
            console.log("--------------------------------");
        });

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
