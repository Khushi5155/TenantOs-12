
const { PERMISSIONS } = require("./permissions");

const DEFAULT_ROLES = Object.freeze([
    Object.freeze({
        name: "Admin",
        slug: "admin",
        description: "Tenant administrator",
        permissions: PERMISSIONS,
        isSystem: true,
        isDefault: true
    }),

    Object.freeze({
        name: "Manager",
        slug: "manager",
        description: "Tenant workspace manager",
        permissions: Object.freeze([
            "dashboard.view",
            "users.view",
            "projects.view",
            "projects.create",
            "projects.update",
            "billing.view",
            "settings.view"
        ]),
        isSystem: true,
        isDefault: true
    }),

    Object.freeze({
        name: "Viewer",
        slug: "viewer",
        description: "Read-only tenant user",
        permissions: Object.freeze([
            "dashboard.view",
            "projects.view",
            "billing.view"
        ]),
        isSystem: true,
        isDefault: true
    })
]);

module.exports = {
    DEFAULT_ROLES
};
