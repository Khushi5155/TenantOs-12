const mongoose = require("mongoose");

const {
    getUserModel,
    getRoleModel,
    getAuditLogModel
} = require("../utils/tenantModels");

const { lockRoleForMutation } = require("../utils/roleMutationLock");

async function withTransaction(req, callback) {
    const connection = req.tenantConnection;

    if (!connection || connection.readyState !== 1) {
        const error = new Error("Tenant transaction unavailable");
        error.statusCode = 503;
        error.code = "TENANT_TRANSACTION_UNAVAILABLE";
        throw error;
    }

    const session = await connection.startSession();

    try {
        let result;
        await session.withTransaction(async () => {
            result = await callback(session);
        });
        return result;
    } finally {
        await session.endSession();
    }
}

// PATCH /api/users/:id/role
const assignUserRole = async (req, res) => {
    try {
        const { id } = req.params;
        const { roleId } = req.body || {};

        if (!mongoose.Types.ObjectId.isValid(id) ||
            typeof roleId !== "string" ||
            !mongoose.Types.ObjectId.isValid(roleId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_ASSIGNMENT",
                message: "Valid user ID and roleId are required"
            });
        }

        const User = getUserModel(req);
        const Role = getRoleModel(req);
        const AuditLog = getAuditLogModel(req);

        const result = await withTransaction(req, async (session) => {
            const user = await User.findById(id).session(session);

            if (!user) return { error: "USER_NOT_FOUND" };

            if (user.status !== "active") {
                return { error: "USER_INACTIVE" };
            }

            const role = await lockRoleForMutation(Role, roleId, session);

            if (!role || role.status !== "active") {
                return { error: "ROLE_NOT_FOUND" };
            }

            const previousRoleId = user.roleId
                ? user.roleId.toString()
                : null;

            user.roleId = role._id;

            const legacyRoles = ["admin", "manager", "viewer"];
            if (legacyRoles.includes(role.slug)) {
                user.role = role.slug;
            } else {
                user.role = "viewer";
            }

            await user.save({ session });

            await AuditLog.create([{
                actorId: req.user.userId,
                action: "USER_ROLE_CHANGED",
                targetType: "User",
                targetId: user._id.toString(),
                details: {
                    previousRoleId,
                    newRoleId: role._id.toString()
                }
            }], { session });

            return { user, role };
        });

        if (result.error) {
            const status = result.error === "USER_NOT_FOUND" ||
                result.error === "ROLE_NOT_FOUND" ? 404 : 409;

            return res.status(status).json({
                success: false,
                code: result.error,
                message: result.error === "USER_NOT_FOUND"
                    ? "User not found in this tenant"
                    : result.error === "ROLE_NOT_FOUND"
                        ? "Active role not found in this tenant"
                        : "Inactive users cannot be assigned a role"
            });
        }

        return res.status(200).json({
            success: true,
            message: "User role assigned successfully",
            data: {
                user: {
                    id: result.user._id,
                    email: result.user.email,
                    role: result.user.role,
                    roleId: result.user.roleId
                },
                assignedRole: {
                    id: result.role._id,
                    name: result.role.name,
                    slug: result.role.slug
                }
            }
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            code: error.code || "USER_ROLE_ASSIGNMENT_FAILED",
            message: error.statusCode
                ? error.message
                : "Unable to assign user role"
        });
    }
};


// PATCH /api/users/:id/deactivate
const deactivateUser = async (req, res) => {
    try {
        const { id } = req.params;

        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USER_ID",
                message: "Valid user ID is required"
            });
        }

        if (String(req.user.userId) === String(id)) {
            return res.status(409).json({
                success: false,
                code: "SELF_DEACTIVATION_NOT_ALLOWED",
                message: "You cannot deactivate your own account"
            });
        }

        const User = getUserModel(req);
        const Role = getRoleModel(req);
        const AuditLog = getAuditLogModel(req);

        const result = await withTransaction(req, async (session) => {
            const user = await User.findById(id).session(session);

            if (!user) return { error: "USER_NOT_FOUND" };
            if (user.status !== "active") return { error: "USER_INACTIVE" };

            // Resolve and lock the tenant's Admin role before counting admins.
            const adminRole = await Role.findOne({ slug: "admin" }).session(session);

            const isAdmin = user.role === "admin" ||
                (adminRole && user.roleId &&
                    String(user.roleId) === String(adminRole._id));

            if (isAdmin) {
                if (!adminRole || adminRole.status !== "active") {
                    return { error: "ADMIN_ROLE_UNAVAILABLE" };
                }

                const lockedAdminRole = await lockRoleForMutation(
                    Role,
                    adminRole._id,
                    session
                );

                if (!lockedAdminRole) {
                    return { error: "ADMIN_ROLE_UNAVAILABLE" };
                }

                const remainingAdmins = await User.countDocuments({
                    status: "active",
                    _id: { $ne: user._id },
                    $or: [
                        { role: "admin" },
                        { roleId: adminRole._id }
                    ]
                }).session(session);

                if (remainingAdmins < 1) {
                    return { error: "LAST_ACTIVE_ADMIN" };
                }
            }

            user.status = "inactive";
            await user.save({ session });

            await AuditLog.create([{
                actorId: req.user.userId,
                action: "USER_DEACTIVATED",
                targetType: "User",
                targetId: user._id.toString()
            }], { session });

            return { user };
        });

        if (result.error) {
            const status = result.error === "USER_NOT_FOUND" ? 404 : 409;

            const messages = {
                USER_NOT_FOUND: "User not found in this tenant",
                USER_INACTIVE: "User is already inactive",
                ADMIN_ROLE_UNAVAILABLE: "The tenant Admin role is unavailable",
                LAST_ACTIVE_ADMIN: "The last active Admin cannot be deactivated"
            };

            return res.status(status).json({
                success: false,
                code: result.error,
                message: messages[result.error]
            });
        }

        return res.status(200).json({
            success: true,
            message: "User deactivated successfully",
            data: {
                user: {
                    id: result.user._id,
                    email: result.user.email,
                    status: result.user.status
                }
            }
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            code: error.code || "USER_DEACTIVATION_FAILED",
            message: error.statusCode
                ? error.message
                : "Unable to deactivate user"
        });
    }
};

module.exports = { assignUserRole, deactivateUser };
