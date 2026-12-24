const mongoose = require("mongoose");
const { isValidFeatureKey } = require("../constants/features");

const INVALID_BOOLEAN_MARKER = Symbol("invalid_boolean");

const featureFlagSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            validate: {
                validator: isValidFeatureKey,
                message: "Feature key must exist in the centralized feature catalogue"
            }
        },

        name: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 100
        },

        description: {
            type: String,
            trim: true,
            maxlength: 300,
            default: ""
        },

        enabled: {
            type: Boolean,
            default: false,
            required: true,
            set: (value) =>
                value === undefined || typeof value === "boolean"
                    ? value
                    : INVALID_BOOLEAN_MARKER
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        }
    },
    {
        timestamps: true,
        collection: "feature_flags"
    }
);

// Unique feature key per tenant database.
featureFlagSchema.index({ key: 1 }, { unique: true });

// Export schema only; register exclusively on req.tenantConnection via getTenantModel().
module.exports = featureFlagSchema;
