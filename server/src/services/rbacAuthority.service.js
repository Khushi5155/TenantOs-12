const mongoose = require("mongoose");
const { validatePermissionArray } = require("../constants/permissions");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");
const { getUserModel, getRoleModel } = require("../utils/tenantModels");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

/**
 * Load the authenticated actor's authoritative active User record and Role
 * permissions directly from the current tenant database connection.
 */
const resolveActorAuthorityContext = async (req) => {
    const rawUserId = req?.user?.userId || req?.user?.id || req?.user?._id;
    const actorUserId = typeof rawUserId === "string"
        ? rawUserId.trim()
        : rawUserId instanceof mongoose.Types.ObjectId
            ? rawUserId.toString()
            : "";

    if (!actorUserId || !mongoose.Types.ObjectId.isValid(actorUserId)) {
        throw createHttpError(401, "UNAUTHORIZED", "Authentication required");
    }

    const User = getUserModel(req);
    const Role = getRoleModel(req);

    const actorUser = await User.findById(actorUserId)
        .select("email role roleId status")
        .lean();

    if (!actorUser || actorUser.status !== "active") {
        throw createHttpError(401, "UNAUTHORIZED", "Authentication required");
    }

    let actorRole = null;

    if (actorUser.roleId !== undefined && actorUser.roleId !== null) {
        if (!mongoose.Types.ObjectId.isValid(actorUser.roleId)) {
            throw createHttpError(403, "FORBIDDEN", "You do not have permission to perform this action");
        }
        actorRole = await Role.findById(actorUser.roleId)
            .select("name slug permissions isSystem status")
            .lean();
    } else if (isSystemRoleKey(actorUser.role)) {
        actorRole = await Role.findOne({ slug: actorUser.role.trim().toLowerCase() })
            .select("name slug permissions isSystem status")
            .lean();
    }

    if (!actorRole || actorRole.status !== "active") {
        throw createHttpError(403, "FORBIDDEN", "You do not have permission to perform this action");
    }

    const validated = validatePermissionArray(actorRole.permissions, {
        allowEmpty: false,
        allowDuplicates: false
    });

    if (!validated.valid) {
        throw createHttpError(403, "FORBIDDEN", "You do not have permission to perform this action");
    }

    return {
        actorUserId,
        actorEmail: typeof actorUser.email === "string" ? actorUser.email.trim().toLowerCase() : "",
        actorRole,
        actorPermissionSet: new Set(validated.permissions)
    };
};

/**
 * Verify that every permission in `targetPermissions` is within the actor's
 * own current tenant-database permission scope (no privilege escalation).
 */
const assertPermissionSubsetAuthority = (actorPermissionSet, targetPermissions) => {
    if (!Array.isArray(targetPermissions)) {
        throw createHttpError(
            403,
            "INSUFFICIENT_PERMISSION_AUTHORITY",
            "You cannot grant permissions or roles beyond your own authority"
        );
    }

    for (const permission of targetPermissions) {
        if (!actorPermissionSet.has(permission)) {
            throw createHttpError(
                403,
                "INSUFFICIENT_PERMISSION_AUTHORITY",
                "You cannot grant permissions or roles beyond your own authority"
            );
        }
    }
};

/**
 * Verify actor authority over a list of permissions from the current tenant DB.
 */
const assertActorHasPermissionAuthority = async (req, permissionLists) => {
    const context = await resolveActorAuthorityContext(req);
    for (const permissions of permissionLists) {
        assertPermissionSubsetAuthority(context.actorPermissionSet, permissions);
    }
    return context;
};

module.exports = {
    resolveActorAuthorityContext,
    assertPermissionSubsetAuthority,
    assertActorHasPermissionAuthority
};
