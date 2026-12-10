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
            req.tenant.tenantId,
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
const getCurrentUser = (req, res) => {
    return res.status(200).json({
        success: true,
        message: "Authenticated user",
        data: {
            user: {
                id: req.user.userId,
                tenantId: req.user.tenantId,
                role: req.user.role
            }
        }
    });
};

module.exports = { login, getCurrentUser };
