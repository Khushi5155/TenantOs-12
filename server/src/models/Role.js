
const mongoose = require("mongoose");

const {
    validatePermissions
} = require("../constants/permissions");

const roleSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 50
        },

        slug: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            minlength: 2,
            maxlength: 50,
            match: /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/
        },

        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        permissions: {
            type: [String],
            default: [],
            castNonArrays: false,

            set: function (permissions) {
                if (!Array.isArray(permissions)) {
                    return permissions;
                }

                return [...new Set(permissions)];
            },

            validate: {
                validator: function (permissions) {
                    return (
                        validatePermissions(permissions) &&
                        new Set(permissions).size === permissions.length
                    );
                },
                message: "Role contains invalid or duplicate permissions"
            }
        },

        isSystem: {
            type: Boolean,
            default: false,
            immutable: true
        },

        isDefault: {
            type: Boolean,
            default: false,
            immutable: true
        },

        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },

        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        }
    },
    {
        timestamps: true,
        collection: "roles"
    }
);

// Unique role name, including case-insensitive uniqueness.
roleSchema.index(
    { name: 1 },
    {
        unique: true,
        collation: {
            locale: "en",
            strength: 2
        }
    }
);

// Unique slug within each tenant database.
roleSchema.index(
    { slug: 1 },
    { unique: true }
);

module.exports = roleSchema;
