
const Tenant = require("../models/Tenant");

const SUBDOMAIN_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Find a tenant using its subdomain.
 *
 * @param {string} subdomain
 * @returns {Promise<Object|null>}
 */
const findTenantBySubdomain = async (subdomain) => {
    if (
        typeof subdomain !== "string" ||
        !subdomain.trim()
    ) {
        throw new Error("Valid subdomain is required");
    }

    const normalizedSubdomain = subdomain
        .trim()
        .toLowerCase();

    if (
        normalizedSubdomain.length > 63 ||
        !SUBDOMAIN_PATTERN.test(normalizedSubdomain)
    ) {
        return null;
    }

    const tenant = await Tenant.findOne({
        subdomain: normalizedSubdomain
    })
        .select(
            "_id tenantId companyName subdomain databaseName status branding createdAt updatedAt"
        )
        .lean();

    return tenant;
};

module.exports = {
    findTenantBySubdomain
};
