
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const INVITATION_STATUSES = Object.freeze([
    "pending",
    "accepted",
    "expired",
    "revoked"
]);

const VALID_STATUS_TRANSITIONS = Object.freeze({
    pending: new Set([
        "pending",
        "accepted",
        "expired",
        "revoked"
    ]),
    accepted: new Set(["accepted"]),
    expired: new Set(["expired"]),
    revoked: new Set(["revoked"])
});

const hashInvitationToken = (rawToken) => {
    if (
        typeof rawToken !== "string" ||
        rawToken.trim().length < 32
    ) {
        throw new Error(
            "Invitation token must be a secure non-empty string"
        );
    }

    return crypto
        .createHash("sha256")
        .update(rawToken.trim(), "utf8")
        .digest("hex");
};

const canTransitionInvitationStatus = (
    fromStatus,
    toStatus
) => {
    const allowed =
        VALID_STATUS_TRANSITIONS[fromStatus];

    return Boolean(
        allowed && allowed.has(toStatus)
    );
};

const stripSensitiveFields = (_doc, ret) => {
    delete ret.tokenHash;
    return ret;
};

const invitationSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            maxlength: 254,
            match: EMAIL_PATTERN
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
            match: [
                SHA256_HEX_PATTERN,
                "tokenHash must be a valid 64-character lowercase SHA-256 hex digest"
            ]
        },

        expiresAt: {
            type: Date,
            required: true
        },

        status: {
            type: String,
            enum: INVITATION_STATUSES,
            default: "pending",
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
        timestamps: {
            createdAt: true,
            updatedAt: true
        },

        collection: "invitations",

        toJSON: {
            transform: stripSensitiveFields
        },

        toObject: {
            transform: stripSensitiveFields
        }
    }
);

invitationSchema.pre("validate", function () {
    if (
        !this.isNew &&
        this.isModified("status")
    ) {
        const previousStatus =
            this.$locals?.previousStatus;

        if (
            previousStatus &&
            !canTransitionInvitationStatus(
                previousStatus,
                this.status
            )
        ) {
            this.invalidate(
                "status",
                `Invalid invitation status transition from ${previousStatus} to ${this.status}`
            );
        }
    }

    if (
        this.status === "accepted" &&
        !this.acceptedAt
    ) {
        this.acceptedAt = new Date();
    }

    if (
        this.status !== "accepted" &&
        this.acceptedAt
    ) {
        this.invalidate(
            "acceptedAt",
            "acceptedAt can only be set on accepted invitations"
        );
    }
});

invitationSchema.post("init", function (doc) {
    doc.$locals = doc.$locals || {};
    doc.$locals.previousStatus = doc.status;
});

invitationSchema.methods.isExpired = function (
    now = new Date()
) {
    if (this.status === "expired") {
        return true;
    }

    return (
        !(this.expiresAt instanceof Date) ||
        this.expiresAt.getTime() <= now.getTime()
    );
};

// Tenant-scoped indexes.
// Each index is declared exactly once.

invitationSchema.index(
    { tokenHash: 1 },
    { unique: true }
);

invitationSchema.index({
    email: 1,
    status: 1
});

invitationSchema.index({
    status: 1,
    expiresAt: 1
});

invitationSchema.index({
    roleId: 1
});

invitationSchema.index(
    { email: 1 },
    {
        name: "unique_pending_invitation_email",
        unique: true,
        partialFilterExpression: {
            status: "pending"
        }
    }
);

// Export schema only.
// Register through the tenant-specific connection.

module.exports = invitationSchema;

module.exports.INVITATION_STATUSES =
    INVITATION_STATUSES;

module.exports.hashInvitationToken =
    hashInvitationToken;

module.exports.canTransitionInvitationStatus =
    canTransitionInvitationStatus;
