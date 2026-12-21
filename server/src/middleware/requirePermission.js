const { isValidPermission } = require("../constants/permissions");
const { isValidFeatureKey } = require("../constants/features");
const { assertTenantDatabaseContext } = require("../utils/tenantContext");
const { hasPermission } = require("../services/permission.service");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

/**
 * Express middleware enforcing dynamic, database-backed tenant RBAC authorization.
 * Expected route order:
 * tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission(key) -> controller
 */
const requirePermission = (permission, options = {}) => {
    return async (req, res, next) => {
        try {
            if (!isValidPermission(permission)) {
                return next(
                    createHttpError(
                        500,
                        "INVALID_PERMISSION_CONFIGURATION",
                        "Invalid permission configured on route"
                    )
                );
            }

            if (options.featureKey !== undefined && !isValidFeatureKey(options.featureKey)) {
                return next(
                    createHttpError(
                        500,
                        "INVALID_PERMISSION_CONFIGURATION",
                        "Invalid feature key configured on route"
                    )
                );
            }

            if (
                !req.user ||
                typeof req.user !== "object" ||
                typeof req.user.userId !== "string" ||
                !req.user.userId.trim()
            ) {
                return next(
                    createHttpError(
                        401,
                        "UNAUTHORIZED",
                        "Authentication required"
                    )
                );
            }

            assertTenantDatabaseContext(req);

            const decision = await hasPermission({
                user: req.user,
                tenant: req.tenant,
                tenantConnection: req.tenantConnection,
                permission,
                featureKey: options.featureKey
            });

            if (decision.allowed) {
                req.authorization = Object.freeze({
                    permission,
                    roleId: decision.roleId,
                    roleSlug: decision.roleSlug,
                    featureKey: decision.featureKey
                });
                return next();
            }

            if (
                decision.reason === "AUTHENTICATION_REQUIRED" ||
                decision.reason === "USER_NOT_FOUND"
            ) {
                return next(
                    createHttpError(
                        401,
                        "UNAUTHORIZED",
                        "Authentication required"
                    )
                );
            }

            if (decision.reason === "FEATURE_DISABLED") {
                return next(
                    createHttpError(
                        403,
                        "FEATURE_DISABLED",
                        "This feature is currently unavailable"
                    )
                );
            }

            return next(
                createHttpError(
                    403,
                    "FORBIDDEN",
                    "You do not have permission to perform this action"
                )
            );
        } catch (error) {
            return next(error);
        }
    };
};

module.exports = {
    requirePermission
};
