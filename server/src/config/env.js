const dotenv = require("dotenv");

dotenv.config();

const NODE_ENV = process.env.NODE_ENV || "development";
const isProduction = NODE_ENV === "production";

const configuredDomains = (
    process.env.TENANT_BASE_DOMAINS ||
    process.env.TENANT_BASE_DOMAIN ||
    "tenantos.com"
)
    .split(",")
    .map((domain) => domain.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);

const TENANT_BASE_DOMAINS = [
    ...new Set([
        ...configuredDomains,
        "tenantos.com",
        ...(isProduction ? [] : ["localhost"])
    ])
];

const defaultHostSource = isProduction ? "request" : "header";
const TENANT_HOST_SOURCE = (
    process.env.TENANT_HOST_SOURCE || defaultHostSource
)
    .trim()
    .toLowerCase();

const env = {
    PORT: Number(process.env.PORT) || 5000,
    NODE_ENV,
    MASTER_DATABASE_URI: process.env.MASTER_DATABASE_URI || "",
    CLIENT_ORIGIN: process.env.CLIENT_ORIGIN || "http://localhost:5173",
    TENANT_BASE_DOMAIN: process.env.TENANT_BASE_DOMAIN || "tenantos.com",
    TENANT_BASE_DOMAINS,
    TENANT_HOST_SOURCE,
    JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || "",
    JWT_ACCESS_EXPIRES_IN: process.env.JWT_ACCESS_EXPIRES_IN || "15m"
};

if (!Number.isInteger(env.PORT) || env.PORT < 1 || env.PORT > 65535) {
    throw new Error("Invalid PORT configuration");
}

if (!["header", "request"].includes(env.TENANT_HOST_SOURCE)) {
    throw new Error("Invalid TENANT_HOST_SOURCE configuration");
}

if (isProduction && env.TENANT_HOST_SOURCE === "header") {
    throw new Error("TENANT_HOST_SOURCE=header is not allowed in production");
}

if (isProduction && !env.JWT_ACCESS_SECRET) {
    throw new Error("JWT_ACCESS_SECRET is required in production");
}

module.exports = env;
