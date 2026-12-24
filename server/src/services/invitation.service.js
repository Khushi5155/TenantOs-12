const crypto = require("node:crypto");
const {
    getInvitationModel,
    getUserModel,
    assertRoleBelongsToTenant
} = require("../utils/tenantModels");
const { runWithTenantTransaction } = require("../utils/tenantTransaction");
const { hashInvitationToken } = require("../models/Invitation");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");
const { hashPassword } = require("../utils/password");
const {
    resolveActorAuthorityContext,
    assertPermissionSubsetAuthority
} = require("./rbacAuthority.service");
const { recordAudit } = require("./audit.service");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const SAFE_ORIGIN_PATTERN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

const buildManualSharePayload = (req, { rawToken, email, expiresAt }) => {
    const acceptPath = `/invitations/accept?token=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(email)}`;
    const requestOrigin = typeof req?.get === "function" ? req.get("origin") : null;
    const cleanOrigin =
        typeof requestOrigin === "string" && SAFE_ORIGIN_PATTERN.test(requestOrigin.trim())
            ? requestOrigin.trim().replace(/\/+$/, "")
            : null;

    return {
        enabled: true,
        deliveryMethod: "manual_link",
        token: rawToken,
        acceptPath,
        invitationUrl: cleanOrigin ? `${cleanOrigin}${acceptPath}` : null,
        expiresAt,
        singleUseNotice:
            "Email delivery is not configured. Copy and share this invitation link securely with the invitee; it will not be shown again."
    };
};

const serializeInvitation = (doc) => ({
    id: doc._id,
    email: doc.email,
    roleId: doc.roleId,
    status: doc.status,
    expiresAt: doc.expiresAt,
    invitedBy: doc.invitedBy,
    acceptedAt: doc.acceptedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null
});

const listInvitations = async (req, { page = 1, limit = 20, skip = 0 } = {}) => {
    const Invitation = getInvitationModel(req);
    const [items, total] = await Promise.all([
        Invitation.find({})
            .select("email roleId status expiresAt invitedBy acceptedAt createdAt updatedAt")
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        Invitation.countDocuments({})
    ]);

    return {
        invitations: items.map(serializeInvitation),
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total / limit))
        }
    };
};

const createInvitation = async (req, { email, roleId, expiresInHours }) => {
    const { actorUserId, actorEmail, actorPermissionSet } = await resolveActorAuthorityContext(req);

    if (actorEmail && email === actorEmail) {
        throw createHttpError(
            403,
            "SELF_ROLE_CHANGE_FORBIDDEN",
            "You cannot invite yourself into another role"
        );
    }

    const targetRole = await assertRoleBelongsToTenant(req, roleId);
    assertPermissionSubsetAuthority(actorPermissionSet, targetRole.permissions);

    const User = getUserModel(req);
    const Invitation = getInvitationModel(req);

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};

        const existingUser = await User.findOne({ email }, null, sessionOpt).lean();
        if (existingUser) {
            throw createHttpError(
                409,
                "USER_ALREADY_EXISTS",
                "An account with this email already exists in this workspace"
            );
        }

        const now = new Date();
        const existingPending = await Invitation.findOne({ email, status: "pending" }, null, sessionOpt);
        if (existingPending) {
            if (existingPending.expiresAt instanceof Date && existingPending.expiresAt.getTime() > now.getTime()) {
                throw createHttpError(
                    409,
                    "INVITATION_ALREADY_EXISTS",
                    "A pending invitation already exists for this email"
                );
            }

            await Invitation.findByIdAndUpdate(
                existingPending._id,
                { $set: { status: "expired" } },
                sessionOpt
            );
        }

        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = hashInvitationToken(rawToken);
        const expiresAt = new Date(now.getTime() + expiresInHours * 60 * 60 * 1000);

        let createdPlain;
        try {
            const docs = await Invitation.create(
                [
                    {
                        email,
                        roleId: targetRole._id,
                        tokenHash,
                        expiresAt,
                        status: "pending",
                        invitedBy: actorUserId
                    }
                ],
                sessionOpt
            );
            const created = Array.isArray(docs) ? docs[0] : docs;
            createdPlain = created.toObject ? created.toObject() : created;
        } catch (error) {
            if (error && error.code === 11000) {
                throw createHttpError(
                    409,
                    "INVITATION_ALREADY_EXISTS",
                    "A pending invitation already exists for this email"
                );
            }
            throw error;
        }

        try {
            await recordAudit({
                req,
                action: "USER_INVITED",
                targetType: "Invitation",
                targetId: createdPlain._id,
                details: {
                    invitationRoleId: targetRole._id,
                    invitedEmail: email
                },
                session
            });
        } catch (auditError) {
            if (!session && Invitation.findByIdAndDelete) {
                try {
                    await Invitation.findByIdAndDelete(createdPlain._id);
                } catch {}
            }
            throw auditError;
        }

        return {
            invitation: serializeInvitation(createdPlain),
            manualShare: buildManualSharePayload(req, {
                rawToken,
                email,
                expiresAt: createdPlain.expiresAt
            }),
            emailDelivery: {
                sent: false,
                implemented: false,
                status: "NOT_IMPLEMENTED",
                message: "Invitation persisted in tenant database; email delivery service is not implemented. Share the one-time invitation link manually."
            }
        };
    });
};

const acceptInvitation = async (req, { token, email, name, password }) => {
    let tokenHash;
    try {
        tokenHash = hashInvitationToken(token);
    } catch {
        throw createHttpError(400, "INVITATION_INVALID_TOKEN", "Invalid invitation token");
    }

    const Invitation = getInvitationModel(req);
    const User = getUserModel(req);

    const existingInvite = await Invitation.findOne({ tokenHash })
        .select("+tokenHash email roleId status expiresAt acceptedAt")
        .lean();

    if (!existingInvite) {
        throw createHttpError(400, "INVITATION_INVALID_TOKEN", "Invalid invitation token");
    }

    if (existingInvite.email !== email) {
        throw createHttpError(
            403,
            "INVITATION_EMAIL_MISMATCH",
            "Email address does not match this invitation"
        );
    }

    if (existingInvite.status === "accepted") {
        throw createHttpError(
            409,
            "INVITATION_ALREADY_ACCEPTED",
            "Invitation has already been accepted"
        );
    }

    if (existingInvite.status === "revoked") {
        throw createHttpError(409, "INVITATION_REVOKED", "Invitation has been revoked");
    }

    const now = new Date();
    const isExpiredDate =
        !(existingInvite.expiresAt instanceof Date) ||
        existingInvite.expiresAt.getTime() <= now.getTime();

    if (existingInvite.status === "expired" || isExpiredDate) {
        if (existingInvite.status === "pending") {
            await Invitation.findOneAndUpdate(
                { _id: existingInvite._id, status: "pending" },
                { $set: { status: "expired" } }
            );
        }
        throw createHttpError(400, "INVITATION_EXPIRED", "Invitation has expired");
    }

    const targetRole = await assertRoleBelongsToTenant(req, existingInvite.roleId);
    const passwordHash = await hashPassword(password);
    const legacyRoleSlug = isSystemRoleKey(targetRole.slug) ? targetRole.slug : "viewer";

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};

        const existingUser = await User.findOne({ email: existingInvite.email }, null, sessionOpt).lean();
        if (existingUser) {
            throw createHttpError(
                409,
                "USER_ALREADY_EXISTS",
                "An account with this email already exists in this workspace"
            );
        }

        const acceptedInvite = await Invitation.findOneAndUpdate(
            {
                _id: existingInvite._id,
                tokenHash,
                status: "pending",
                expiresAt: { $gt: now }
            },
            {
                $set: {
                    status: "accepted",
                    acceptedAt: now
                }
            },
            {
                new: true,
                ...sessionOpt
            }
        );

        if (!acceptedInvite) {
            const latestInvite = await Invitation.findById(existingInvite._id)
                .select("status expiresAt")
                .lean();
            if (latestInvite?.status === "revoked") {
                throw createHttpError(409, "INVITATION_REVOKED", "Invitation has been revoked");
            }
            if (
                latestInvite?.status === "expired" ||
                !(latestInvite?.expiresAt instanceof Date) ||
                latestInvite.expiresAt.getTime() <= now.getTime()
            ) {
                throw createHttpError(400, "INVITATION_EXPIRED", "Invitation has expired");
            }
            throw createHttpError(
                409,
                "INVITATION_ALREADY_ACCEPTED",
                "Invitation has already been accepted or is no longer valid"
            );
        }

        let createdUser;
        try {
            const docs = await User.create(
                [
                    {
                        name,
                        email: existingInvite.email,
                        passwordHash,
                        role: legacyRoleSlug,
                        roleId: targetRole._id,
                        status: "active"
                    }
                ],
                sessionOpt
            );
            createdUser = Array.isArray(docs) ? docs[0] : docs;
        } catch (error) {
            if (!session) {
                try {
                    await Invitation.findByIdAndUpdate(existingInvite._id, {
                        $set: { status: "pending", acceptedAt: null }
                    });
                } catch {}
            }
            if (error && error.code === 11000) {
                throw createHttpError(
                    409,
                    "USER_ALREADY_EXISTS",
                    "An account with this email already exists in this workspace"
                );
            }
            throw error;
        }

        try {
            await recordAudit({
                req,
                actorId: createdUser._id,
                action: "INVITATION_ACCEPTED",
                targetType: "Invitation",
                targetId: acceptedInvite._id,
                details: {
                    invitationRoleId: targetRole._id,
                    invitedEmail: existingInvite.email
                },
                session
            });
        } catch (auditError) {
            if (!session) {
                try {
                    if (User.findByIdAndDelete) {
                        await User.findByIdAndDelete(createdUser._id);
                    }
                    await Invitation.findByIdAndUpdate(existingInvite._id, {
                        $set: { status: "pending", acceptedAt: null }
                    });
                } catch {}
            }
            throw auditError;
        }

        return {
            user: {
                id: createdUser._id,
                name: createdUser.name,
                email: createdUser.email,
                roleId: createdUser.roleId,
                role: targetRole.slug,
                status: createdUser.status
            },
            invitation: serializeInvitation(
                acceptedInvite.toObject ? acceptedInvite.toObject() : acceptedInvite
            )
        };
    });
};

const revokeInvitation = async (req, invitationId) => {
    const Invitation = getInvitationModel(req);
    const existing = await Invitation.findById(invitationId).lean();

    if (!existing) {
        throw createHttpError(404, "INVITATION_NOT_FOUND", "Invitation not found");
    }

    if (existing.status === "accepted") {
        throw createHttpError(409, "INVITATION_ALREADY_ACCEPTED", "Accepted invitations cannot be revoked");
    }

    if (existing.status === "revoked") {
        throw createHttpError(409, "INVITATION_REVOKED", "Invitation has already been revoked");
    }

    if (
        existing.status === "expired" ||
        !(existing.expiresAt instanceof Date) ||
        existing.expiresAt.getTime() <= Date.now()
    ) {
        throw createHttpError(400, "INVITATION_EXPIRED", "Expired invitations cannot be revoked");
    }

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};

        const revoked = await Invitation.findOneAndUpdate(
            { _id: existing._id, status: "pending" },
            { $set: { status: "revoked" } },
            { new: true, ...sessionOpt }
        ).lean();

        if (!revoked) {
            throw createHttpError(409, "INVITATION_REVOKED", "Invitation is no longer pending");
        }

        try {
            await recordAudit({
                req,
                action: "INVITATION_REVOKED",
                targetType: "Invitation",
                targetId: revoked._id,
                details: {
                    invitationRoleId: existing.roleId,
                    invitedEmail: existing.email
                },
                session
            });
        } catch (auditError) {
            if (!session) {
                try {
                    await Invitation.findByIdAndUpdate(existing._id, {
                        $set: { status: "pending" }
                    });
                } catch {}
            }
            throw auditError;
        }

        return serializeInvitation(revoked);
    });
};

module.exports = {
    listInvitations,
    createInvitation,
    acceptInvitation,
    revokeInvitation
};
