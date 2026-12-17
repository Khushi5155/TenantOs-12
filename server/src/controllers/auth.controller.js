const { comparePassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");
const UserSchema = require("../models/User");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const login = async (req, res, next) => {
    try {
        if (
            !req.tenant ||
            typeof req.tenant !== "object" ||
            typeof req.tenant.tenantId !== "string" ||
            !req.tenant.tenantId.trim()
        ) {
            return res.status(400).json({
                success: false,
                code: "TENANT_CONTEXT_MISSING",
                message: "Tenant context is required"
            });
        }

        if (req.tenant.status !== "active") {
            return res.status(403).json({
                success: false,
                code: "TENANT_INACTIVE",
                message: "This organization is currently unavailable"
            });
        }

        const resolvedTenantId = req.tenant.tenantId.trim();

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
                code: "TENANT_DATABASE_UNAVAILABLE",
                message: "Tenant database is unavailable"
            });
        }

        // Get the User model from the current tenant database.
        const User = req.tenantConnection.models.User ||
            req.tenantConnection.model("User", UserSchema);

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

const getCurrentUser = async (req, res, next) => {
    try {
        const User = req.tenantConnection.models.User ||
            req.tenantConnection.model("User", UserSchema);

        const user = await User.findById(req.user.userId)
            .select("name email role status");

        if (!user || user.status !== "active") {
            return res.status(401).json({
                success: false,
                code: "USER_NOT_FOUND",
                message: "User account is unavailable"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Authenticated user",
            data: {
                user: {
                    id: user._id,
                    name: user.name,
                    email: user.email,
                    role: user.role,
                    tenantId: req.user.tenantId
                }
            }
        });

    } catch (error) {
        next(error);
    }
};

module.exports = {
    login,
    getCurrentUser
};