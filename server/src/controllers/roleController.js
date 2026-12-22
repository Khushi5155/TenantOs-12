const {
    parseObjectId,
    parsePagination,
    validateCreateRolePayload,
    validateUpdateRolePayload
} = require("../validators/role.validator");
const roleService = require("../services/role.service");

const getRoles = async (req, res, next) => {
    try {
        const pagination = parsePagination(req.query);
        const data = await roleService.listRoles(req, pagination);

        return res.status(200).json({
            success: true,
            message: "Roles retrieved successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const getRole = async (req, res, next) => {
    try {
        const roleId = parseObjectId(req.params.id, "INVALID_ROLE_REFERENCE", "Valid role identifier is required");
        const role = await roleService.getRoleById(req, roleId);

        return res.status(200).json({
            success: true,
            message: "Role retrieved successfully",
            data: { role }
        });
    } catch (error) {
        return next(error);
    }
};

const createRole = async (req, res, next) => {
    try {
        const payload = validateCreateRolePayload(req.body);
        const role = await roleService.createRole(req, payload);

        return res.status(201).json({
            success: true,
            message: "Role created successfully",
            data: { role }
        });
    } catch (error) {
        return next(error);
    }
};

const updateRole = async (req, res, next) => {
    try {
        const roleId = parseObjectId(req.params.id, "INVALID_ROLE_REFERENCE", "Valid role identifier is required");
        const updates = validateUpdateRolePayload(req.body);
        const role = await roleService.updateRole(req, roleId, updates);

        return res.status(200).json({
            success: true,
            message: "Role updated successfully",
            data: { role }
        });
    } catch (error) {
        return next(error);
    }
};

const deleteRole = async (req, res, next) => {
    try {
        const roleId = parseObjectId(req.params.id, "INVALID_ROLE_REFERENCE", "Valid role identifier is required");
        const data = await roleService.deleteRole(req, roleId);

        return res.status(200).json({
            success: true,
            message: "Role deleted successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    getRoles,
    getRole,
    createRole,
    updateRole,
    deleteRole
};
