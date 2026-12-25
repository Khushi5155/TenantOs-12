
const mongoose = require("mongoose");

const {
    validatePermissions
} = require("../constants/permissions");

const {
    FEATURE_KEYS
} = require("../constants/featureFlags");

const AUDIT_ACTIONS = Object.freeze([
    "ROLE_CREATED",
    "ROLE_UPDATED",
    "ROLE_DELETED",
    "USER_INVITED",
    "USER_ROLE_ASSIGNED",
    "USER_ROLE_CHANGED",
    "USER_DEACTIVATED",
    "FEATURE_FLAG_ENABLED",
    "FEATURE_FLAG_DISABLED",
    "PERMISSIONS_UPDATED",
    "INVITATION_ACCEPTED",
    "INVITATION_REVOKED"
]);

const auditDetailsSchema = new mongoose.Schema(
    {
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

        previousEnabled: {
            type: Boolean,
            default: undefined
        },

        newEnabled: {
            type: Boolean,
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
            enum: [
                "Role",
                "User",
                "Invitation",
                "FeatureFlag"
            ],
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

auditLogSchema.index(
    { createdAt: -1 }
);

auditLogSchema.index(
    { actorId: 1, createdAt: -1 }
);

auditLogSchema.index(
    { targetType: 1, targetId: 1, createdAt: -1 }
);

module.exports = auditLogSchema;
