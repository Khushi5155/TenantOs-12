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

const createSeederError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const validateProvidedRoleModel = (roleModel, req) => {
    const db = roleModel?.db;
    const dbName = db?.name;

    if (
        !roleModel ||
        typeof roleModel.findOne !== "function" ||
        typeof roleModel.create !== "function" ||
        !db ||
        db.readyState !== 1 ||
        !isValidTenantDatabaseName(dbName)
    ) {
        throw createSeederError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Role seeding requires an active tenant-scoped database connection"
        );
    }

    if (req?.tenant?.databaseName && dbName !== req.tenant.databaseName.trim()) {
        throw createSeederError(
            403,
            "TENANT_DATABASE_MISMATCH",
            "Role model database does not match resolved tenant"
        );
    }

    return roleModel;
};

/**
 * Idempotent default system role seeder for a single tenant database.
 *
 * Accepts either a pre-resolved tenant-scoped Role model (`roleModel`) or
 * `req` (defaulting to `RoleSchema` via `getTenantModel(req, "Role", roleSchema)`).
 * Never reads or writes to `tenantos_master` and never overwrites existing roles.
 */
const seedDefaultRoles = async ({ req = null, roleSchema = RoleSchema, roleModel = null } = {}) => {
    let Role = null;

    if (roleModel) {
        Role = validateProvidedRoleModel(roleModel, req);
    } else if (req) {
        Role = validateProvidedRoleModel(
            getTenantModel(req, "Role", roleSchema),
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

    for (const roleDef of DEFAULT_ROLE_LIST) {
        const validatedPermissions = assertValidPermissions(roleDef.permissions, {
            allowEmpty: false,
            allowDuplicates: false
        });

        const existingRole = await Role.findOne({
            slug: roleDef.normalizedName
        });

        if (existingRole) {
            // Preserve tenant-customized role permissions without overwriting.
            skipped.push(roleDef.normalizedName);
            continue;
        }

        try {
            await Role.create({
                name: roleDef.name,
                slug: roleDef.normalizedName,
                description: roleDef.description,
                permissions: [...validatedPermissions],
                isSystem: true,
                isDefault: true,
                status: "active"
            });
            created.push(roleDef.normalizedName);
        } catch (error) {
            if (error && error.code === 11000) {
                skipped.push(roleDef.normalizedName);
                continue;
            }
            throw error;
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
