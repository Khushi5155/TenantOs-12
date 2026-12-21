const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const tenantModels = require("../../../utils/tenantModels");

const USER_ID = new mongoose.Types.ObjectId();
const ROLE_ID = new mongoose.Types.ObjectId();

const state = {
    user: {
        _id: USER_ID,
        role: "viewer",
        roleId: ROLE_ID,
        status: "active"
    },
    role: {
        _id: ROLE_ID,
        name: "Viewer",
        slug: "viewer",
        permissions: ["dashboard.view", "projects.view"],
        isSystem: true,
        status: "active"
    },
    feature: {
        key: "project_workspace",
        enabled: true
    },
    roleLookup: null,
    featureLookup: null
};

const makeQuery = (value) => ({
    select() {
        return this;
    },
    lean() {
        return Promise.resolve(value);
    }
});

tenantModels.getUserModel = () => ({
    findById() {
        return makeQuery(state.user);
    }
});

tenantModels.getRoleModel = () => ({
    findById(id) {
        state.roleLookup = "findById";
        return makeQuery(state.role);
    },
    findOne(query) {
        state.roleLookup = "findOne";
        assert.equal(query.slug, "admin");
        return makeQuery(state.role);
    }
});

tenantModels.getFeatureFlagModel = () => ({
    findOne(query) {
        state.featureLookup = query.key;
        return makeQuery(state.feature);
    }
});

const { hasPermission } = require("../../../services/permission.service");

const connection = {
    name: "tenantos_acme",
    readyState: 1
};

const tenant = {
    tenantId: "acme",
    databaseName: "tenantos_acme",
    status: "active"
};

const user = {
    userId: USER_ID.toString(),
    tenantId: "acme",
    role: "admin"
};

beforeEach(() => {
    state.user = {
        _id: USER_ID,
        role: "viewer",
        roleId: ROLE_ID,
        status: "active"
    };

    state.role = {
        _id: ROLE_ID,
        name: "Viewer",
        slug: "viewer",
        permissions: ["dashboard.view", "projects.view"],
        isSystem: true,
        status: "active"
    };

    state.feature = {
        key: "project_workspace",
        enabled: true
    };

    state.roleLookup = null;
    state.featureLookup = null;
});

test("allows permission from active database role", async () => {
    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "dashboard.view"
    });

    assert.equal(result.allowed, true);
    assert.equal(result.reason, "AUTHORIZED");
    assert.equal(result.roleSlug, "viewer");
    assert.equal(state.roleLookup, "findById");
});

test("denies permission absent from database role", async () => {
    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "users.remove"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "PERMISSION_DENIED");
});

test("uses database role rather than JWT role claim", async () => {
    const result = await hasPermission({
        user: { ...user, role: "admin" },
        tenant,
        tenantConnection: connection,
        permission: "users.remove"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "PERMISSION_DENIED");
});

test("supports legacy user role fallback when roleId is null", async () => {
    state.user.role = "admin";
    state.user.roleId = null;
    state.role.slug = "admin";
    state.role.permissions = ["dashboard.view", "users.remove"];

    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "users.remove"
    });

    assert.equal(result.allowed, true);
    assert.equal(state.roleLookup, "findOne");
});

test("denies inactive database user", async () => {
    state.user.status = "inactive";

    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "dashboard.view"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "USER_INACTIVE");
});

test("denies inactive role", async () => {
    state.role.status = "inactive";

    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "dashboard.view"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "ROLE_INACTIVE");
});

test("denies permission when required feature is disabled", async () => {
    state.feature.enabled = false;

    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "projects.view"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "FEATURE_DISABLED");
    assert.equal(result.featureKey, "project_workspace");
    assert.equal(state.featureLookup, "project_workspace");
});

test("denies permission when required feature flag is missing", async () => {
    state.feature = null;

    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "projects.view"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "FEATURE_DISABLED");
});

test("rejects invalid permission key", async () => {
    const result = await hasPermission({
        user,
        tenant,
        tenantConnection: connection,
        permission: "users:delete"
    });

    assert.equal(result.allowed, false);
    assert.equal(result.reason, "INVALID_PERMISSION");
});

test("rejects missing tenant connection", async () => {
    await assert.rejects(
        hasPermission({
            user,
            tenant,
            permission: "dashboard.view"
        }),
        (error) => error.code === "TENANT_DB_CONTEXT_MISSING"
    );
});

test("rejects master database connection", async () => {
    await assert.rejects(
        hasPermission({
            user,
            tenant,
            tenantConnection: mongoose.connection,
            permission: "dashboard.view"
        }),
        (error) => error.code === "TENANT_DATABASE_MISMATCH"
    );
});

test("rejects invalid tenant database name", async () => {
    await assert.rejects(
        hasPermission({
            user,
            tenant,
            tenantConnection: {
                name: "tenantos_master",
                readyState: 1
            },
            permission: "dashboard.view"
        }),
        (error) => error.code === "TENANT_DATABASE_MISMATCH"
    );
});
