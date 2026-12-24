const { comparePassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");
const { getTenantModel } = require("../utils/tenantContext");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const validateActiveTenant = (req, res) => {
    if (
        !req.tenant ||
        typeof req.tenant !== "object" ||
        typeof req.tenant.tenantId !== "string" ||
        !req.tenant.tenantId.trim()
    ) {
        res.status(400).json({
            success: false,
            code: "TENANT_CONTEXT_MISSING",
            message: "Tenant context is required"
        });
        return null;
    }

    if (req.tenant.status !== "active") {
        res.status(403).json({
            success: false,
            code: "TENANT_INACTIVE",
            message: "This organization is currently unavailable"
        });
        return null;
    }

    return req.tenant.tenantId.trim();
};

const login = async (req, res, next) => {
    try {
        const resolvedTenantId = validateActiveTenant(req, res);
        if (!resolvedTenantId) {
            return;
        }

        const { email, password } = req.body || {};

        if (
            typeof email !== "string" ||
            typeof password !== "string" ||
            !EMAIL_PATTERN.test(email.trim()) ||
            !password
        ) {
            return res.status(400).json({
                success: false,
                code: "VALIDATION_ERROR",
                message: "Valid email and password are required"
            });
        }

        if (!req.tenantConnection) {
            return res.status(503).json({
                success: false,
                code: "TENANT_DB_CONTEXT_MISSING",
                message: "Tenant database context is required"
            });
        }

        // Resolve the User model strictly from the tenant database context.
        const User = getTenantModel(req, "User", UserSchema);

        // Find user only inside the resolved tenant database.
        const user = await User.findOne({
            email: email.trim().toLowerCase()
        }).select("+passwordHash");

        if (!user) {
            return res.status(401).json({
                success: false,
                code: "INVALID_CREDENTIALS",
                message: "Invalid email or password"
            });
        }

        if (user.status !== "active") {
            return res.status(403).json({
                success: false,
                code: "USER_INACTIVE",
                message: "This account is inactive"
            });
        }

        const passwordMatches = await comparePassword(
            password,
            user.passwordHash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                success: false,
                code: "INVALID_CREDENTIALS",
                message: "Invalid email or password"
            });
        }

        const accessToken = generateAccessToken({
            id: user._id,
            tenantId: resolvedTenantId,
            role: user.role
        });

        return res.status(200).json({
            success: true,
            message: "Login successful",
            data: {
                user: {
                    id: user._id,
                    name: user.name,
                    email: user.email,
                    role: user.role
                },
                accessToken
            }
        });
    } catch (error) {
        next(error);
    }
};

const resolveCurrentUserRole = async ({ Role, user }) => {
    if (user.roleId) {
        return Role.findOne({
            _id: user.roleId,
            status: "active"
        }).select("name slug permissions");
    }

    if (!isSystemRoleKey(user.role)) {
        return null;
    }

    return Role.findOne({
        slug: user.role.trim().toLowerCase(),
        status: "active"
    }).select("name slug permissions");
};

const getCurrentUser = async (req, res, next) => {
    try {
        const resolvedTenantId = validateActiveTenant(req, res);
        if (!resolvedTenantId) {
            return;
        }

        if (
            !req.user ||
            typeof req.user !== "object" ||
            typeof req.user.userId !== "string" ||
            !req.user.userId.trim() ||
            typeof req.user.tenantId !== "string" ||
            !req.user.tenantId.trim()
        ) {
            return res.status(401).json({
                success: false,
                code: "AUTHENTICATION_REQUIRED",
                message: "Authentication is required"
            });
        }

        if (req.user.tenantId.trim() !== resolvedTenantId) {
            return res.status(403).json({
                success: false,
                code: "TENANT_MISMATCH",
                message: "Token does not belong to this tenant"
            });
        }

        if (!req.tenantConnection) {
            return res.status(503).json({
                success: false,
                code: "TENANT_DB_CONTEXT_MISSING",
                message: "Tenant database context is required"
            });
        }

        const User = getTenantModel(req, "User", UserSchema);
        const Role = getTenantModel(req, "Role", RoleSchema);

        const user = await User.findById(req.user.userId.trim())
            .select("name email role roleId status");

        if (!user || user.status !== "active") {
            return res.status(401).json({
                success: false,
                code: "USER_NOT_FOUND",
                message: "User account is unavailable"
            });
        }

        const assignedRole = await resolveCurrentUserRole({ Role, user });

        return res.status(200).json({
            success: true,
            message: "Authenticated user",
            data: {
                user: {
                    id: user._id,
                    name: user.name,
                    email: user.email,
                    role: assignedRole?.slug || user.role,
                    roleId: assignedRole?._id || user.roleId || null,
                    roleName: assignedRole?.name || null,
                    permissions: assignedRole?.permissions || [],
                    tenantId: resolvedTenantId
                }
            }
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    login,
    getCurrentUser,
    resolveCurrentUserRole
};
