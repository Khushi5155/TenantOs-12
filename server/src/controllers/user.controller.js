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

module.exports = { assignUserRole };
