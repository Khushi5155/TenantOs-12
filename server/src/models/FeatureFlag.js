
const mongoose = require("mongoose");

const {
    FEATURE_KEYS
} = require("../constants/featureFlags");

const featureFlagSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            required: true,
            enum: FEATURE_KEYS,
            immutable: true
        },

        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 100
        },

        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        enabled: {
            type: Boolean,
            required: true,
            default: false,

            set: function (value) {
                if (typeof value !== "boolean") {
                    throw new mongoose.Error.CastError(
                        "Boolean",
                        value,
                        "enabled"
                    );
                }

                return value;
            }
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        }
    },
    {
        timestamps: true,
        collection: "featureflags"
    }
);

featureFlagSchema.index(
    { key: 1 },
    { unique: true }
);

module.exports = featureFlagSchema;

