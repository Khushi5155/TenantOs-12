const mongoose = require("mongoose");
const {
    isValidPermission,
    validatePermissionArray
} = require("../constants/permissions");
const {
    isSystemRoleKey
} = require("../constants/defaultRolePermissions");
const {
    isValidFeatureKey,
    getRequiredFeatureForPermission
} = require("../constants/features");
const {
    isValidTenantDatabaseName
} = require("../utils/tenantContext");
const {
    getUserModel,
    getRoleModel,
    getFeatureFlagModel
} = require("../utils/tenantModels");

const createContextError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const buildTenantRequestContext = ({ user, tenant, tenantConnection }) => {
    if (!tenantConnection) {
        throw createContextError(
            403,
            "TENANT_DB_CONTEXT_MISSING",
            "Tenant database context is required"
        );
    }

    if (tenantConnection === mongoose.connection) {
        throw createContextError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Default master connection cannot be used for tenant authorization"
        );
    }

    if (tenantConnection.readyState !== 1) {
        throw createContextError(
            503,
            "TENANT_DATABASE_UNAVAILABLE",
            "Tenant database is temporarily unavailable"
        );
    }

    if (!isValidTenantDatabaseName(tenantConnection.name)) {
        throw createContextError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Tenant database configuration mismatch"
        );
    }

    const effectiveTenant =
        tenant ||
        {
            tenantId:
                typeof user?.tenantId === "string" && user.tenantId.trim()
                    ? user.tenantId.trim()
                    : "resolved_tenant",
            databaseName: tenantConnection.name,
            status: "active"
        };

    return {
        tenant: effectiveTenant,
        tenantConnection,
        user
    };
};

const extractUserId = (user) => {
    if (!user || typeof user !== "object") {
        return null;
    }

    const rawId = user.userId || user.id || user._id;
    if (typeof rawId === "string") {
        return rawId.trim() || null;
    }

    if (rawId instanceof mongoose.Types.ObjectId) {
        return rawId.toString();
    }

    return null;
};

const resolveDatabaseRole = async ({ Role, dbUser }) => {
    if (dbUser.roleId !== undefined && dbUser.roleId !== null) {
        if (!mongoose.Types.ObjectId.isValid(dbUser.roleId)) {
            return { role: null, reason: "INVALID_ROLE_REFERENCE" };
        }

        const role = await Role.findById(dbUser.roleId)
            .select("name slug permissions isSystem status")
            .lean();

        return role ? { role, reason: null } : { role: null, reason: "ROLE_NOT_FOUND" };
    }

    // Legacy compatibility: resolve seeded system role slug from the DB user record only.
    if (!isSystemRoleKey(dbUser.role)) {
        return { role: null, reason: "ROLE_NOT_FOUND" };
    }

    const normalizedSlug = dbUser.role.trim().toLowerCase();
    const role = await Role.findOne({ slug: normalizedSlug })
        .select("name slug permissions isSystem status")
        .lean();

    return role ? { role, reason: null } : { role: null, reason: "ROLE_NOT_FOUND" };
};

/**
 * Evaluate whether the authenticated user has the requested permission (and any
 * associated tenant feature flag) against the current tenant database.
 *
 * Never uses JWT role/permission claims, client-supplied roles, or permission caches.
 * Throws controlled errors for missing/unready/mismatched tenant DB connections and
 * lets unexpected database/infrastructure failures propagate to centralized handling.
 */
const hasPermission = async ({
    user,
    tenant = null,
    tenantConnection,
    permission,
    featureKey
} = {}) => {
    if (!isValidPermission(permission)) {
        return { allowed: false, reason: "INVALID_PERMISSION" };
    }

    if (featureKey !== undefined && !isValidFeatureKey(featureKey)) {
        return { allowed: false, reason: "INVALID_FEATURE_KEY" };
    }

    const reqContext = buildTenantRequestContext({ user, tenant, tenantConnection });

    const userId = extractUserId(user);
    if (!userId) {
        return { allowed: false, reason: "AUTHENTICATION_REQUIRED" };
    }

    if (!mongoose.Types.ObjectId.isValid(userId)) {
        return { allowed: false, reason: "USER_NOT_FOUND" };
    }

    const User = getUserModel(reqContext);
    const Role = getRoleModel(reqContext);

    const dbUser = await User.findById(userId)
        .select("role roleId status")
        .lean();

    if (!dbUser) {
        return { allowed: false, reason: "USER_NOT_FOUND" };
    }

    if (dbUser.status !== "active") {
        return { allowed: false, reason: "USER_INACTIVE" };
    }

    const { role: dbRole, reason: roleLookupReason } = await resolveDatabaseRole({
        Role,
        dbUser
    });

    if (!dbRole) {
        return { allowed: false, reason: roleLookupReason || "ROLE_NOT_FOUND" };
    }

    if (dbRole.status !== "active") {
        return { allowed: false, reason: "ROLE_INACTIVE" };
    }

    const storedPermissionsValidation = validatePermissionArray(dbRole.permissions, {
        allowEmpty: false,
        allowDuplicates: false
    });

    if (!storedPermissionsValidation.valid) {
        return { allowed: false, reason: "INVALID_ROLE_PERMISSIONS" };
    }

    if (!storedPermissionsValidation.permissions.includes(permission)) {
        return { allowed: false, reason: "PERMISSION_DENIED" };
    }

    const requiredFeature =
        featureKey !== undefined ? featureKey : getRequiredFeatureForPermission(permission);

    if (requiredFeature) {
        const FeatureFlag = getFeatureFlagModel(reqContext);
        const flag = await FeatureFlag.findOne({ key: requiredFeature })
            .select("key enabled")
            .lean();

        if (!flag || flag.enabled !== true) {
            return {
                allowed: false,
                reason: "FEATURE_DISABLED",
                featureKey: requiredFeature
            };
        }
    }

    return {
        allowed: true,
        reason: "AUTHORIZED",
        roleId: dbRole._id,
        roleSlug: dbRole.slug,
        featureKey: requiredFeature || null
    };
};

module.exports = {
    hasPermission
};
