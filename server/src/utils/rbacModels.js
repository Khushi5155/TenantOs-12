
const {
    getTenantModel
} = require("./tenantContext");

const UserSchema = require("../models/User");
const RoleSchema = require("../models/Role");
const InvitationSchema = require("../models/Invitation");
const FeatureFlagSchema = require("../models/FeatureFlag");
const AuditLogSchema = require("../models/AuditLog");

const getRBACModels = (req) => {
    return {
        User: getTenantModel(
            req,
            "User",
            UserSchema
        ),

        Role: getTenantModel(
            req,
            "Role",
            RoleSchema
        ),

        Invitation: getTenantModel(
            req,
            "Invitation",
            InvitationSchema
        ),

        FeatureFlag: getTenantModel(
            req,
            "FeatureFlag",
            FeatureFlagSchema
        ),

        AuditLog: getTenantModel(
            req,
            "AuditLog",
            AuditLogSchema
        )
    };
};

module.exports = {
    getRBACModels
};
