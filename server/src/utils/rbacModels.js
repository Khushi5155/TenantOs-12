
const {
    getTenantModel
} = require("./tenantContext");

const {
    getTenantRbacModels
} = require("./tenantModels");

const AuditLogSchema =
    require("../models/AuditLog");

const getAuditLogModel = (req) => {
    return getTenantModel(
        req,
        "AuditLog",
        AuditLogSchema
    );
};

const getRBACModels = (req) => {
    return {
        ...getTenantRbacModels(req),
        AuditLog: getAuditLogModel(req)
    };
};

module.exports = {
    getRBACModels,
    getAuditLogModel
};
