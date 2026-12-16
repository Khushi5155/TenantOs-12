const env = require("../config/env");
const { comparePassword } = require("../utils/password");
const { generateAccessToken } = require("../utils/token");

const createTestUserStore = require("../fixtures/testUsers");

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

        if (env.NODE_ENV !== "test" || !process.env.TEST_USER_PASSWORD) {
            return res.status(503).json({
                success: false,
                code: "AUTH_NOT_CONFIGURED",
                message: "Tenant authentication is not configured yet"
            });
        }

        const store = await getTestUserStore();

        const user = await store.findUser(
            resolvedTenantId,
            email
        );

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
const getCurrentUser = (req, res) => {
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

    const resolvedTenantId = req.tenant.tenantId.trim();
    const userTenantId = req.user.tenantId.trim();

    if (userTenantId !== resolvedTenantId) {
        return res.status(403).json({
            success: false,
            code: "TENANT_MISMATCH",
            message: "Token does not belong to this tenant"
        });
    }

    return res.status(200).json({
        success: true,
        message: "Authenticated user",
        data: {
            user: {
                id: req.user.userId.trim(),
                tenantId: userTenantId,
                role: req.user.role
            }
        }
    });
};

module.exports = { login, getCurrentUser };
