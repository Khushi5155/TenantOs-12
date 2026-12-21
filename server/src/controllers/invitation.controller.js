const crypto = require("node:crypto");

const {
    getUserModel,
    getRoleModel,
    getInvitationModel,
    getAuditLogModel
} = require("../utils/tenantModels");

const { hashPassword } = require("../utils/password");
const { lockRoleForMutation } = require("../utils/roleMutationLock");
const { hashInvitationToken } = require("../models/Invitation");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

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

async function writeAudit(
    req,
    session,
    action,
    targetType,
    targetId,
    details = {},
    actorId = req.user?.userId
) {
    const AuditLog = getAuditLogModel(req);

    if (!actorId) {
        throw new Error("Audit actor is required");
    }

    await AuditLog.create([{
        actorId,
        action,
        targetType,
        targetId: targetId.toString(),
        details
    }], { session });
}

function respondError(res, error) {
    const status = error.statusCode || (error.code === 11000 ? 409 : 500);

    return res.status(status).json({
        success: false,
        code: error.code === 11000
            ? "INVITATION_ALREADY_EXISTS"
            : error.code || "INVITATION_OPERATION_FAILED",
        message: status >= 500
            ? "Unable to complete invitation operation"
            : error.message
    });
}

// POST /api/invitations
const createInvitation = async (req, res) => {
    try {
        const { email, roleId } = req.body || {};

        if (
            typeof email !== "string" ||
            !EMAIL_PATTERN.test(email.trim()) ||
            typeof roleId !== "string"
        ) {
            return res.status(400).json({
                success: false,
                code: "INVALID_INVITATION_BODY",
                message: "Valid email and roleId are required"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = hashInvitationToken(rawToken);

        const Role = getRoleModel(req);
        const Invitation = getInvitationModel(req);
        const User = getUserModel(req);

        const result = await withTransaction(req, async (session) => {
            const role = await lockRoleForMutation(Role, roleId, session);

            if (!role || role.status !== "active") {
                return { error: "ROLE_NOT_FOUND" };
            }

            const existingUser = await User.findOne({
                email: normalizedEmail
            }).session(session);

            if (existingUser) {
                return { error: "USER_ALREADY_EXISTS" };
            }

            const existingInvitation = await Invitation.findOne({
                email: normalizedEmail,
                status: "pending"
            }).session(session);

            if (existingInvitation) {
                return { error: "INVITATION_ALREADY_PENDING" };
            }

            const [invitation] = await Invitation.create([{
                email: normalizedEmail,
                roleId: role._id,
                tokenHash,
                expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
                status: "pending",
                invitedBy: req.user.userId
            }], { session });

            await writeAudit(
                req,
                session,
                "USER_INVITED",
                "Invitation",
                invitation._id
            );

            return { invitation };
        });

        if (result.error) {
            const conflict = result.error !== "ROLE_NOT_FOUND";
            return res.status(conflict ? (result.error === "ROLE_NOT_FOUND" ? 404 : 409) : 404).json({
                success: false,
                code: result.error,
                message: result.error === "ROLE_NOT_FOUND"
                    ? "Active role not found"
                    : result.error === "USER_ALREADY_EXISTS"
                        ? "A user with this email already exists"
                        : "A pending invitation already exists for this email"
            });
        }

        return res.status(201).json({
            success: true,
            message: "Invitation created. Share the token securely with the invitee.",
            data: {
                invitation: {
                    id: result.invitation._id,
                    email: result.invitation.email,
                    roleId: result.invitation.roleId,
                    expiresAt: result.invitation.expiresAt,
                    status: result.invitation.status
                },
                token: rawToken
            }
        });
    } catch (error) {
        return respondError(res, error);
    }
};

// POST /api/invitations/accept
const acceptInvitation = async (req, res) => {
    try {
        const { token, name, password } = req.body || {};

        if (
            typeof token !== "string" ||
            !TOKEN_PATTERN.test(token) ||
            typeof name !== "string" ||
            name.trim().length < 2 ||
            name.trim().length > 100 ||
            typeof password !== "string" ||
            password.length < 8 ||
            password.length > 128
        ) {
            return res.status(400).json({
                success: false,
                code: "INVALID_INVITATION_ACCEPTANCE",
                message: "A valid invitation token, name and password of at least 8 characters are required"
            });
        }

        const tokenHash = hashInvitationToken(token);
        const passwordHash = await hashPassword(password);

        const Invitation = getInvitationModel(req);
        const Role = getRoleModel(req);
        const User = getUserModel(req);

        const result = await withTransaction(req, async (session) => {
            const invitation = await Invitation.findOne({
                tokenHash,
                status: "pending",
                expiresAt: { $gt: new Date() }
            }).select("+tokenHash").session(session);

            if (!invitation) {
                return { error: "INVITATION_INVALID_OR_EXPIRED" };
            }

            const role = await lockRoleForMutation(
                Role,
                invitation.roleId,
                session
            );

            if (!role || role.status !== "active") {
                return { error: "INVITATION_ROLE_UNAVAILABLE" };
            }

            const existingUser = await User.findOne({
                email: invitation.email
            }).session(session);

            if (existingUser) {
                return { error: "USER_ALREADY_EXISTS" };
            }

            const legacyRoles = ["admin", "manager", "viewer"];
            const legacyRole = legacyRoles.includes(role.slug)
                ? role.slug
                : "viewer";

            const [user] = await User.create([{
                name: name.trim(),
                email: invitation.email,
                passwordHash,
                role: legacyRole,
                roleId: role._id,
                status: "active"
            }], { session });

            invitation.status = "accepted";
            invitation.acceptedAt = new Date();
            await invitation.save({ session });

            await writeAudit(
                req,
                session,
                "INVITATION_ACCEPTED",
                "Invitation",
                invitation._id,
                {},
                invitation.invitedBy
            );

            return { user };
        });

        if (result.error) {
            const status = result.error === "USER_ALREADY_EXISTS" ? 409 : 400;

            return res.status(status).json({
                success: false,
                code: result.error,
                message: result.error === "USER_ALREADY_EXISTS"
                    ? "An account already exists for this invitation email"
                    : result.error === "INVITATION_ROLE_UNAVAILABLE"
                        ? "The invitation role is no longer available"
                        : "Invitation is invalid, expired or already used"
            });
        }

        return res.status(201).json({
            success: true,
            message: "Invitation accepted. You can now log in.",
            data: {
                user: {
                    id: result.user._id,
                    name: result.user.name,
                    email: result.user.email,
                    role: result.user.role,
                    roleId: result.user.roleId
                }
            }
        });
    } catch (error) {
        return respondError(res, error);
    }
};

// PATCH /api/invitations/:id/revoke
const revokeInvitation = async (req, res) => {
    try {
        if (!/^[a-f\d]{24}$/i.test(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_INVITATION_ID",
                message: "Invalid invitation identifier"
            });
        }

        const Invitation = getInvitationModel(req);
        const Role = getRoleModel(req);

        const result = await withTransaction(req, async (session) => {
            const invitation = await Invitation.findById(
                req.params.id
            ).session(session);

            if (!invitation) return { error: "INVITATION_NOT_FOUND" };

            if (invitation.status !== "pending") {
                return { error: "INVITATION_NOT_PENDING" };
            }

            const role = await lockRoleForMutation(
                Role,
                invitation.roleId,
                session
            );

            if (!role) return { error: "INVITATION_ROLE_NOT_FOUND" };

            invitation.status = "revoked";
            await invitation.save({ session });

            await writeAudit(
                req,
                session,
                "INVITATION_REVOKED",
                "Invitation",
                invitation._id
            );

            return { invitation };
        });

        if (result.error) {
            const status = result.error === "INVITATION_NOT_FOUND" ? 404 : 409;

            return res.status(status).json({
                success: false,
                code: result.error,
                message: result.error === "INVITATION_NOT_FOUND"
                    ? "Invitation not found"
                    : "Invitation is not pending or its role is unavailable"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Invitation revoked successfully"
        });
    } catch (error) {
        return respondError(res, error);
    }
};

module.exports = {
    createInvitation,
    acceptInvitation,
    revokeInvitation
};
