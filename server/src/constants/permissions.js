
const PERMISSIONS = Object.freeze([
    // Dashboard
    "dashboard.view",

    // Users
    "users.view",
    "users.invite",
    "users.update",
    "users.remove",

    // Roles
    "roles.view",
    "roles.create",
    "roles.update",
    "roles.delete",
    "roles.assign",

    // Projects
    "projects.view",
    "projects.create",
    "projects.update",
    "projects.delete",

    // Billing
    "billing.view",
    "billing.manage",

    // Settings
    "settings.view",
    "settings.update",

    // Features
    "features.view",
    "features.manage"
]);

const permissionSet = new Set(PERMISSIONS);

const isValidPermission = (permission) => {
    return (
        typeof permission === "string" &&
        permissionSet.has(permission)
    );
};

const validatePermissions = (permissions) => {
    return (
        Array.isArray(permissions) &&
        permissions.every(isValidPermission)
    );
};

module.exports = {
    PERMISSIONS,
    isValidPermission,
    validatePermissions
};
