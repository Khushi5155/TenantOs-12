const {
    getRoleModel,
    getUserModel,
    getInvitationModel
} = require("../utils/tenantModels");
const { runWithTenantTransaction } = require("../utils/tenantTransaction");
const { assertActorHasPermissionAuthority } = require("./rbacAuthority.service");
const { recordAudit } = require("./audit.service");
const { normalizeRoleSlug } = require("../models/Role");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const serializeRole = (doc) => ({
    id: doc._id,
    name: doc.name,
    slug: doc.slug,
    description: doc.description || "",
    permissions: Array.isArray(doc.permissions) ? [...doc.permissions] : [],
    isSystem: Boolean(doc.isSystem),
    isDefault: Boolean(doc.isDefault),
    status: doc.status,
    createdBy: doc.createdBy || null,
    updatedBy: doc.updatedBy || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null
});

const listRoles = async (req, { page = 1, limit = 20, skip = 0 } = {}) => {
    const Role = getRoleModel(req);
    const [items, total] = await Promise.all([
        Role.find({})
            .sort({ isSystem: -1, createdAt: 1, name: 1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        Role.countDocuments({})
    ]);

    return {
        roles: items.map(serializeRole),
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total / limit))
        }
    };
};

const getRoleById = async (req, roleId) => {
    const Role = getRoleModel(req);
    const role = await Role.findById(roleId).lean();

    if (!role) {
        throw createHttpError(404, "ROLE_NOT_FOUND", "Role not found in this tenant workspace");
    }

    return serializeRole(role);
};

const createRole = async (req, payload) => {
    const { actorUserId } = await assertActorHasPermissionAuthority(req, [payload.permissions]);
    const Role = getRoleModel(req);

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};

        const existing = await Role.findOne(
            {
                $or: [
                    { slug: payload.slug },
                    { name: new RegExp(`^${escapeRegex(payload.name)}$`, "i") }
                ]
            },
            null,
            sessionOpt
        ).lean();

        if (existing) {
            throw createHttpError(409, "ROLE_ALREADY_EXISTS", "A role with this name or slug already exists");
        }

        let createdPlain;
        try {
            const docs = await Role.create(
                [
                    {
                        name: payload.name,
                        slug: payload.slug,
                        description: payload.description,
                        permissions: payload.permissions,
                        isSystem: false,
                        isDefault: false,
                        status: "active",
                        createdBy: actorUserId,
                        updatedBy: actorUserId
                    }
                ],
                sessionOpt
            );
            const created = Array.isArray(docs) ? docs[0] : docs;
            createdPlain = created.toObject ? created.toObject() : created;
        } catch (error) {
            if (error && error.code === 11000) {
                throw createHttpError(409, "ROLE_ALREADY_EXISTS", "A role with this name or slug already exists");
            }
            throw error;
        }

        try {
            await recordAudit({
                req,
                action: "ROLE_CREATED",
                targetType: "Role",
                targetId: createdPlain._id,
                details: {
                    roleName: createdPlain.name,
                    roleSlug: createdPlain.slug
                },
                session
            });
        } catch (auditError) {
            if (!session) {
                try {
                    await Role.findByIdAndDelete(createdPlain._id);
                } catch {}
            }
            throw auditError;
        }

        return serializeRole(createdPlain);
    });
};

const updateRole = async (req, roleId, updates) => {
    const Role = getRoleModel(req);
    const existing = await Role.findById(roleId).lean();

    if (!existing) {
        throw createHttpError(404, "ROLE_NOT_FOUND", "Role not found in this tenant workspace");
    }

    if (existing.isSystem) {
        throw createHttpError(
            403,
            "SYSTEM_ROLE_PROTECTED",
            "System roles cannot be modified through custom-role APIs"
        );
    }

    const permissionChecks = [existing.permissions];
    if (updates.permissions) {
        permissionChecks.push(updates.permissions);
    }

    const { actorUserId } = await assertActorHasPermissionAuthority(req, permissionChecks);

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};
        const nextSlug =
            updates.slug !== undefined
                ? updates.slug
                : updates.name !== undefined
                    ? normalizeRoleSlug(updates.name)
                    : existing.slug;
        const nextName = updates.name !== undefined ? updates.name : existing.name;

        if (updates.name !== undefined || updates.slug !== undefined) {
            const duplicate = await Role.findOne(
                {
                    _id: { $ne: existing._id },
                    $or: [
                        { slug: nextSlug },
                        { name: new RegExp(`^${escapeRegex(nextName)}$`, "i") }
                    ]
                },
                null,
                sessionOpt
            ).lean();

            if (duplicate) {
                throw createHttpError(409, "ROLE_ALREADY_EXISTS", "A role with this name or slug already exists");
            }
        }

        const updateSet = {
            ...updates,
            ...(updates.name !== undefined && updates.slug === undefined ? { slug: nextSlug } : {}),
            updatedBy: actorUserId
        };

        let updated;
        try {
            updated = await Role.findByIdAndUpdate(
                existing._id,
                { $set: updateSet },
                { new: true, runValidators: true, ...sessionOpt }
            ).lean();
        } catch (error) {
            if (error && error.code === 11000) {
                throw createHttpError(409, "ROLE_ALREADY_EXISTS", "A role with this name or slug already exists");
            }
            throw error;
        }

        if (!updated) {
            throw createHttpError(404, "ROLE_NOT_FOUND", "Role not found in this tenant workspace");
        }

        const hasMetadataChanges =
            updates.name !== undefined ||
            updates.slug !== undefined ||
            updates.description !== undefined ||
            updates.status !== undefined;

        try {
            if (hasMetadataChanges || !updates.permissions) {
                await recordAudit({
                    req,
                    action: "ROLE_UPDATED",
                    targetType: "Role",
                    targetId: updated._id,
                    details: {
                        roleName: updated.name,
                        roleSlug: updated.slug
                    },
                    session
                });
            }

            if (updates.permissions !== undefined) {
                await recordAudit({
                    req,
                    action: "PERMISSIONS_CHANGED",
                    targetType: "Role",
                    targetId: updated._id,
                    details: {
                        previousPermissions: [...(existing.permissions || [])],
                        newPermissions: [...(updated.permissions || [])]
                    },
                    session
                });
            }
        } catch (auditError) {
            if (!session) {
                try {
                    await Role.findByIdAndUpdate(existing._id, {
                        $set: {
                            name: existing.name,
                            slug: existing.slug,
                            description: existing.description || "",
                            permissions: [...(existing.permissions || [])],
                            status: existing.status,
                            updatedBy: existing.updatedBy || null
                        }
                    }).lean();
                } catch {}
            }
            throw auditError;
        }

        return serializeRole(updated);
    });
};

const deleteRole = async (req, roleId) => {
    const Role = getRoleModel(req);
    const User = getUserModel(req);
    const Invitation = getInvitationModel(req);

    const existing = await Role.findById(roleId).lean();

    if (!existing) {
        throw createHttpError(404, "ROLE_NOT_FOUND", "Role not found in this tenant workspace");
    }

    if (existing.isSystem) {
        throw createHttpError(403, "SYSTEM_ROLE_PROTECTED", "System roles cannot be deleted");
    }

    await assertActorHasPermissionAuthority(req, [existing.permissions]);

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};

        const [assignedUsers, pendingInvitations] = await Promise.all([
            User.countDocuments({ roleId: existing._id }, sessionOpt),
            Invitation.countDocuments({ roleId: existing._id, status: "pending" }, sessionOpt)
        ]);

        if (assignedUsers > 0 || pendingInvitations > 0) {
            throw createHttpError(
                409,
                "ROLE_IN_USE",
                "Role cannot be deleted while assigned to users or pending invitations"
            );
        }

        await Role.findByIdAndDelete(existing._id, sessionOpt);

        try {
            await recordAudit({
                req,
                action: "ROLE_DELETED",
                targetType: "Role",
                targetId: existing._id,
                details: {
                    roleName: existing.name,
                    roleSlug: existing.slug
                },
                session
            });
        } catch (auditError) {
            if (!session) {
                try {
                    await Role.create([{ ...existing }]);
                } catch {}
            }
            throw auditError;
        }

        return {
            deletedRoleId: existing._id
        };
    });
};

module.exports = {
    listRoles,
    getRoleById,
    createRole,
    updateRole,
    deleteRole
};
