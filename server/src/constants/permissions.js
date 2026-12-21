const PERMISSION_KEY_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

const deepFreeze = (value) => {
    if (value === null || typeof value !== "object") {
        return value;
    }

    for (const key of Object.keys(value)) {
        deepFreeze(value[key]);
    }

    return Object.freeze(value);
};

const createValidationError = (message, code = "INVALID_PERMISSION") => {
    const error = new Error(message);
    error.statusCode = 400;
    error.code = code;
    return error;
};

const RAW_PERMISSION_DEFINITIONS = [
    // Dashboard
    {
        key: "dashboard.view",
        module: "Dashboard",
        description: "View workspace dashboard"
    },

    // Users
    {
        key: "users.view",
        module: "Users",
        description: "View workspace users"
    },
    {
        key: "users.invite",
        module: "Users",
        description: "Invite new users to workspace"
    },
    {
        key: "users.update",
        module: "Users",
        description: "Update workspace user details and status"
    },
    {
        key: "users.remove",
        module: "Users",
        description: "Remove users from workspace"
    },

    // Roles
    {
        key: "roles.view",
        module: "Roles",
        description: "View workspace roles and permissions"
    },
    {
        key: "roles.create",
        module: "Roles",
        description: "Create custom workspace roles"
    },
    {
        key: "roles.update",
        module: "Roles",
        description: "Update role metadata and permissions"
    },
    {
        key: "roles.delete",
        module: "Roles",
        description: "Delete non-system custom roles"
    },
    {
        key: "roles.assign",
        module: "Roles",
        description: "Assign roles to workspace users"
    },

    // Projects
    {
        key: "projects.view",
        module: "Projects",
        description: "View workspace projects"
    },
    {
        key: "projects.create",
        module: "Projects",
        description: "Create workspace projects"
    },
    {
        key: "projects.update",
        module: "Projects",
        description: "Update workspace projects"
    },
    {
        key: "projects.delete",
        module: "Projects",
        description: "Delete workspace projects"
    },

    // Billing
    {
        key: "billing.view",
        module: "Billing",
        description: "View workspace billing and subscription usage"
    },
    {
        key: "billing.manage",
        module: "Billing",
        description: "Manage workspace billing and subscription plans"
    },

    // Settings
    {
        key: "settings.view",
        module: "Settings",
        description: "View workspace settings"
    },
    {
        key: "settings.update",
        module: "Settings",
        description: "Update workspace settings and branding"
    },

    // Features
    {
        key: "features.view",
        module: "Features",
        description: "View tenant feature flags"
    },
    {
        key: "features.manage",
        module: "Features",
        description: "Manage tenant feature flags"
    }
];

const seenKeys = new Set();
const permissionByKeyMutable = Object.create(null);

for (const entry of RAW_PERMISSION_DEFINITIONS) {
    if (
        !entry ||
        typeof entry.key !== "string" ||
        !PERMISSION_KEY_PATTERN.test(entry.key) ||
        typeof entry.module !== "string" ||
        !entry.module.trim() ||
        typeof entry.description !== "string" ||
        !entry.description.trim()
    ) {
        throw new Error(`Invalid permission catalogue definition: ${JSON.stringify(entry)}`);
    }

    if (seenKeys.has(entry.key)) {
        throw new Error(`Duplicate permission key in catalogue: ${entry.key}`);
    }

    seenKeys.add(entry.key);
    permissionByKeyMutable[entry.key] = {
        key: entry.key,
        module: entry.module.trim(),
        description: entry.description.trim()
    };
}

const PERMISSIONS = deepFreeze({
    DASHBOARD_VIEW: "dashboard.view",
    USERS_VIEW: "users.view",
    USERS_INVITE: "users.invite",
    USERS_UPDATE: "users.update",
    USERS_REMOVE: "users.remove",
    ROLES_VIEW: "roles.view",
    ROLES_CREATE: "roles.create",
    ROLES_UPDATE: "roles.update",
    ROLES_DELETE: "roles.delete",
    ROLES_ASSIGN: "roles.assign",
    PROJECTS_VIEW: "projects.view",
    PROJECTS_CREATE: "projects.create",
    PROJECTS_UPDATE: "projects.update",
    PROJECTS_DELETE: "projects.delete",
    BILLING_VIEW: "billing.view",
    BILLING_MANAGE: "billing.manage",
    SETTINGS_VIEW: "settings.view",
    SETTINGS_UPDATE: "settings.update",
    FEATURES_VIEW: "features.view",
    FEATURES_MANAGE: "features.manage"
});

const PERMISSION_CATALOGUE = deepFreeze(
    RAW_PERMISSION_DEFINITIONS.map((entry) => ({
        key: entry.key,
        module: entry.module.trim(),
        description: entry.description.trim()
    }))
);

const PERMISSION_BY_KEY = deepFreeze(permissionByKeyMutable);
const VALID_PERMISSION_KEYS = deepFreeze(PERMISSION_CATALOGUE.map((entry) => entry.key));
const VALID_PERMISSION_SET = new Set(VALID_PERMISSION_KEYS);

// Validate every PERMISSIONS constant maps directly to the catalogue.
for (const constantKey of Object.values(PERMISSIONS)) {
    if (!VALID_PERMISSION_SET.has(constantKey)) {
        throw new Error(`PERMISSIONS constant missing from catalogue: ${constantKey}`);
    }
}
if (Object.values(PERMISSIONS).length !== VALID_PERMISSION_KEYS.length) {
    throw new Error("PERMISSIONS constants and PERMISSION_CATALOGUE are out of sync");
}

/**
 * Check whether a single permission value exists in the approved catalogue.
 * Never trims or coerces malformed values.
 */
const isValidPermission = (permission) => {
    return typeof permission === "string" && VALID_PERMISSION_SET.has(permission);
};

/**
 * Validate an array of permission keys against the centralized catalogue.
 * Policy: rejects non-arrays, non-strings, empty strings, whitespace-padded strings,
 * wildcards, unknown keys, and (by default) empty arrays and duplicate keys.
 */
const validatePermissionArray = (
    permissions,
    { allowEmpty = false, allowDuplicates = false } = {}
) => {
    if (!Array.isArray(permissions)) {
        return deepFreeze({
            valid: false,
            error: "Permissions must be provided as an array",
            permissions: [],
            invalidKeys: [],
            duplicateKeys: []
        });
    }

    if (!allowEmpty && permissions.length === 0) {
        return deepFreeze({
            valid: false,
            error: "At least one valid permission is required",
            permissions: [],
            invalidKeys: [],
            duplicateKeys: []
        });
    }

    const uniqueValid = new Set();
    const invalidKeys = [];
    const duplicateKeys = [];

    for (const item of permissions) {
        if (!isValidPermission(item)) {
            invalidKeys.push(item);
            continue;
        }

        if (uniqueValid.has(item)) {
            duplicateKeys.push(item);
            continue;
        }

        uniqueValid.add(item);
    }

    const hasDuplicates = !allowDuplicates && duplicateKeys.length > 0;
    const isValid = invalidKeys.length === 0 && !hasDuplicates;

    let error = null;
    if (invalidKeys.length > 0) {
        error = "One or more permission keys are invalid or unsupported";
    } else if (hasDuplicates) {
        error = "Duplicate permission keys are not allowed";
    }

    return deepFreeze({
        valid: isValid,
        error,
        permissions: isValid ? Array.from(uniqueValid) : [],
        invalidKeys,
        duplicateKeys
    });
};

/**
 * Assert a permission array is valid and return an immutable normalized copy.
 */
const assertValidPermissions = (permissions, options = {}) => {
    const result = validatePermissionArray(permissions, options);
    if (!result.valid) {
        throw createValidationError(result.error, "INVALID_PERMISSION");
    }
    return result.permissions;
};

/**
 * Retrieve read-only metadata for a single approved permission key.
 */
const getPermissionMetadata = (key) => {
    return isValidPermission(key) ? PERMISSION_BY_KEY[key] : null;
};

const validatePermissions = (permissions) => {
    return validatePermissionArray(permissions, {
        allowEmpty: true,
        allowDuplicates: false
    }).valid;
};

module.exports = {
    PERMISSIONS,
    PERMISSION_CATALOGUE,
    PERMISSION_BY_KEY,
    VALID_PERMISSION_KEYS,
    deepFreeze,
    isValidPermission,
    validatePermissionArray,
    assertValidPermissions,
    getPermissionMetadata,
    validatePermissions
};