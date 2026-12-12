
const { verifyAccessToken } = require("../utils/token");

const authMiddleware = (req, res, next) => {
    try {
        const authHeader = req.get("Authorization");

        if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
            return res.status(401).json({
                success: false,
                code: "AUTH_TOKEN_MISSING",
                message: "Authentication token is required"
            });
        }

        const token = authHeader.replace(/^Bearer\s+/i, "").trim();

        if (!token) {
            return res.status(401).json({
                success: false,
                code: "AUTH_TOKEN_MISSING",
                message: "Authentication token is required"
            });
        }

        const decoded = verifyAccessToken(token);

        if (!decoded.sub || !decoded.tenantId) {
            return res.status(401).json({
                success: false,
                code: "INVALID_TOKEN",
                message: "Invalid authentication token"
            });
        }

        if (
            !req.tenant ||
            String(req.tenant.tenantId) !== String(decoded.tenantId)
        ) {
            return res.status(403).json({
                success: false,
                code: "TENANT_MISMATCH",
                message: "Token does not belong to this tenant"
            });
        }

        req.user = {
            userId: decoded.sub,
            tenantId: decoded.tenantId,
            role: decoded.role
        };

        next();
    } catch (error) {
        if (
            error.name === "JsonWebTokenError" ||
            error.name === "TokenExpiredError" ||
            error.name === "NotBeforeError"
        ) {
            return res.status(401).json({
                success: false,
                code: "INVALID_TOKEN",
                message: "Invalid or expired authentication token"
            });
        }

        next(error);
    }
};

module.exports = authMiddleware;
