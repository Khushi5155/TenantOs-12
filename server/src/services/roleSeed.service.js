
const {
    DEFAULT_ROLES
} = require("../constants/defaultRoles");

const {
    getRBACModels
} = require("../utils/rbacModels");

async function seedDefaultRoles(req) {
    const { Role } = getRBACModels(req);

    // Ensure required unique indexes exist.
    await Role.init();
    await Role.createIndexes();

    const results = [];

    for (const config of DEFAULT_ROLES) {
        const existingRole = await Role.findOne({
            slug: config.slug
        }).lean();

        if (existingRole) {
            if (!existingRole.isSystem) {
                throw new Error(
                    `Custom role conflicts with reserved slug: ${config.slug}`
                );
            }

            results.push({
                name: existingRole.name,
                slug: existingRole.slug,
                roleId: existingRole._id.toString(),
                permissionCount: existingRole.permissions.length,
                action: "PRESERVED"
            });

            continue;
        }

        const nameConflict = await Role.findOne({
            name: config.name
        })
            .collation({
                locale: "en",
                strength: 2
            })
            .lean();

        if (nameConflict) {
            throw new Error(
                `Role name conflict: ${config.name}`
            );
        }

        const role = new Role({
            name: config.name,
            slug: config.slug,
            description: config.description,
            permissions: [...config.permissions],
            isSystem: true,
            isDefault: true,
            createdBy: null,
            updatedBy: null
        });

        // Validate before performing the upsert.
        await role.validate();

        const now = new Date();

        const insertData = {
            ...role.toObject(),
            createdAt: now,
            updatedAt: now
        };

        // Insert only when the role does not exist.
        // Never overwrite existing permissions.
        const result = await Role.collection.updateOne(
            {
                slug: config.slug
            },
            {
                $setOnInsert: insertData
            },
            {
                upsert: true
            }
        );

        const savedRole = await Role.findOne({
            slug: config.slug
        }).lean();

        if (!savedRole || !savedRole.isSystem) {
            throw new Error(
                `Default role verification failed: ${config.slug}`
            );
        }

        results.push({
            name: savedRole.name,
            slug: savedRole.slug,
            roleId: savedRole._id.toString(),
            permissionCount: savedRole.permissions.length,
            action: result.upsertedCount === 1
                ? "CREATED"
                : "PRESERVED"
        });
    }

    return {
        database: Role.db.name,
        total: results.length,
        created: results.filter(
            item => item.action === "CREATED"
        ).length,
        preserved: results.filter(
            item => item.action === "PRESERVED"
        ).length,
        roles: results
    };
}

module.exports = {
    seedDefaultRoles
};
