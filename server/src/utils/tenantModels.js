const mongoose = require("mongoose");
const { getTenantModel } = require("./tenantContext");
const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const InvitationSchema = require("../models/Invitation");
const FeatureFlagSchema = require("../models/FeatureFlag");
const AuditLogSchema = require("../models/AuditLog");

const TENANT_MODEL_NAMES = Object.freeze({
    USER: "User",
    ROLE: "Role",
    INVITATION: "Invitation",
    FEATURE_FLAG: "FeatureFlag",
    AUDIT_LOG: "AuditLog"
});

const createModelError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const getUserModel = (req) => {
    return getTenantModel(req, TENANT_MODEL_NAMES.USER, UserSchema);
};

const getRoleModel = (req) => {
    return getTenantModel(req, TENANT_MODEL_NAMES.ROLE, RoleSchema);
};

const getInvitationModel = (req) => {
    return getTenantModel(req, TENANT_MODEL_NAMES.INVITATION, InvitationSchema);
};

const getFeatureFlagModel = (req) => {
    return getTenantModel(req, TENANT_MODEL_NAMES.FEATURE_FLAG, FeatureFlagSchema);
};

const getAuditLogModel = (req) => {
    return getTenantModel(req, TENANT_MODEL_NAMES.AUDIT_LOG, AuditLogSchema);
};

const getTenantRbacModels = (req) => {
    return {
        User: getUserModel(req),
        Role: getRoleModel(req),
        Invitation: getInvitationModel(req),
        FeatureFlag: getFeatureFlagModel(req),
        AuditLog: getAuditLogModel(req)
    };
};

/**
 * Verify that roleId is a valid ObjectId and resolves to an active Role
 * inside the current tenant's isolated database connection.
 */
const assertRoleBelongsToTenant = async (req, roleId) => {
    if (!roleId || !mongoose.Types.ObjectId.isValid(roleId)) {
        throw createModelError(
            400,
            "INVALID_ROLE_REFERENCE",
            "Valid tenant role identifier is required"
        );
    }

    const Role = getRoleModel(req);
    const role = await Role.findById(roleId).lean();

    if (!role || role.status !== "active") {
        throw createModelError(
            404,
            "ROLE_NOT_FOUND",
            "Role not found in this tenant workspace"
        );
    }

    return role;
};

module.exports = {
    TENANT_MODEL_NAMES,
    getUserModel,
    getRoleModel,
    getInvitationModel,
    getFeatureFlagModel,
    getAuditLogModel,
    getTenantRbacModels,
    assertRoleBelongsToTenant
};
