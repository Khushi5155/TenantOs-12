const mongoose = require("mongoose");
const { validatePermissionArray } = require("../constants/permissions");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const normalizeRoleSlug = (value) => {
    if (typeof value !== "string") {
        return "";
    }

    return value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
};

const roleSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 64
        },

        slug: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            minlength: 2,
            maxlength: 64,
            match: SLUG_PATTERN
        },

        description: {
            type: String,
            trim: true,
            maxlength: 256,
            default: ""
        },

        permissions: {
            type: [String],
            required: true,
            default: undefined,
            castNonArrays: false,
            validate: {
                validator(value) {
                    const result = validatePermissionArray(value, {
                        allowEmpty: false,
                        allowDuplicates: false
                    });
                    return result.valid;
                },
                message: "Permissions must be a non-empty array of unique, valid permission keys"
            }
        },

        isSystem: {
            type: Boolean,
            default: false,
            required: true
        },

        isDefault: {
            type: Boolean,
            default: false,
            required: true
        },

        activityVersion: {
            type: Number,
            default: 0,
            min: 0,
            required: true
        },

        status: {
            type: String,
            enum: ["active", "inactive"],
            default: "active",
            required: true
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

roleSchema.pre("validate", function () {
    if (!this.slug && typeof this.name === "string") {
        this.slug = normalizeRoleSlug(this.name);
    } else if (typeof this.slug === "string") {
        this.slug = this.slug.trim().toLowerCase();
    }

    const reservedNameMatch = isSystemRoleKey(this.name);
    const reservedSlugMatch = isSystemRoleKey(this.slug);

    if (!this.isSystem && (reservedNameMatch || reservedSlugMatch)) {
        this.invalidate(
            reservedSlugMatch ? "slug" : "name",
            "Custom roles cannot use reserved system role names or slugs"
        );
    }

    if (this.isSystem && !reservedSlugMatch) {
        this.invalidate(
            "isSystem",
            "Only predefined system roles may set isSystem to true"
        );
    }
});

// Unique role name and slug per tenant database.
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

roleSchema.index(
    { slug: 1 },
    { unique: true }
);

// Export schema only; register exclusively on req.tenantConnection via getTenantModel().
module.exports = roleSchema;
module.exports.normalizeRoleSlug = normalizeRoleSlug;
