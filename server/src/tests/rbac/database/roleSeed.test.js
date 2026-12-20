
const {
    test,
    before,
    after
} = require("node:test");

const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase =
    require("../../../config/database");

const Tenant = require("../../../models/Tenant");

const {
    DEFAULT_ROLES
} = require("../../../constants/defaultRoles");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../../../config/tenantConnectionManager");

const {
    getRBACModels
} = require("../../../utils/rbacModels");

const {
    seedDefaultRoles
} = require("../../../services/roleSeed.service");

const contexts = {};

before(async () => {
    await connectMasterDatabase();

    for (const subdomain of ["acme", "globex"]) {
        const tenant = await Tenant.findOne({
            subdomain,
            status: "active"
        }).lean();

        assert.ok(
            tenant,
            `Active tenant missing: ${subdomain}`
        );

        const connection =
            await getTenantConnection(tenant);

        assert.equal(
            connection.name,
            `tenantos_${subdomain}`
        );

        const req = {
            tenant,
            tenantConnection: connection
        };

        const models = getRBACModels(req);

        contexts[subdomain] = {
            req,
            ...models
        };
    }
});

test("Role models use correct tenant databases", () => {
    assert.equal(
        contexts.acme.Role.db.name,
        "tenantos_acme"
    );

    assert.equal(
        contexts.globex.Role.db.name,
        "tenantos_globex"
    );
});

test("Acme and Globex use separate Role models", () => {
    assert.notEqual(
        contexts.acme.Role,
        contexts.globex.Role
    );

    assert.notEqual(
        contexts.acme.Role.db,
        contexts.globex.Role.db
    );
});

test("Role is not registered globally", () => {
    assert.equal(
        mongoose.models.Role,
        undefined
    );
});

for (const subdomain of ["acme", "globex"]) {
    test(`${subdomain}: three default roles exist`, async () => {
        const { Role } = contexts[subdomain];

        const roles = await Role.find({
            slug: {
                $in: ["admin", "manager", "viewer"]
            }
        }).lean();

        assert.equal(roles.length, 3);

        assert.ok(
            roles.every(role =>
                role.isSystem === true &&
                role.isDefault === true
            )
        );
    });

    test(`${subdomain}: default permission mappings match`, async () => {
        const { Role } = contexts[subdomain];

        for (const config of DEFAULT_ROLES) {
            const role = await Role.findOne({
                slug: config.slug
            }).lean();

            assert.ok(role);

            assert.deepEqual(
                [...role.permissions].sort(),
                [...config.permissions].sort()
            );
        }
    });

    test(`${subdomain}: repeated seed preserves records`, async () => {
        const { Role, req } = contexts[subdomain];

        const filter = {
            slug: {
                $in: ["admin", "manager", "viewer"]
            }
        };

        const beforeRecords = await Role.find(filter)
            .sort({ slug: 1 })
            .lean();

        const beforeCount =
            await Role.countDocuments();

        const result =
            await seedDefaultRoles(req);

        assert.equal(result.created, 0);
        assert.equal(result.preserved, 3);

        const afterRecords = await Role.find(filter)
            .sort({ slug: 1 })
            .lean();

        const afterCount =
            await Role.countDocuments();

        assert.deepEqual(
            beforeRecords,
            afterRecords
        );

        assert.equal(
            beforeCount,
            afterCount
        );
    });

    test(`${subdomain}: custom role survives seeding`, async () => {
        const { Role, req } = contexts[subdomain];

        const suffix = randomUUID().replace(/-/g, "");
        const roleId = new mongoose.Types.ObjectId();

        try {
            await Role.create({
                _id: roleId,
                name: `Test ${suffix}`,
                slug: `test-${suffix}`,
                permissions: [
                    "dashboard.view",
                    "projects.view"
                ],
                isSystem: false,
                isDefault: false
            });

            const beforeRecord =
                await Role.findById(roleId).lean();

            await seedDefaultRoles(req);

            const afterRecord =
                await Role.findById(roleId).lean();

            assert.deepEqual(
                beforeRecord,
                afterRecord
            );

        } finally {
            await Role.deleteOne({
                _id: roleId,
                isSystem: false
            });
        }
    });
}

test("Default role IDs are independent across tenants", async () => {
    for (const slug of ["admin", "manager", "viewer"]) {
        const acmeRole = await contexts.acme.Role
            .findOne({ slug }).lean();

        const globexRole = await contexts.globex.Role
            .findOne({ slug }).lean();

        assert.ok(acmeRole);
        assert.ok(globexRole);

        assert.notEqual(
            acmeRole._id.toString(),
            globexRole._id.toString()
        );
    }
});

test("Acme cannot retrieve Globex role ID", async () => {
    const globexRole = await contexts.globex.Role
        .findOne({ slug: "admin" }).lean();

    assert.ok(globexRole);

    const result = await contexts.acme.Role
        .findById(globexRole._id).lean();

    assert.equal(result, null);
});

test("Globex cannot retrieve Acme role ID", async () => {
    const acmeRole = await contexts.acme.Role
        .findOne({ slug: "admin" }).lean();

    assert.ok(acmeRole);

    const result = await contexts.globex.Role
        .findById(acmeRole._id).lean();

    assert.equal(result, null);
});

after(async () => {
    try {
        await closeAllTenantConnections();
    } finally {
        await mongoose.disconnect();
    }
});
