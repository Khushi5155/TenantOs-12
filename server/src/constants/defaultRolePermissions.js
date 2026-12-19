const {
    PERMISSIONS,
    VALID_PERMISSION_KEYS,
    deepFreeze,
    assertValidPermissions
} = require("./permissions");

const SYSTEM_ROLES = deepFreeze({
    ADMIN: "admin",
    MANAGER: "manager",
    VIEWER: "viewer"
});

const MANAGER_INITIAL_PERMISSIONS = [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.USERS_VIEW,
    PERMISSIONS.PROJECTS_VIEW,
    PERMISSIONS.PROJECTS_CREATE,
    PERMISSIONS.PROJECTS_UPDATE,
    PERMISSIONS.SETTINGS_VIEW
];

const VIEWER_INITIAL_PERMISSIONS = [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.PROJECTS_VIEW,
    PERMISSIONS.USERS_VIEW
];

const RAW_DEFAULT_ROLE_DEFINITIONS = {
    [SYSTEM_ROLES.ADMIN]: {
        key: SYSTEM_ROLES.ADMIN,
        name: "Admin",
        normalizedName: SYSTEM_ROLES.ADMIN,
        description: "Full administrative access across workspace users, roles, projects, settings, features, and billing",
        isSystemRole: true,
        permissions: [...VALID_PERMISSION_KEYS]
    },
    [SYSTEM_ROLES.MANAGER]: {
        key: SYSTEM_ROLES.MANAGER,
        name: "Manager",
        normalizedName: SYSTEM_ROLES.MANAGER,
        description: "Workspace management access for viewing teams and managing projects",
        isSystemRole: true,
        permissions: [...MANAGER_INITIAL_PERMISSIONS]
    },
    [SYSTEM_ROLES.VIEWER]: {
        key: SYSTEM_ROLES.VIEWER,
        name: "Viewer",
        normalizedName: SYSTEM_ROLES.VIEWER,
        description: "Read-only workspace access to dashboard, projects, and team directory",
        isSystemRole: true,
        permissions: [...VIEWER_INITIAL_PERMISSIONS]
    }
};

// Verify every mapped role satisfies strict permission catalogue validation at load time.
for (const roleDef of Object.values(RAW_DEFAULT_ROLE_DEFINITIONS)) {
    assertValidPermissions(roleDef.permissions, {
        allowEmpty: false,
        allowDuplicates: false
    });
}

const DEFAULT_ROLE_DEFINITIONS = deepFreeze(RAW_DEFAULT_ROLE_DEFINITIONS);

const DEFAULT_ROLE_PERMISSIONS = deepFreeze({
    [SYSTEM_ROLES.ADMIN]: DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.ADMIN].permissions,
    [SYSTEM_ROLES.MANAGER]: DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.MANAGER].permissions,
    [SYSTEM_ROLES.VIEWER]: DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.VIEWER].permissions
});

const DEFAULT_ROLE_LIST = deepFreeze([
    DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.ADMIN],
    DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.MANAGER],
    DEFAULT_ROLE_DEFINITIONS[SYSTEM_ROLES.VIEWER]
]);

const normalizeRoleKey = (roleKey) => {
    return typeof roleKey === "string" ? roleKey.trim().toLowerCase() : "";
};

const isSystemRoleKey = (roleKey) => {
    const normalized = normalizeRoleKey(roleKey);
    return Object.prototype.hasOwnProperty.call(DEFAULT_ROLE_DEFINITIONS, normalized);
};

const getDefaultRoleDefinition = (roleKey) => {
    const normalized = normalizeRoleKey(roleKey);
    return isSystemRoleKey(normalized) ? DEFAULT_ROLE_DEFINITIONS[normalized] : null;
};

const getDefaultRolePermissions = (roleKey) => {
    const def = getDefaultRoleDefinition(roleKey);
    return def ? [...def.permissions] : null;
};

/**
 * Custom roles start with explicit client-selected (and catalogue-validated) permissions only
 * and must never automatically inherit Admin or system role defaults.
 */
const getDefaultCustomRolePermissions = () => Object.freeze([]);

module.exports = {
    SYSTEM_ROLES,
    DEFAULT_ROLE_DEFINITIONS,
    DEFAULT_ROLE_PERMISSIONS,
    DEFAULT_ROLE_LIST,
    isSystemRoleKey,
    getDefaultRoleDefinition,
    getDefaultRolePermissions,
    getDefaultCustomRolePermissions
};
