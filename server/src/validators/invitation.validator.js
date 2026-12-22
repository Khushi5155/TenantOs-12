const { parseObjectId } = require("./role.validator");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_EXPIRY_HOURS = 72;
const MAX_EXPIRY_HOURS = 168;

const createValidationError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const normalizeEmail = (value) => {
    if (typeof value !== "string") {
        return "";
    }
    return value.trim().toLowerCase();
};

const validateCreateInvitationPayload = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Request payload must be an object");
    }

    const email = normalizeEmail(body.email);
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        throw createValidationError(400, "VALIDATION_ERROR", "A valid email address is required");
    }

    const roleId = parseObjectId(
        body.roleId,
        "INVALID_ROLE_REFERENCE",
        "Valid tenant role identifier is required"
    );

    let expiresInHours = DEFAULT_EXPIRY_HOURS;
    if (body.expiresInHours !== undefined) {
        const parsed = Number(body.expiresInHours);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_EXPIRY_HOURS) {
            throw createValidationError(
                400,
                "VALIDATION_ERROR",
                `Invitation expiry must be an integer between 1 and ${MAX_EXPIRY_HOURS} hours`
            );
        }
        expiresInHours = parsed;
    }

    return {
        email,
        roleId,
        expiresInHours
    };
};

const validateAcceptInvitationPayload = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Request payload must be an object");
    }

    const { token, email, name, password } = body;

    if (typeof token !== "string" || token.trim().length < 32) {
        throw createValidationError(400, "INVITATION_INVALID_TOKEN", "Invalid invitation token");
    }

    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail || normalizedEmail.length > 254 || !EMAIL_PATTERN.test(normalizedEmail)) {
        throw createValidationError(400, "VALIDATION_ERROR", "A valid email address is required");
    }

    if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
        throw createValidationError(400, "VALIDATION_ERROR", "Name must be between 2 and 100 characters");
    }

    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
        throw createValidationError(
            400,
            "VALIDATION_ERROR",
            "Password must be between 8 and 128 characters"
        );
    }

    return {
        token: token.trim(),
        email: normalizedEmail,
        name: name.trim(),
        password
    };
};

module.exports = {
    validateCreateInvitationPayload,
    validateAcceptInvitationPayload
};
