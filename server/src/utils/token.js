
const jwt = require("jsonwebtoken");
const env = require("../config/env");

const generateAccessToken = (user) => {
    if (!env.JWT_ACCESS_SECRET) {
        throw new Error("JWT_ACCESS_SECRET is not configured");
    }

    const userId = user?.id || user?._id;

    if (!user || !userId || !user.tenantId) {
        throw new Error("User ID and tenant ID are required");
    }

    return jwt.sign(
        {
            tenantId: String(user.tenantId),
            role: user.role
        },
        env.JWT_ACCESS_SECRET,
        {
            subject: String(userId),
            expiresIn: env.JWT_ACCESS_EXPIRES_IN,
            issuer: "tenantos",
            algorithm: "HS256"
        }
    );
};

const verifyAccessToken = (token) => {
    if (!env.JWT_ACCESS_SECRET) {
        throw new Error("JWT_ACCESS_SECRET is not configured");
    }

    return jwt.verify(token, env.JWT_ACCESS_SECRET, {
        issuer: "tenantos",
        algorithms: ["HS256"]
    });
};

module.exports = {
    generateAccessToken,
    verifyAccessToken
};
