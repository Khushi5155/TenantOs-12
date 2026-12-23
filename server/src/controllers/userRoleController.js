const { parseObjectId, parsePagination } = require("../validators/role.validator");
const userRoleService = require("../services/userRole.service");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const getUsers = async (req, res, next) => {
    try {
        const pagination = parsePagination(req.query);
        const search = typeof req.query?.search === "string" ? req.query.search : "";
        const status = typeof req.query?.status === "string" ? req.query.status : "";

        const data = await userRoleService.listUsers(req, {
            ...pagination,
            search,
            status
        });

        return res.status(200).json({
            success: true,
            message: "Users retrieved successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const getUserRole = async (req, res, next) => {
    try {
        const userId = parseObjectId(
            req.params.id,
            "INVALID_USER_REFERENCE",
            "Valid tenant user identifier is required"
        );
        const data = await userRoleService.getUserRole(req, userId);

        return res.status(200).json({
            success: true,
            message: "User role retrieved successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const assignUserRole = async (req, res, next) => {
    try {
        const userId = parseObjectId(
            req.params.id,
            "INVALID_USER_REFERENCE",
            "Valid tenant user identifier is required"
        );

        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
            throw createHttpError(400, "VALIDATION_ERROR", "Request payload must be an object");
        }

        const keys = Object.keys(req.body);
        if (keys.some((key) => key !== "roleId")) {
            throw createHttpError(400, "VALIDATION_ERROR", "Only roleId is allowed in role assignment");
        }

        const roleId = parseObjectId(
            req.body.roleId,
            "INVALID_ROLE_REFERENCE",
            "Valid tenant role identifier is required"
        );

        const data = await userRoleService.assignUserRole(req, userId, { roleId });

        return res.status(200).json({
            success: true,
            message: "User role updated successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    getUsers,
    getUserRole,
    assignUserRole
};
