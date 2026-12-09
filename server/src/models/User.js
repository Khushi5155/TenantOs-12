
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

        role: {
            type: String,
            enum: ["admin", "manager", "viewer"],
            default: "viewer",
            required: true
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

// Unique email index within each tenant database.
userSchema.index(
    { email: 1 },
    { unique: true }
);

// Export schema for tenant-specific connections.
module.exports = userSchema;
