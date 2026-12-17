const env = require("../config/env");

const {
    findTenantBySubdomain
} = require("../services/tenant.service");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const getRequestHostname = (req) => {
    if (env.NODE_ENV === "production") {
        return req.hostname;
    }

    if (env.TENANT_HOST_SOURCE === "header") {
        return req.get("X-Tenant-Host");
    }

    if (env.TENANT_HOST_SOURCE === "request") {
        return req.hostname;
    }

    throw createHttpError(
        500,
        "INVALID_HOST_SOURCE",
        "Tenant hostname source is incorrectly configured"
    );
};

const extractTenantSubdomain = (rawHostname) => {
    if (typeof rawHostname !== "string" || !rawHostname.trim()) {
        throw createHttpError(
            400,
            "INVALID_HOSTNAME",
            "Tenant hostname is required"
        );
    }

    const hostname = rawHostname
        .trim()
        .toLowerCase()
        .replace(/\.$/, "");

    if (hostname.includes("://") || /[\/\\?#@:,\s]/.test(hostname)) {
        throw createHttpError(
            400,
            "INVALID_HOSTNAME",
            "Invalid hostname format"
        );
    }

    const baseDomains = [...(env.TENANT_BASE_DOMAINS || [
        env.TENANT_BASE_DOMAIN
    ])].sort((a, b) => b.length - a.length);

    const matchedDomain = baseDomains.find((domain) =>
        hostname.endsWith(`.${domain}`)
    );

    if (!matchedDomain) {
        throw createHttpError(
            400,
            "INVALID_HOSTNAME",
            "Hostname does not belong to a configured tenant domain"
        );
    }

    const subdomain = hostname.slice(0, -(matchedDomain.length + 1));
    const reservedSubdomains = new Set(["www", "app", "api"]);

    if (
        subdomain.includes(".") ||
        reservedSubdomains.has(subdomain) ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(subdomain) ||
        subdomain.length > 63
    ) {
        throw createHttpError(
            400,
            "INVALID_HOSTNAME",
            "Invalid tenant subdomain"
        );
    }

    return subdomain;
};

const tenantResolver = async (req, res, next) => {
    try {
        const rawHostname = getRequestHostname(req);
        const subdomain = extractTenantSubdomain(rawHostname);
        const tenant = await findTenantBySubdomain(subdomain);

        if (!tenant) {
            throw createHttpError(
                404,
                "TENANT_NOT_FOUND",
                "Tenant not found"
            );
        }

        if (tenant.status !== "active") {
            throw createHttpError(
                403,
                "TENANT_INACTIVE",
                "Access unavailable for this tenant"
            );
        }

        if (tenant.branding && typeof tenant.branding === "object") {
            Object.freeze(tenant.branding);
        }

        req.tenant = Object.freeze(tenant);

        console.log(
            `Tenant resolved successfully: ${tenant.subdomain}`
        );

        next();
    } catch (error) {
        next(error);
    }
};

module.exports = {
    tenantResolver,
    extractTenantSubdomain
};
