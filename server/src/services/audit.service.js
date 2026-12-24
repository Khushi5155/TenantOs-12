const mongoose = require("mongoose");
const { getAuditLogModel } = require("../utils/rbacModels");
const { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } = require("../models/AuditLog");

const ALLOWED_DETAIL_KEYS = new Set([
    "roleName",
    "roleSlug",
    "previousPermissions",
    "newPermissions",
    "changedPermissions",
    "previousRoleId",
    "newRoleId",
    "featureKey",
    "enabled",
    "previousEnabled",
    "newEnabled",
    "invitationRoleId",
    "invitedEmail"
]);

const VALID_ACTIONS = new Set(AUDIT_ACTIONS);
const VALID_TARGET_TYPES = new Set(AUDIT_TARGET_TYPES);

const createAuditError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const normalizeObjectIdString = (value) => {
    if (value instanceof mongoose.Types.ObjectId) {
        return value.toString();
    }
    if (typeof value === "string" && mongoose.Types.ObjectId.isValid(value.trim())) {
        return value.trim();
    }
    return null;
};

const sanitizeAuditDetails = (rawDetails) => {
    if (rawDetails === undefined || rawDetails === null) {
        return {};
    }

    if (typeof rawDetails !== "object" || Array.isArray(rawDetails)) {
        throw createAuditError(400, "VALIDATION_ERROR", "Audit details must be a structured object");
    }

    const sanitized = {};

    for (const [key, value] of Object.entries(rawDetails)) {
        if (!ALLOWED_DETAIL_KEYS.has(key) || value === undefined) {
            continue;
        }

        if (Array.isArray(value)) {
            sanitized[key] = value.map((item) => String(item));
            continue;
        }

        if (value instanceof mongoose.Types.ObjectId) {
            sanitized[key] = value;
            continue;
        }

        sanitized[key] = value;
    }

    return sanitized;
};

const resolveVerifiedActorId = (req, fallbackActorId) => {
    // Authenticated requests always use verified req.user; ignore client-provided actor overrides.
    const verifiedUserId = normalizeObjectIdString(req?.user?.userId || req?.user?.id || req?.user?._id);
    if (verifiedUserId) {
        return verifiedUserId;
    }

    // Unauthenticated self-service flows (e.g. invitation acceptance) pass the newly verified user ID.
    const systemActorId = normalizeObjectIdString(fallbackActorId);
    if (systemActorId) {
        return systemActorId;
    }

    throw createAuditError(401, "UNAUTHORIZED", "Verified actor identity is required for audit logging");
};

/**
 * Append an immutable audit record strictly inside the resolved tenant database.
 * Fails closed: errors propagate so caller transactions or compensating rollbacks abort cleanly.
 */
const recordAudit = async ({
    req,
    actorId = null,
    action,
    targetType,
    targetId,
    details = {},
    session = null
} = {}) => {
    if (!VALID_ACTIONS.has(action)) {
        throw createAuditError(400, "VALIDATION_ERROR", `Unsupported audit action: ${action}`);
    }

    if (!VALID_TARGET_TYPES.has(targetType)) {
        throw createAuditError(400, "VALIDATION_ERROR", `Unsupported audit targetType: ${targetType}`);
    }

    const normalizedTargetId = normalizeObjectIdString(targetId);
    if (!normalizedTargetId) {
        throw createAuditError(400, "VALIDATION_ERROR", "Valid targetId is required for audit logging");
    }

    const verifiedActorId = resolveVerifiedActorId(req, actorId);
    const sanitizedDetails = sanitizeAuditDetails(details);
    const AuditLog = getAuditLogModel(req);

    const createOptions = session ? { session } : {};
    const created = await AuditLog.create(
        [
            {
                actorId: verifiedActorId,
                action,
                targetType,
                targetId: normalizedTargetId,
                details: sanitizedDetails
            }
        ],
        createOptions
    );

    const record = Array.isArray(created) ? created[0] : created;
    return record?.toObject ? record.toObject() : record;
};

module.exports = {
    recordAudit,
    sanitizeAuditDetails
};
