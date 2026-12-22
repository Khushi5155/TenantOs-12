
const mongoose = require("mongoose");

const {
    validatePermissions
} = require("../constants/permissions");

const {
    FEATURE_KEYS
} = require("../constants/featureFlags");

const AUDIT_TARGET_TYPES = Object.freeze([
    "Role",
    "User",
    "Invitation",
    "FeatureFlag"
]);

const AUDIT_ACTIONS = Object.freeze([
    "ROLE_CREATED",
    "ROLE_UPDATED",
    "ROLE_DELETED",
    "PERMISSIONS_CHANGED",
    "PERMISSIONS_UPDATED",
    "USER_INVITED",
    "INVITATION_ACCEPTED",
    "INVITATION_REVOKED",
    "USER_ROLE_ASSIGNED",
    "USER_ROLE_CHANGED",
    "FEATURE_ENABLED",
    "FEATURE_DISABLED",
    "FEATURE_FLAG_ENABLED",
    "FEATURE_FLAG_DISABLED"
]);

const auditDetailsSchema = new mongoose.Schema(
    {
        roleName: {
            type: String,
            trim: true,
            maxlength: 64,
            default: undefined
        },

        roleSlug: {
            type: String,
            trim: true,
            maxlength: 64,
            default: undefined
        },

        previousPermissions: {
            type: [String],
            default: undefined,
            validate: {
                validator: validatePermissions,
                message: "Invalid previous audit permission keys"
            }
        },

        newPermissions: {
            type: [String],
            default: undefined,
            validate: {
                validator: validatePermissions,
                message: "Invalid new audit permission keys"
            }
        },

        changedPermissions: {
            type: [String],
            default: undefined,
            validate: {
                validator: validatePermissions,
                message: "Invalid audit permission keys"
            }
        },

        previousRoleId: {
            type: mongoose.Schema.Types.ObjectId,
            default: undefined
        },

        newRoleId: {
            type: mongoose.Schema.Types.ObjectId,
            default: undefined
        },

        featureKey: {
            type: String,
            enum: FEATURE_KEYS,
            default: undefined
        },

        enabled: {
            type: Boolean,
            default: undefined
        },

        previousEnabled: {
            type: Boolean,
            default: undefined
        },

        newEnabled: {
            type: Boolean,
            default: undefined
        },

        invitationRoleId: {
            type: mongoose.Schema.Types.ObjectId,
            default: undefined
        },

        invitedEmail: {
            type: String,
            lowercase: true,
            trim: true,
            maxlength: 254,
            default: undefined
        }
    },
    {
        _id: false,
        strict: "throw"
    }
);

const auditLogSchema = new mongoose.Schema(
    {
        actorId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            immutable: true
        },

        action: {
            type: String,
            enum: AUDIT_ACTIONS,
            required: true,
            immutable: true
        },

        targetType: {
            type: String,
            enum: AUDIT_TARGET_TYPES,
            required: true,
            immutable: true
        },

        targetId: {
            type: String,
            required: true,
            match: /^[a-fA-F0-9]{24}$/,
            immutable: true
        },

        details: {
            type: auditDetailsSchema,
            default: () => ({}),
            immutable: true
        },

        createdAt: {
            type: Date,
            default: Date.now,
            immutable: true
        }
    },
    {
        collection: "auditlogs",
        versionKey: false,
        strict: "throw"
    }
);

// Enforce append-only immutability on audit records.
const rejectAuditMutation = function () {
    const error = new Error("Audit log records are immutable and cannot be modified or deleted");
    error.statusCode = 403;
    error.code = "AUDIT_LOG_IMMUTABLE";
    throw error;
};

for (const hook of [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "replaceOne",
    "findOneAndReplace",
    "deleteOne",
    "deleteMany",
    "findOneAndDelete"
]) {
    auditLogSchema.pre(hook, rejectAuditMutation);
}

auditLogSchema.index(
    { createdAt: -1 }
);

auditLogSchema.index(
    { actorId: 1, createdAt: -1 }
);

auditLogSchema.index(
    { action: 1, createdAt: -1 }
);

auditLogSchema.index(
    { targetType: 1, targetId: 1, createdAt: -1 }
);

module.exports = auditLogSchema;
module.exports.AUDIT_ACTIONS = AUDIT_ACTIONS;
module.exports.AUDIT_TARGET_TYPES = AUDIT_TARGET_TYPES;
