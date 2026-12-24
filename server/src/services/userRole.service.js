const mongoose = require("mongoose");
const {
    getUserModel,
    getRoleModel,
    assertRoleBelongsToTenant
} = require("../utils/tenantModels");
const { runWithTenantTransaction } = require("../utils/tenantTransaction");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");
const {
    resolveActorAuthorityContext,
    assertPermissionSubsetAuthority
} = require("./rbacAuthority.service");
const { recordAudit } = require("./audit.service");

const tenantAdminLocks = new Map();

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const runWithTenantAdminLock = async (tenantKey, fn) => {
    const previous = tenantAdminLocks.get(tenantKey) || Promise.resolve();
    let releaseCurrent;
    const current = new Promise((resolve) => {
        releaseCurrent = resolve;
    });

    const tail = previous.then(() => current);
    tenantAdminLocks.set(tenantKey, tail);

    await previous;
    try {
        return await fn();
    } finally {
        releaseCurrent();
        if (tenantAdminLocks.get(tenantKey) === tail) {
            tenantAdminLocks.delete(tenantKey);
        }
    }
};

const resolveCurrentUserRoleRecord = async (Role, targetUser, sessionOpt = {}) => {
    if (targetUser.roleId !== undefined && targetUser.roleId !== null) {
        if (!mongoose.Types.ObjectId.isValid(targetUser.roleId)) {
            return null;
        }
        return Role.findById(targetUser.roleId, null, sessionOpt)
            .select("name slug permissions isSystem status")
            .lean();
    }

    if (isSystemRoleKey(targetUser.role)) {
        return Role.findOne({ slug: targetUser.role.trim().toLowerCase() }, null, sessionOpt)
            .select("name slug permissions isSystem status")
            .lean();
    }

    return null;
};

const getUserRole = async (req, targetUserId) => {
    const User = getUserModel(req);
    const Role = getRoleModel(req);

    const targetUser = await User.findById(targetUserId)
        .select("name email role roleId status createdAt updatedAt")
        .lean();

    if (!targetUser) {
        throw createHttpError(404, "TARGET_USER_NOT_FOUND", "User not found in this tenant workspace");
    }

    const assignedRole = await resolveCurrentUserRoleRecord(Role, targetUser);

    return {
        user: {
            id: targetUser._id,
            name: targetUser.name,
            email: targetUser.email,
            status: targetUser.status,
            roleId: targetUser.roleId || null,
            legacyRole: targetUser.role
        },
        role: assignedRole
            ? {
                  id: assignedRole._id,
                  name: assignedRole.name,
                  slug: assignedRole.slug,
                  permissions: [...(assignedRole.permissions || [])],
                  isSystem: Boolean(assignedRole.isSystem),
                  status: assignedRole.status
              }
            : null
    };
};

const assignUserRole = async (req, targetUserId, { roleId }) => {
    const { actorUserId, actorPermissionSet } = await resolveActorAuthorityContext(req);

    if (String(actorUserId) === String(targetUserId)) {
        throw createHttpError(
            403,
            "SELF_ROLE_CHANGE_FORBIDDEN",
            "You cannot change or elevate your own role"
        );
    }

    const targetRole = await assertRoleBelongsToTenant(req, roleId);
    assertPermissionSubsetAuthority(actorPermissionSet, targetRole.permissions);

    const User = getUserModel(req);
    const Role = getRoleModel(req);
    const lockKey = req.tenantConnection.name;

    return runWithTenantAdminLock(lockKey, () =>
        runWithTenantTransaction(req.tenantConnection, async (session) => {
            const sessionOpt = session ? { session } : {};

            const targetUser = await User.findById(targetUserId, null, sessionOpt)
                .select("name email role roleId status")
                .lean();

            if (!targetUser) {
                throw createHttpError(
                    404,
                    "TARGET_USER_NOT_FOUND",
                    "User not found in this tenant workspace"
                );
            }

            const currentRole = await resolveCurrentUserRoleRecord(Role, targetUser, sessionOpt);
            if (currentRole && Array.isArray(currentRole.permissions)) {
                assertPermissionSubsetAuthority(actorPermissionSet, currentRole.permissions);
            }

            const adminRole = await Role.findOne(
                { slug: "admin", isSystem: true, status: "active" },
                null,
                sessionOpt
            )
                .select("_id slug")
                .lean();

            const targetIsActiveAdmin =
                targetUser.status === "active" &&
                ((adminRole && targetUser.roleId && String(targetUser.roleId) === String(adminRole._id)) ||
                    (!targetUser.roleId && targetUser.role === "admin"));

            const nextIsAdmin = adminRole && String(targetRole._id) === String(adminRole._id);

            if (targetIsActiveAdmin && !nextIsAdmin) {
                const adminQuery = {
                    status: "active",
                    $or: adminRole
                        ? [{ roleId: adminRole._id }, { roleId: null, role: "admin" }]
                        : [{ roleId: null, role: "admin" }]
                };

                const activeAdminCount = await User.countDocuments(adminQuery, sessionOpt);
                if (activeAdminCount <= 1) {
                    throw createHttpError(
                        409,
                        "LAST_ADMIN_PROTECTED",
                        "Cannot remove or demote the last active tenant administrator"
                    );
                }
            }

            const previousRoleId = targetUser.roleId || currentRole?._id || null;
            const nextLegacyRole = isSystemRoleKey(targetRole.slug) ? targetRole.slug : "viewer";

            const updated = await User.findOneAndUpdate(
                { _id: targetUser._id },
                {
                    $set: {
                        roleId: targetRole._id,
                        role: nextLegacyRole
                    }
                },
                {
                    new: true,
                    runValidators: true,
                    ...sessionOpt
                }
            )
                .select("name email role roleId status updatedAt")
                .lean();

            try {
                await recordAudit({
                    req,
                    action: "USER_ROLE_CHANGED",
                    targetType: "User",
                    targetId: updated._id,
                    details: {
                        ...(previousRoleId ? { previousRoleId } : {}),
                        newRoleId: targetRole._id
                    },
                    session
                });
            } catch (auditError) {
                if (!session) {
                    try {
                        await User.findOneAndUpdate(
                            { _id: targetUser._id },
                            {
                                $set: {
                                    roleId: targetUser.roleId ?? null,
                                    role: targetUser.role
                                }
                            }
                        ).select("_id").lean();
                    } catch {}
                }
                throw auditError;
            }

            return {
                user: {
                    id: updated._id,
                    name: updated.name,
                    email: updated.email,
                    status: updated.status,
                    roleId: updated.roleId,
                    legacyRole: updated.role,
                    updatedAt: updated.updatedAt || null
                },
                role: {
                    id: targetRole._id,
                    name: targetRole.name,
                    slug: targetRole.slug,
                    permissions: [...targetRole.permissions],
                    isSystem: Boolean(targetRole.isSystem)
                }
            };
        })
    );
};

const ALLOWED_USER_STATUSES = new Set(["active", "inactive"]);

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const listUsers = async (req, { page = 1, limit = 20, skip = 0, search = "", status = "" } = {}) => {
    const User = getUserModel(req);
    const Role = getRoleModel(req);

    const filter = {};

    if (typeof status === "string" && status.trim()) {
        const normalizedStatus = status.trim().toLowerCase();
        if (!ALLOWED_USER_STATUSES.has(normalizedStatus)) {
            throw createHttpError(400, "VALIDATION_ERROR", "Invalid user status filter");
        }
        filter.status = normalizedStatus;
    }

    if (typeof search === "string" && search.trim()) {
        const trimmedSearch = search.trim();
        if (trimmedSearch.length > 100) {
            throw createHttpError(400, "VALIDATION_ERROR", "Search query must be 100 characters or fewer");
        }
        const pattern = new RegExp(escapeRegex(trimmedSearch), "i");
        filter.$or = [{ name: pattern }, { email: pattern }];
    }

    const [items, total] = await Promise.all([
        User.find(filter)
            .select("name email role roleId status createdAt updatedAt")
            .sort({ createdAt: 1, name: 1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        User.countDocuments(filter)
    ]);

    const roleIds = [];
    const roleSlugs = [];

    for (const userDoc of items) {
        if (userDoc.roleId && mongoose.Types.ObjectId.isValid(userDoc.roleId)) {
            roleIds.push(userDoc.roleId);
        } else if (isSystemRoleKey(userDoc.role)) {
            roleSlugs.push(userDoc.role.trim().toLowerCase());
        }
    }

    const roleFilters = [];
    if (roleIds.length > 0) {
        roleFilters.push({ _id: { $in: roleIds } });
    }
    if (roleSlugs.length > 0) {
        roleFilters.push({ slug: { $in: [...new Set(roleSlugs)] } });
    }

    const roles = roleFilters.length > 0
        ? await Role.find(roleFilters.length === 1 ? roleFilters[0] : { $or: roleFilters })
            .select("name slug isSystem status")
            .lean()
        : [];

    const roleById = new Map(roles.map((r) => [String(r._id), r]));
    const roleBySlug = new Map(roles.map((r) => [r.slug, r]));

    const users = items.map((doc) => {
        const matchedRole = doc.roleId
            ? roleById.get(String(doc.roleId)) || null
            : isSystemRoleKey(doc.role)
                ? roleBySlug.get(doc.role.trim().toLowerCase()) || null
                : null;

        return {
            id: doc._id,
            name: doc.name,
            email: doc.email,
            status: doc.status,
            roleId: matchedRole?._id || doc.roleId || null,
            roleName: matchedRole?.name || null,
            roleSlug: matchedRole?.slug || (isSystemRoleKey(doc.role) ? doc.role.trim().toLowerCase() : null),
            roleStatus: matchedRole?.status || null,
            legacyRole: doc.role,
            createdAt: doc.createdAt || null,
            updatedAt: doc.updatedAt || null
        };
    });

    return {
        users,
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total / limit))
        }
    };
};

module.exports = {
    listUsers,
    getUserRole,
    assignUserRole
};
