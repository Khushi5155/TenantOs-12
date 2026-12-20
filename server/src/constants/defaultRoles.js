
const {
    DEFAULT_ROLE_LIST
} = require("./defaultRolePermissions");

const DEFAULT_ROLES = Object.freeze(
    DEFAULT_ROLE_LIST.map(role =>
        Object.freeze({
            name: role.name,
            slug: role.normalizedName,
            description: role.description,
            permissions: Object.freeze([
                ...role.permissions
            ]),
            isSystem: true,
            isDefault: true,
            status: "active"
        })
    )
);

module.exports = {
    DEFAULT_ROLES
};
