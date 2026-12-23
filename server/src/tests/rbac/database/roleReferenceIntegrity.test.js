
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase =
    require("../../../config/database");

const Tenant = require("../../../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../../../config/tenantConnectionManager");

const {
    getRoleModel,
    assertRoleBelongsToTenant
} = require("../../../utils/tenantModels");

const {
    deleteRole,
    updateRole
} = require("../../../services/role.service");

const contexts = {};

const suffix = randomUUID()
    .replace(/-/g, "")
    .slice(0, 16);

const temporaryIds = {
    acme: new mongoose.Types.ObjectId(),
    globex: new mongoose.Types.ObjectId()
};

const matchesError = (statusCode, code) =>
    error =>
        error.statusCode === statusCode &&
        error.code === code;

before(async () => {
    await connectMasterDatabase();

    for (const subdomain of ["acme", "globex"]) {
        const tenant = await Tenant.findOne({
            subdomain,
            status: "active"
        }).lean();

        assert.ok(tenant);

        assert.equal(
            tenant.databaseName,
            `tenantos_${subdomain}`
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

        const Role = getRoleModel(req);

        contexts[subdomain] = {
            req,
            Role,
            connection
        };

        const admin = await Role.findOne({
            slug: "admin",
            isSystem: true,
            status: "active"
        }).lean();

        const viewer = await Role.findOne({
            slug: "viewer",
            isSystem: true,
            status: "active"
        }).lean();

        assert.ok(admin);
        assert.ok(viewer);

        contexts[subdomain].admin = admin;
        contexts[subdomain].viewer = viewer;

        await Role.create({
            _id: temporaryIds[subdomain],
            name: `RBAC Test ${suffix}`,
            slug: `rbac-test-${suffix}`,
            description:
                "Temporary role integrity test fixture",
            permissions: ["dashboard.view"],
            isSystem: false,
            isDefault: false,
            status: "inactive"
        });
    }
});

test("Role models use separate tenant databases", () => {
    assert.notEqual(
        contexts.acme.Role,
        contexts.globex.Role
    );

    assert.equal(
        contexts.acme.Role.db.name,
        "tenantos_acme"
    );

    assert.equal(
        contexts.globex.Role.db.name,
        "tenantos_globex"
    );

    assert.equal(mongoose.models.Role, undefined);
});

for (const subdomain of ["acme", "globex"]) {

    test(
        `${subdomain}: valid same-tenant role is accepted`,
        async () => {
            const { req, viewer } =
                contexts[subdomain];

            const result =
                await assertRoleBelongsToTenant(
                    req,
                    viewer._id
                );

            assert.equal(
                String(result._id),
                String(viewer._id)
            );
        }
    );

    test(
        `${subdomain}: cross-tenant role is rejected`,
        async () => {
            const other =
                subdomain === "acme"
                    ? "globex"
                    : "acme";

            await assert.rejects(
                assertRoleBelongsToTenant(
                    contexts[subdomain].req,
                    contexts[other].viewer._id
                ),
                matchesError(404, "ROLE_NOT_FOUND")
            );
        }
    );

    test(
        `${subdomain}: nonexistent role is rejected`,
        async () => {
            const nonexistentId =
                new mongoose.Types.ObjectId();

            await assert.rejects(
                assertRoleBelongsToTenant(
                    contexts[subdomain].req,
                    nonexistentId
                ),
                matchesError(404, "ROLE_NOT_FOUND")
            );
        }
    );

    test(
        `${subdomain}: malformed role ID is rejected`,
        async () => {
            await assert.rejects(
                assertRoleBelongsToTenant(
                    contexts[subdomain].req,
                    "invalid-role-id"
                ),
                matchesError(
                    400,
                    "INVALID_ROLE_REFERENCE"
                )
            );
        }
    );

    test(
        `${subdomain}: inactive role is rejected`,
        async () => {
            await assert.rejects(
                assertRoleBelongsToTenant(
                    contexts[subdomain].req,
                    temporaryIds[subdomain]
                ),
                matchesError(404, "ROLE_NOT_FOUND")
            );
        }
    );

    test(
        `${subdomain}: system-role deletion is blocked`,
        async () => {
            const { req, Role, admin } =
                contexts[subdomain];

            await assert.rejects(
                deleteRole(req, admin._id),
                matchesError(
                    403,
                    "SYSTEM_ROLE_PROTECTED"
                )
            );

            const existing =
                await Role.findById(admin._id).lean();

            assert.ok(existing);
            assert.equal(existing.isSystem, true);

            assert.deepEqual(
                existing.permissions,
                admin.permissions
            );
        }
    );

    test(
        `${subdomain}: system-role modification is blocked`,
        async () => {
            const { req, Role, viewer } =
                contexts[subdomain];

            await assert.rejects(
                updateRole(req, viewer._id, {
                    description:
                        "Unauthorized test modification"
                }),
                matchesError(
                    403,
                    "SYSTEM_ROLE_PROTECTED"
                )
            );

            const existing =
                await Role.findById(viewer._id).lean();

            assert.ok(existing);

            assert.equal(
                existing.description,
                viewer.description
            );

            assert.deepEqual(
                existing.permissions,
                viewer.permissions
            );
        }
    );

    test(
        `${subdomain}: tenant connection is reused`,
        async () => {
            const { req, connection } =
                contexts[subdomain];

            const repeated =
                await getTenantConnection(req.tenant);

            assert.equal(repeated, connection);
        }
    );
}

test("Missing tenant context is rejected", async () => {
    await assert.rejects(
        assertRoleBelongsToTenant(
            {},
            contexts.acme.viewer._id
        ),
        matchesError(400, "TENANT_CONTEXT_MISSING")
    );
});

test("Master database access is rejected", async () => {
    await assert.rejects(
        assertRoleBelongsToTenant(
            {
                tenant: contexts.acme.req.tenant,
                tenantConnection: mongoose.connection
            },
            contexts.acme.viewer._id
        ),
        matchesError(403, "TENANT_DATABASE_MISMATCH")
    );
});

test("Mismatched tenant connection is rejected", async () => {
    await assert.rejects(
        assertRoleBelongsToTenant(
            {
                tenant: contexts.acme.req.tenant,
                tenantConnection:
                    contexts.globex.connection
            },
            contexts.acme.viewer._id
        ),
        matchesError(403, "TENANT_DATABASE_MISMATCH")
    );
});

test("Cross-tenant authenticated identity is rejected", async () => {
    await assert.rejects(
        assertRoleBelongsToTenant(
            {
                ...contexts.acme.req,
                user: {
                    tenantId:
                        contexts.globex.req.tenant.tenantId
                }
            },
            contexts.acme.viewer._id
        ),
        matchesError(403, "TENANT_MISMATCH")
    );
});

after(async () => {
    const errors = [];

    try {
        for (const subdomain of ["acme", "globex"]) {
            const context = contexts[subdomain];

            if (!context) continue;

            try {
                assert.equal(
                    context.Role.db.name,
                    `tenantos_${subdomain}`
                );

                await context.Role.deleteOne({
                    _id: temporaryIds[subdomain],
                    isSystem: false,
                    slug: `rbac-test-${suffix}`
                });

                assert.equal(
                    await context.Role.countDocuments({
                        _id: temporaryIds[subdomain]
                    }),
                    0
                );

                console.log(
                    `PASS: ${subdomain} temporary role cleaned up`
                );
            } catch (error) {
                errors.push(error);
            }
        }
    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    if (errors.length > 0) {
        throw new AggregateError(
            errors,
            "Temporary role cleanup failed"
        );
    }
});
