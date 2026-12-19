
const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 100
        },

        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            maxlength: 254,
            match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        },

        passwordHash: {
            type: String,
            required: true,
            select: false
        },

        // Legacy role field retained for Week 2
        // authentication compatibility.
        role: {
            type: String,
            enum: ["admin", "manager", "viewer"],
            default: "viewer",
            required: true
        },

        // Dynamic RBAC role reference introduced
        // in Week 3.
        roleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Role",
            default: null
        },

        status: {
            type: String,
            enum: ["active", "inactive"],
            default: "active",
            required: true
        }
    },
    {
        timestamps: true,
        collection: "users"
    }
);

// Unique email within each tenant database.
userSchema.index(
    { email: 1 },
    { unique: true }
);

// Supports role assignment lookups.
userSchema.index(
    { roleId: 1 }
);

module.exports = userSchema;
