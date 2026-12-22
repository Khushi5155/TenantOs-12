const { lockRoleForMutation } = require("../utils/roleMutationLock");
const mongoose = require("mongoose");

const {
    getRoleModel,
    getUserModel,
    getInvitationModel,
    getAuditLogModel
} = require("../utils/tenantModels");

const { normalizeRoleSlug } = require("../models/Role");
const { validatePermissionArray } = require("../constants/permissions");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");

const sendError = (error, next) => {
    if (error.code === 11000) {
        error.statusCode = 409;
        error.code = "ROLE_ALREADY_EXISTS";
        error.message = "A role with this name or slug already exists";
    } else if (error instanceof mongoose.Error.ValidationError) {
        error.statusCode = 400;
        error.code = "ROLE_VALIDATION_ERROR";
    }

    next(error);
};

const validateId = (id) => mongoose.Types.ObjectId.isValid(id);

const writeAuditLog = async (
    req,
    action,
    role,
    details = {},
    session
) => {
    const AuditLog = getAuditLogModel(req);

    await AuditLog.create(
        [{
            actorId: req.user.userId,
            action,
            targetType: "Role",
            targetId: role._id.toString(),
            details
        }],
        { session }
    );
};

const withTenantTransaction = async (req, callback) => {
    const connection = req.tenantConnection;

    if (
        !connection ||
        connection.readyState !== 1 ||
        typeof connection.startSession !== "function"
    ) {
        const error = new Error("Tenant database transaction is unavailable");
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
};


// GET /api/roles
const listRoles = async (req, res, next) => {
    try {
        const Role = getRoleModel(req);

        const parsePaginationValue = (value, fallback, maximum) => {
            if (value === undefined) return fallback;

            if (
                typeof value !== "string" ||
                !/^[1-9]\d*$/.test(value)
            ) {
                return null;
            }

            const parsed = Number(value);

            if (!Number.isSafeInteger(parsed) || parsed > maximum) {
                return null;
            }

            return parsed;
        };

        const page = parsePaginationValue(req.query.page, 1, 1000000);
        const limit = parsePaginationValue(req.query.limit, 20, 100);

        if (page === null || limit === null) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PAGINATION",
                message: "Page must be between 1 and 1000000, and limit between 1 and 100"
            });
        }

        const filter = {};

        if (req.query.status !== undefined) {
            if (!["active", "inactive"].includes(req.query.status)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ROLE_STATUS",
                    message: "Status must be active or inactive"
                });
            }

            filter.status = req.query.status;
        }

        const [roles, total] = await Promise.all([
            Role.find(filter)
                .select("name slug description permissions isSystem isDefault status createdAt updatedAt")
                .sort({ name: 1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),

            Role.countDocuments(filter)
        ]);

        return res.status(200).json({
            success: true,
            data: {
                roles,
                pagination: {
                    page,
                    limit,
                    total,
                    pages: Math.ceil(total / limit)
                }
            }
        });
    } catch (error) {
        sendError(error, next);
    }
};

// GET /api/roles/:id
const getRole = async (req, res, next) => {
    try {
        if (!validateId(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_ID",
                message: "Invalid role identifier"
            });
        }

        const Role = getRoleModel(req);
        const role = await Role.findById(req.params.id).lean();

        if (!role) {
            return res.status(404).json({
                success: false,
                code: "ROLE_NOT_FOUND",
                message: "Role not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: { role }
        });
    } catch (error) {
        sendError(error, next);
    }
};

// POST /api/roles
const createRole = async (req, res, next) => {
    try {
        const body = req.body || {};

        if (
            typeof body !== "object" ||
            Array.isArray(body)
        ) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_BODY",
                message: "Request body must be an object"
            });
        }

        const allowedFields = ["name", "slug", "description", "permissions"];
        const unknownFields = Object.keys(body).filter(
            (key) => !allowedFields.includes(key)
        );

        if (unknownFields.length) {
            return res.status(400).json({
                success: false,
                code: "UNKNOWN_ROLE_FIELDS",
                message: "Request contains unsupported role fields"
            });
        }

        const { name, slug, description, permissions } = body;

        if (description !== undefined && typeof description !== "string") {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_DESCRIPTION",
                message: "Description must be a string"
            });
        }

        if (typeof name !== "string" || name.trim().length < 2) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_NAME",
                message: "Role name must contain at least 2 characters"
            });
        }

        const normalizedSlug = normalizeRoleSlug(
            typeof slug === "string" && slug.trim() ? slug : name
        );

        if (normalizedSlug.length < 2 || normalizedSlug.length > 64) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_SLUG",
                message: "A valid role slug is required"
            });
        }

        if (
            isSystemRoleKey(name) ||
            isSystemRoleKey(normalizedSlug)
        ) {
            return res.status(409).json({
                success: false,
                code: "RESERVED_ROLE_NAME",
                message: "System role names and slugs are reserved"
            });
        }

        const validation = validatePermissionArray(permissions, {
            allowEmpty: false,
            allowDuplicates: false
        });

        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_PERMISSIONS",
                message: validation.error,
                invalidKeys: validation.invalidKeys
            });
        }

        const Role = getRoleModel(req);

        const role = await withTenantTransaction(req, async (session) => {
            const [createdRole] = await Role.create(
                [{
                    name: name.trim(),
                    slug: normalizedSlug,
                    description: typeof description === "string"
                        ? description.trim()
                        : "",
                    permissions: validation.permissions,
                    isSystem: false,
                    isDefault: false,
                    status: "active",
                    createdBy: req.user.userId,
                    updatedBy: req.user.userId
                }],
                { session }
            );

            await writeAuditLog(
                req,
                "ROLE_CREATED",
                createdRole,
                {},
                session
            );

            return createdRole;
        });

        return res.status(201).json({
            success: true,
            message: "Role created successfully",
            data: { role }
        });
    } catch (error) {
        sendError(error, next);
    }
};

// PATCH /api/roles/:id
const updateRole = async (req, res, next) => {
    try {
        if (!validateId(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_ID",
                message: "Invalid role identifier"
            });
        }

        const body = req.body === undefined ? {} : req.body;

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_BODY",
                message: "Request body must be an object"
            });
        }

        const allowedFields = [
            "name", "slug", "description", "permissions", "status"
        ];

        if (Object.keys(body).some(key => !allowedFields.includes(key))) {
            return res.status(400).json({
                success: false,
                code: "UNKNOWN_ROLE_FIELDS",
                message: "Request contains unsupported role fields"
            });
        }

        if (body.name !== undefined &&
            (typeof body.name !== "string" || body.name.trim().length < 2)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_NAME",
                message: "Role name must contain at least 2 characters"
            });
        }

        if (body.name !== undefined && isSystemRoleKey(body.name)) {
            return res.status(409).json({
                success: false,
                code: "RESERVED_ROLE_NAME",
                message: "System role names are reserved"
            });
        }

        let normalizedSlug;
        if (body.slug !== undefined) {
            if (typeof body.slug !== "string") {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ROLE_SLUG",
                    message: "Role slug must be a string"
                });
            }

            normalizedSlug = normalizeRoleSlug(body.slug);

            if (normalizedSlug.length < 2 ||
                normalizedSlug.length > 64 ||
                isSystemRoleKey(normalizedSlug)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ROLE_SLUG",
                    message: "Invalid or reserved role slug"
                });
            }
        }

        if (body.description !== undefined &&
            typeof body.description !== "string") {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_DESCRIPTION",
                message: "Description must be a string"
            });
        }

        let validatedPermissions;
        if (body.permissions !== undefined) {
            const validation = validatePermissionArray(body.permissions, {
                allowEmpty: false,
                allowDuplicates: false
            });

            if (!validation.valid) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ROLE_PERMISSIONS",
                    message: validation.error,
                    invalidKeys: validation.invalidKeys
                });
            }

            validatedPermissions = validation.permissions;
        }

        if (body.status !== undefined &&
            !["active", "inactive"].includes(body.status)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_STATUS",
                message: "Status must be active or inactive"
            });
        }

        const Role = getRoleModel(req);

        const result = await withTenantTransaction(req, async (session) => {
            const existing = await Role.findById(req.params.id).session(session);

            if (!existing) {
                return { error: {
                    status: 404,
                    code: "ROLE_NOT_FOUND",
                    message: "Role not found"
                }};
            }

            if (existing.isSystem === true || existing.isDefault === true) {
                return { error: {
                    status: 403,
                    code: "SYSTEM_ROLE_PROTECTED",
                    message: "System roles cannot be modified"
                }};
            }

            const role = await lockRoleForMutation(
                Role,
                existing._id,
                session
            );

            if (!role) {
                return { error: {
                    status: 404,
                    code: "ROLE_NOT_FOUND",
                    message: "Role not found"
                }};
            }

            const previousPermissions = [...role.permissions];

            if (body.name !== undefined) role.name = body.name.trim();
            if (normalizedSlug !== undefined) role.slug = normalizedSlug;
            if (body.description !== undefined) {
                role.description = body.description.trim();
            }
            if (validatedPermissions !== undefined) {
                role.permissions = validatedPermissions;
            }
            if (body.status !== undefined) role.status = body.status;

            role.updatedBy = req.user.userId;

            const changedPermissions = [
                ...new Set([
                    ...previousPermissions.filter(
                        item => !role.permissions.includes(item)
                    ),
                    ...role.permissions.filter(
                        item => !previousPermissions.includes(item)
                    )
                ])
            ];

            await role.save({ session });

            await writeAuditLog(
                req,
                "ROLE_UPDATED",
                role,
                changedPermissions.length ? { changedPermissions } : {},
                session
            );

            return { role };
        });

        if (result.error) {
            return res.status(result.error.status).json({
                success: false,
                code: result.error.code,
                message: result.error.message
            });
        }

        return res.status(200).json({
            success: true,
            message: "Role updated successfully",
            data: { role: result.role }
        });
    } catch (error) {
        sendError(error, next);
    }
};

// DELETE /api/roles/:id
const deleteRole = async (req, res, next) => {
    try {
        if (!validateId(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE_ID",
                message: "Invalid role identifier"
            });
        }

        const Role = getRoleModel(req);
        const User = getUserModel(req);
        const Invitation = getInvitationModel(req);

        const result = await withTenantTransaction(req, async (session) => {
            const existing = await Role.findById(req.params.id).session(session);

            if (!existing) {
                return { error: {
                    status: 404,
                    code: "ROLE_NOT_FOUND",
                    message: "Role not found"
                }};
            }

            if (existing.isSystem === true || existing.isDefault === true) {
                return { error: {
                    status: 403,
                    code: "SYSTEM_ROLE_PROTECTED",
                    message: "System roles cannot be deleted"
                }};
            }

            // Acquire the shared role write before checking references.
            const role = await lockRoleForMutation(
                Role,
                existing._id,
                session
            );

            if (!role) {
                return { error: {
                    status: 404,
                    code: "ROLE_NOT_FOUND",
                    message: "Role not found"
                }};
            }

            const [assignedUsers, pendingInvitations] = await Promise.all([
                User.countDocuments({ roleId: role._id }).session(session),
                Invitation.countDocuments({
                    roleId: role._id,
                    status: "pending"
                }).session(session)
            ]);

            if (assignedUsers > 0 || pendingInvitations > 0) {
                const error = new Error(
                    "Role cannot be deleted while users or pending invitations reference it"
                );
                error.statusCode = 409;
                error.code = "ROLE_IN_USE";
                error.data = { assignedUsers, pendingInvitations };
                throw error;
            }

            const roleSnapshot = {
                _id: role._id,
                name: role.name,
                slug: role.slug
            };

            await role.deleteOne({ session });

            await writeAuditLog(
                req,
                "ROLE_DELETED",
                roleSnapshot,
                {},
                session
            );

            return { deleted: true };
        });

        if (result.error) {
            return res.status(result.error.status).json({
                success: false,
                code: result.error.code,
                message: result.error.message,
                ...(result.error.data ? { data: result.error.data } : {})
            });
        }

        return res.status(200).json({
            success: true,
            message: "Role deleted successfully"
        });
    } catch (error) {
        if (error.code === "ROLE_IN_USE") {
            return res.status(409).json({
                success: false,
                code: error.code,
                message: error.message,
                data: error.data
            });
        }

        sendError(error, next);
    }
};


// DELETE /api/roles/:id
module.exports = {
    listRoles,
    getRole,
    createRole,
    updateRole,
    deleteRole
};
