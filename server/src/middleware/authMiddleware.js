
const { verifyAccessToken } = require("../utils/token");

const authMiddleware = (req, res, next) => {
    delete req.user;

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

        if (
            !decoded ||
            typeof decoded !== "object" ||
            Array.isArray(decoded) ||
            typeof decoded.sub !== "string" ||
            !decoded.sub.trim() ||
            typeof decoded.tenantId !== "string" ||
            !decoded.tenantId.trim()
        ) {
            return res.status(401).json({
                success: false,
                code: "INVALID_TOKEN",
                message: "Invalid authentication token"
            });
        }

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

        const tokenTenantId = decoded.tenantId.trim();
        const resolvedTenantId = req.tenant.tenantId.trim();

        if (resolvedTenantId !== tokenTenantId) {
            return res.status(403).json({
                success: false,
                code: "TENANT_MISMATCH",
                message: "Token does not belong to this tenant"
            });
        }

        req.user = Object.freeze({
            userId: decoded.sub.trim(),
            tenantId: tokenTenantId,
            role: decoded.role
        });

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
