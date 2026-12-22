
const env = require("../config/env");
const { comparePassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");
const { getTenantConnection } = require("../config/tenantConnectionManager");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const createTestUserStore = require("../fixtures/testUsers");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let testUserStore;
let cachedPassword;

const getTestUserStore = async () => {
    const password = process.env.TEST_USER_PASSWORD;

    if (!testUserStore || cachedPassword !== password) {
        testUserStore = await createTestUserStore();
        cachedPassword = password;
    }

    return testUserStore;
};

const login = async (req, res, next) => {
    try {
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

        if (!req.tenant || !req.tenant.tenantId) {
            return res.status(400).json({
                success: false,
                code: "TENANT_CONTEXT_MISSING",
                message: "Tenant context is required"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();
        let user;

        if (env.NODE_ENV === "test") {
            if (!process.env.TEST_USER_PASSWORD) {
                return res.status(503).json({
                    success: false,
                    code: "AUTH_NOT_CONFIGURED",
                    message: "Test authentication is not configured"
                });
            }

            const store = await getTestUserStore();

            user = await store.findUser(
                req.tenant.tenantId,
                normalizedEmail
            );
        } else {
            const connection = await getTenantConnection(req.tenant);

            const User = connection.models.User ||
                connection.model("User", UserSchema);

            user = await User.findOne({
                email: normalizedEmail
            }).select("+passwordHash");
        }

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
            tenantId: req.tenant.tenantId,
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

const getCurrentUser = async (req, res) => {
    try {
        const tenantId = req.user?.tenantId;
        const userId = req.user?.userId;

        if (!tenantId || !userId || tenantId !== req.tenant?.tenantId) {
            return res.status(403).json({
                success: false,
                code: "TENANT_MISMATCH",
                message: "Invalid tenant context"
            });
        }

        let user;
        let assignedRole = null;

        if (process.env.NODE_ENV === "test") {
            const testUserStore = await getTestUserStore();

            user = await testUserStore.findUserById(
                tenantId,
                userId
            );
        } else {
            const tenantConnection = await getTenantConnection(req.tenant);

            const User = tenantConnection.models.User ||
                tenantConnection.model("User", UserSchema);

            const Role = tenantConnection.models.Role ||
                tenantConnection.model("Role", RoleSchema);

            user = await User.findById(userId)
                .select("name email role roleId status");

            if (user) {
                assignedRole = await resolveCurrentUserRole({
                    Role,
                    user
                });
            }
        }

        if (!user || user.status !== "active") {
            return res.status(401).json({
                success: false,
                code: "USER_NOT_FOUND",
                message: "User not found or inactive"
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
                    role: assignedRole?.slug || user.role,
                    roleId: assignedRole?._id || user.roleId || null,
                    roleName: assignedRole?.name || null,
                    permissions: assignedRole?.permissions || [],
                    tenantId
                }
            }
        });
    } catch (error) {
        console.error("Get current user failed:", error.message);

        return res.status(500).json({
            success: false,
            code: "AUTH_USER_FETCH_FAILED",
            message: "Unable to fetch authenticated user"
        });
    }
};

module.exports = {
    login,
    getCurrentUser,
    resolveCurrentUserRole
};
