
const {
    DEFAULT_ROLE_LIST
} = require("../constants/defaultRolePermissions");

const {
    getTenantModel
} = require("../utils/tenantContext");

const RoleSchema = require("../models/Role");

const {
    seedDefaultRoles: seedCanonicalDefaultRoles
} = require("./defaultRolePermissions");

/**
 * Live database reporting adapter.
 *
 * Initializes tenant Role indexes before invoking
 * the centralized seeding implementation.
 */
async function seedDefaultRoles(req) {
    const Role = getTenantModel(
        req,
        "Role",
        RoleSchema
    );

    // Initialize indexes for the live tenant workflow.
    await Role.init();
    await Role.createIndexes();

    // Delegate all default-role creation logic
    // to the centralized service.
    const result =
        await seedCanonicalDefaultRoles({
            req,
            roleModel: Role
        });

    const createdSlugs =
        new Set(result.created);

    const roles = [];

    for (const definition of DEFAULT_ROLE_LIST) {
        const slug = definition.normalizedName;

        const role = await Role.findOne({
            slug
        }).lean();

        if (
            !role ||
            role.isSystem !== true ||
            role.isDefault !== true ||
            !Array.isArray(role.permissions)
        ) {
            throw new Error(
                `Default role verification failed: ${slug}`
            );
        }

        roles.push({
            name: role.name,
            slug: role.slug,
            roleId: role._id.toString(),

            permissionCount:
                role.permissions.length,

            action: createdSlugs.has(slug)
                ? "CREATED"
                : "PRESERVED"
        });
    }

    return {
        database: result.databaseName,

        total: roles.length,

        created: roles.filter(
            role => role.action === "CREATED"
        ).length,

        preserved: roles.filter(
            role => role.action === "PRESERVED"
        ).length,

        roles
    };
}

module.exports = {
    seedDefaultRoles
};
