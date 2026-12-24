const mongoose = require("mongoose");
const { assertValidPermissions } = require("../constants/permissions");
const { isSystemRoleKey } = require("../constants/defaultRolePermissions");
const { normalizeRoleSlug } = require("../models/Role");

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DECIMAL_INT_PATTERN = /^\d+$/;
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_PAGE = 10000;
const MAX_LIMIT = 100;
const ALLOWED_ROLE_STATUSES = new Set(["active", "inactive"]);
const PROTECTED_ROLE_FIELDS = new Set([
    "isSystem",
    "isDefault",
    "createdBy",
    "updatedBy",
    "createdAt",
    "updatedAt",
    "_id",
    "id",
    "tenantId",
    "databaseName"
]);

const createValidationError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const parseObjectId = (value, code = "VALIDATION_ERROR", message = "Invalid identifier") => {
    if (typeof value !== "string" || !mongoose.Types.ObjectId.isValid(value.trim())) {
        throw createValidationError(400, code, message);
    }
    return value.trim();
};

const parsePositiveScalarInteger = (value, defaultValue, maxValue) => {
    if (value === undefined) {
        return defaultValue;
    }

    let parsed;

    if (typeof value === "number") {
        parsed = value;
    } else if (typeof value === "string") {
        const trimmed = value.trim();
        if (!DECIMAL_INT_PATTERN.test(trimmed)) {
            throw createValidationError(400, "VALIDATION_ERROR", "Invalid pagination parameters");
        }
        parsed = Number(trimmed);
    } else {
        throw createValidationError(400, "VALIDATION_ERROR", "Invalid pagination parameters");
    }

    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxValue) {
        throw createValidationError(400, "VALIDATION_ERROR", "Invalid pagination parameters");
    }

    return parsed;
};

const parsePagination = (query = {}) => {
    if (query === null || typeof query !== "object" || Array.isArray(query)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Invalid pagination parameters");
    }

    const page = parsePositiveScalarInteger(query.page, DEFAULT_PAGE, MAX_PAGE);
    const limit = parsePositiveScalarInteger(query.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const skip = (page - 1) * limit;

    if (!Number.isSafeInteger(skip) || skip < 0) {
        throw createValidationError(400, "VALIDATION_ERROR", "Invalid pagination parameters");
    }

    return {
        page,
        limit,
        skip
    };
};

const assertNoProtectedRoleFields = (body) => {
    for (const key of Object.keys(body)) {
        if (PROTECTED_ROLE_FIELDS.has(key)) {
            throw createValidationError(
                403,
                "SYSTEM_ROLE_PROTECTED",
                "Protected role metadata cannot be modified directly"
            );
        }
    }
};

const validateCreateRolePayload = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Request payload must be an object");
    }

    assertNoProtectedRoleFields(body);

    const { name, slug, description, permissions } = body;

    if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 64) {
        throw createValidationError(400, "VALIDATION_ERROR", "Role name must be between 2 and 64 characters");
    }

    const trimmedName = name.trim();
    const normalizedSlug =
        slug !== undefined
            ? typeof slug === "string"
                ? normalizeRoleSlug(slug)
                : ""
            : normalizeRoleSlug(trimmedName);

    if (!normalizedSlug || normalizedSlug.length < 2 || normalizedSlug.length > 64 || !SLUG_PATTERN.test(normalizedSlug)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Role slug format is invalid");
    }

    if (isSystemRoleKey(trimmedName) || isSystemRoleKey(normalizedSlug)) {
        throw createValidationError(
            403,
            "SYSTEM_ROLE_PROTECTED",
            "Custom roles cannot impersonate system roles"
        );
    }

    let trimmedDescription = "";
    if (description !== undefined) {
        if (typeof description !== "string" || description.trim().length > 256) {
            throw createValidationError(400, "VALIDATION_ERROR", "Description must be 256 characters or less");
        }
        trimmedDescription = description.trim();
    }

    const validatedPermissions = assertValidPermissions(permissions, {
        allowEmpty: false,
        allowDuplicates: false
    });

    return {
        name: trimmedName,
        slug: normalizedSlug,
        description: trimmedDescription,
        permissions: [...validatedPermissions]
    };
};

const validateUpdateRolePayload = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createValidationError(400, "VALIDATION_ERROR", "Request payload must be an object");
    }

    assertNoProtectedRoleFields(body);

    const allowedKeys = new Set(["name", "slug", "description", "permissions", "status"]);
    for (const key of Object.keys(body)) {
        if (!allowedKeys.has(key)) {
            throw createValidationError(400, "VALIDATION_ERROR", `Unsupported role field: ${key}`);
        }
    }

    const updates = {};

    if (body.name !== undefined) {
        if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 64) {
            throw createValidationError(400, "VALIDATION_ERROR", "Role name must be between 2 and 64 characters");
        }
        const trimmedName = body.name.trim();
        if (isSystemRoleKey(trimmedName)) {
            throw createValidationError(403, "SYSTEM_ROLE_PROTECTED", "Custom roles cannot use system role names");
        }
        updates.name = trimmedName;
    }

    if (body.slug !== undefined) {
        if (typeof body.slug !== "string") {
            throw createValidationError(400, "VALIDATION_ERROR", "Role slug must be a string");
        }
        const normalizedSlug = normalizeRoleSlug(body.slug);
        if (!normalizedSlug || normalizedSlug.length < 2 || normalizedSlug.length > 64 || !SLUG_PATTERN.test(normalizedSlug)) {
            throw createValidationError(400, "VALIDATION_ERROR", "Role slug format is invalid");
        }
        if (isSystemRoleKey(normalizedSlug)) {
            throw createValidationError(403, "SYSTEM_ROLE_PROTECTED", "Custom roles cannot use system role slugs");
        }
        updates.slug = normalizedSlug;
    }

    if (body.description !== undefined) {
        if (typeof body.description !== "string" || body.description.trim().length > 256) {
            throw createValidationError(400, "VALIDATION_ERROR", "Description must be 256 characters or less");
        }
        updates.description = body.description.trim();
    }

    if (body.permissions !== undefined) {
        updates.permissions = [
            ...assertValidPermissions(body.permissions, {
                allowEmpty: false,
                allowDuplicates: false
            })
        ];
    }

    if (body.status !== undefined) {
        if (typeof body.status !== "string" || !ALLOWED_ROLE_STATUSES.has(body.status)) {
            throw createValidationError(400, "VALIDATION_ERROR", "Role status must be active or inactive");
        }
        updates.status = body.status;
    }

    if (Object.keys(updates).length === 0) {
        throw createValidationError(400, "VALIDATION_ERROR", "At least one updatable role field is required");
    }

    return updates;
};

module.exports = {
    parseObjectId,
    parsePagination,
    validateCreateRolePayload,
    validateUpdateRolePayload
};
