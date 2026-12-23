
const {
    DEFAULT_ROLE_LIST
} = require("../constants/defaultRolePermissions");

const {
    assertValidPermissions
} = require("../constants/permissions");

const RoleSchema = require("../models/Role");

const {
    getTenantModel,
    isValidTenantDatabaseName
} = require("../utils/tenantContext");

const createSeederError = (
    statusCode,
    code,
    message
) => {
    const error = new Error(message);

    error.statusCode = statusCode;
    error.code = code;

    return error;
};

const validateProvidedRoleModel = (
    roleModel,
    req
) => {
    const db = roleModel?.db;
    const dbName = db?.name;

    if (
        !roleModel ||
        typeof roleModel.findOne !== "function" ||
        typeof roleModel.create !== "function" ||
        !db ||
        db.readyState !== 1 ||
        !isValidTenantDatabaseName(dbName) ||
        dbName === "tenantos_master"
    ) {
        throw createSeederError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Role seeding requires an active tenant-scoped database connection"
        );
    }

    if (
        req?.tenant?.databaseName &&
        dbName !== req.tenant.databaseName.trim()
    ) {
        throw createSeederError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Role model database does not match resolved tenant"
        );
    }

    return roleModel;
};

const seedDefaultRoles = async ({
    req = null,
    roleSchema = RoleSchema,
    roleModel = null
} = {}) => {
    let Role;

    if (roleModel) {
        Role = validateProvidedRoleModel(
            roleModel,
            req
        );

        if (req) {
            const expectedModel = getTenantModel(
                req,
                "Role",
                roleSchema
            );

            if (Role !== expectedModel) {
                throw createSeederError(
                    403,
                    "TENANT_DATABASE_MISMATCH",
                    "Provided Role model does not belong to the resolved tenant context"
                );
            }
        }

    } else if (req) {
        Role = validateProvidedRoleModel(
            getTenantModel(
                req,
                "Role",
                roleSchema
            ),
            req
        );

    } else {
        throw createSeederError(
            400,
            "TENANT_CONTEXT_MISSING",
            "Tenant context is required to seed default roles"
        );
    }


    const created = [];
    const skipped = [];

    for (const definition of DEFAULT_ROLE_LIST) {
        const slug = definition.normalizedName;

        const permissions = assertValidPermissions(
            definition.permissions,
            {
                allowEmpty: false,
                allowDuplicates: false
            }
        );

        const existingRole =
            await Role.findOne({ slug });

        if (existingRole) {
            if (existingRole.isSystem !== true || existingRole.isDefault !== true) {
                throw createSeederError(
                    409,
                    "RESERVED_ROLE_CONFLICT",
                    `Custom role conflicts with reserved slug: ${slug}`
                );
            }

            // Existing role IDs, permissions and status
            // remain completely unchanged.
            skipped.push(slug);

            continue;
        }

        try {
            await Role.create({
                name: definition.name,
                slug,
                description: definition.description,
                permissions: [...permissions],
                isSystem: true,
                isDefault: true,
                status: "active"
            });

            created.push(slug);

        } catch (error) {
            if (error?.code !== 11000) {
                throw error;
            }

            // A concurrent seeding request may have
            // inserted the same role.
            const concurrentRole =
                await Role.findOne({ slug });

            if (
                !concurrentRole ||
                concurrentRole.isSystem !== true ||
                concurrentRole.isDefault !== true
            ) {
                throw createSeederError(
                    409,
                    "DEFAULT_ROLE_CONFLICT",
                    `Default role creation conflict: ${slug}`
                );
            }

            skipped.push(slug);
        }
    }

    return {
        databaseName: Role.db.name,
        created,
        skipped
    };
};

module.exports = {
    seedDefaultRoles
};
