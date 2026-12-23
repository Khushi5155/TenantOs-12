const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
    DEFAULT_ROLE_LIST
} = require("../../../constants/defaultRolePermissions");

const {
    seedDefaultRoles
} = require("../../../services/defaultRolePermissions");

function makeRoleModel(existing = []) {
    const roles = new Map(
        existing.map(role => [role.slug, { ...role }])
    );

    const created = [];

    const model = {
        db: {
            name: "tenantos_acme",
            readyState: 1
        },

        async findOne({ slug }) {
            return roles.get(slug) || null;
        },

        async create(data) {
            if (roles.has(data.slug)) {
                const error = new Error("Duplicate key");
                error.code = 11000;
                throw error;
            }

            const role = {
                ...data,
                _id: `test-${data.slug}`
            };

            roles.set(data.slug, role);
            created.push(role);

            return role;
        }
    };

    return { model, roles, created };
}

test("creates all missing default roles in tenant database", async () => {
    const { model, roles, created } = makeRoleModel();

    const result = await seedDefaultRoles({
        roleModel: model
    });

    assert.equal(created.length, DEFAULT_ROLE_LIST.length);
    assert.equal(result.created.length, DEFAULT_ROLE_LIST.length);
    assert.equal(result.skipped.length, 0);

    for (const definition of DEFAULT_ROLE_LIST) {
        const role = roles.get(definition.normalizedName);

        assert.ok(role);
        assert.equal(role.isSystem, true);
        assert.equal(role.isDefault, true);
        assert.deepEqual(role.permissions, definition.permissions);
    }
});

test("preserves existing default role without modifying it", async () => {
    const definition = DEFAULT_ROLE_LIST[0];

    const existing = {
        _id: "existing-role-id",
        name: definition.name,
        slug: definition.normalizedName,
        permissions: ["dashboard.view"],
        isSystem: true,
        isDefault: true,
        status: "inactive"
    };

    const original = JSON.stringify(existing);
    const { model, roles, created } = makeRoleModel([existing]);

    const result = await seedDefaultRoles({
        roleModel: model
    });

    assert.equal(JSON.stringify(roles.get(existing.slug)), original);
    assert.equal(created.length, DEFAULT_ROLE_LIST.length - 1);
    assert.ok(result.skipped.includes(existing.slug));
});

test("rejects custom role using a reserved default slug", async () => {
    const definition = DEFAULT_ROLE_LIST[0];

    const customRole = {
        name: definition.name,
        slug: definition.normalizedName,
        permissions: ["dashboard.view"],
        isSystem: false,
        isDefault: false,
        status: "active"
    };

    const { model, created } = makeRoleModel([customRole]);

    await assert.rejects(
        seedDefaultRoles({ roleModel: model }),
        error => error.code === "RESERVED_ROLE_CONFLICT"
    );

    assert.equal(created.length, 0);
});

test("rejects master database connection", async () => {
    const { model } = makeRoleModel();

    model.db.name = "tenantos_master";

    await assert.rejects(
        seedDefaultRoles({ roleModel: model }),
        error => error.code === "TENANT_DATABASE_MISMATCH"
    );
});

test("rejects disconnected tenant database", async () => {
    const { model } = makeRoleModel();

    model.db.readyState = 0;

    await assert.rejects(
        seedDefaultRoles({ roleModel: model }),
        error => error.code === "TENANT_DATABASE_MISMATCH"
    );
});
