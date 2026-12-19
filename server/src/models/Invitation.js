
const mongoose = require("mongoose");

const INVITATION_STATUSES = Object.freeze([
    "pending",
    "accepted",
    "expired",
    "revoked"
]);

const invitationSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            maxlength: 254,
            match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        },

        roleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Role",
            required: true
        },

        tokenHash: {
            type: String,
            required: true,
            select: false,
            match: /^[a-f0-9]{64}$/
        },

        status: {
            type: String,
            enum: INVITATION_STATUSES,
            default: "pending",
            required: true
        },

        expiresAt: {
            type: Date,
            required: true
        },

        invitedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true
        },

        acceptedAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true,
        collection: "invitations"
    }
);

// Unique hashed invitation token.
invitationSchema.index(
    { tokenHash: 1 },
    { unique: true }
);

// Supports tenant invitation lookup.
invitationSchema.index(
    { email: 1, status: 1 }
);

// Supports expiration processing.
invitationSchema.index(
    { status: 1, expiresAt: 1 }
);

invitationSchema.index(
    { roleId: 1 }
);

module.exports = invitationSchema;
