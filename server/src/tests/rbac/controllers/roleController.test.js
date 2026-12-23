const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const tenantModels = require("../../../utils/tenantModels");

const ACTOR_ID = new mongoose.Types.ObjectId();
const ROLE_ID = new mongoose.Types.ObjectId();

const state = {};

const makeResponse = () => ({
    statusCode: 200,
    body: null,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

const makeRole = (overrides = {}) => ({
    _id: ROLE_ID,
    name: "Support",
    slug: "support",
    description: "Support team",
    permissions: ["dashboard.view"],
    isSystem: false,
    isDefault: false,
    status: "active",
    activityVersion: 0,
    save: async function (options) {
        state.roleSaveOptions = options;
        return this;
    },
    deleteOne: async function () { state.deleted = true; },
    ...overrides
});

const query = (value) => ({
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    session(session) {
        state.findSession = session;
        return this;
    },
    lean() {
        return Promise.resolve(value);
    },
    then(resolve, reject) {
        return Promise.resolve(value).then(resolve, reject);
    }
});

tenantModels.getRoleModel = () => ({
    find(filter) {
        state.listFilter = filter;
        return query(state.roles);
    },
    countDocuments: async () => state.roles.length,
    findById: () => query(state.role),
    findOneAndUpdate: (filter, update, options) => {
        state.lockFilter = filter;
        state.lockUpdate = update;
        state.lockOptions = options;

        if (!state.role || state.role._id.toString() !== filter._id.toString()) {
            return query(null);
        }

        state.role.activityVersion =
            (state.role.activityVersion || 0) +
            (update.$inc?.activityVersion || 0);

        return query(state.role);
    },
    create: async (documents, options) => {
        state.createOptions = options;
        const data = Array.isArray(documents) ? documents[0] : documents;
        state.createdData = data;
        const role = { _id: ROLE_ID, ...data };
        return Array.isArray(documents) ? [role] : role;
    }
});

tenantModels.getUserModel = () => ({
    countDocuments: () => query(state.assignedUsers)
});

tenantModels.getInvitationModel = () => ({
    countDocuments: () => query(state.pendingInvitations)
});

tenantModels.getAuditLogModel = () => ({
    create: async (documents, options) => {
        state.auditOptions = options;

        if (state.auditFailure) {
            throw new Error("Simulated audit storage failure");
        }

        const entries = Array.isArray(documents) ? documents : [documents];
        state.auditEntries.push(...entries);
        return entries;
    }
});

const controller = require("../../../controllers/role.controller");

const req = (overrides = {}) => ({
    user: { userId: ACTOR_ID.toString() },
    params: { id: ROLE_ID.toString() },
    query: {},
    body: {},
    tenantConnection: {
        readyState: 1,
        startSession: async () => ({
            withTransaction: async (callback) => {
                const roleSnapshot = state.role
                    ? { ...state.role, permissions: [...state.role.permissions] }
                    : null;
                const createdSnapshot = state.createdData;
                const deletedSnapshot = state.deleted;
                const auditSnapshot = [...state.auditEntries];

                state.transactionStarted++;

                try {
                    await callback();
                    state.transactionCommitted++;
                } catch (error) {
                    if (roleSnapshot && state.role) {
                        Object.assign(state.role, roleSnapshot);
                    }
                    state.createdData = createdSnapshot;
                    state.deleted = deletedSnapshot;
                    state.auditEntries = auditSnapshot;
                    throw error;
                }
            },
            endSession: async () => {
                state.sessionEnded++;
            }
        })
    },
    ...overrides
});

beforeEach(() => {
    state.roles = [makeRole()];
    state.role = makeRole();
    state.assignedUsers = 0;
    state.pendingInvitations = 0;
    state.auditEntries = [];
    state.auditFailure = false;
    state.deleted = false;
    state.createdData = null;
    state.listFilter = null;
    state.transactionStarted = 0;
    state.transactionCommitted = 0;
    state.sessionEnded = 0;
    state.createOptions = null;
    state.auditOptions = null;
    state.lockFilter = null;
    state.lockUpdate = null;
    state.lockOptions = null;
    state.findSession = null;
    state.roleSaveOptions = null;
});

test("lists tenant roles with pagination metadata", async () => {
    const res = makeResponse();

    await controller.listRoles(req(), res, assert.fail);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.roles.length, 1);
    assert.equal(res.body.data.pagination.total, 1);
});

test("rejects an invalid role status filter", async () => {
    const res = makeResponse();

    await controller.listRoles(
        req({ query: { status: "deleted" } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ROLE_STATUS");
});


test("accepts valid multi-digit pagination values", async () => {
    const res = makeResponse();

    await controller.listRoles(
        req({ query: { page: "12", limit: "20" } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.pagination.page, 12);
    assert.equal(res.body.data.pagination.limit, 20);
});

test("rejects malformed pagination values instead of partially parsing them", async () => {
    for (const queryParams of [
        { page: "2abc" },
        { page: "1.5" },
        { page: "0" },
        { limit: "101" },
        { limit: "-1" }
    ]) {
        const res = makeResponse();

        await controller.listRoles(
            req({ query: queryParams }),
            res,
            assert.fail
        );

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "INVALID_PAGINATION");
    }
});

test("rejects unsupported fields during role creation", async () => {
    const res = makeResponse();

    await controller.createRole(
        req({
            body: {
                name: "Support Team",
                permissions: ["dashboard.view"],
                isSystem: true
            }
        }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "UNKNOWN_ROLE_FIELDS");
    assert.equal(state.createdData, null);
});

test("rejects non-string description during role creation", async () => {
    const res = makeResponse();

    await controller.createRole(
        req({
            body: {
                name: "Support Team",
                description: 123,
                permissions: ["dashboard.view"]
            }
        }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ROLE_DESCRIPTION");
    assert.equal(state.createdData, null);
});

test("rejects non-object role creation bodies", async () => {
    const res = makeResponse();

    await controller.createRole(
        req({ body: ["Support Team"] }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ROLE_BODY");
    assert.equal(state.createdData, null);
});

test("rejects malformed role identifiers", async () => {
    const res = makeResponse();

    await controller.getRole(
        req({ params: { id: "not-an-object-id" } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ROLE_ID");
});

test("returns 404 when role does not exist", async () => {
    state.role = null;
    const res = makeResponse();

    await controller.getRole(req(), res, assert.fail);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "ROLE_NOT_FOUND");
});

test("creates a custom role with validated permissions and audit entry", async () => {
    const res = makeResponse();

    await controller.createRole(
        req({
            body: {
                name: "Support Team",
                permissions: ["dashboard.view", "projects.view"]
            }
        }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.success, true);
    assert.equal(state.createdData.slug, "support-team");
    assert.deepEqual(state.createdData.permissions, [
        "dashboard.view",
        "projects.view"
    ]);
    assert.equal(state.auditEntries.length, 1);
    assert.equal(state.auditEntries[0].action, "ROLE_CREATED");
});

test("rejects unsupported permissions when creating a role", async () => {
    const res = makeResponse();

    await controller.createRole(
        req({
            body: {
                name: "Support Team",
                permissions: ["unknown.permission"]
            }
        }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ROLE_PERMISSIONS");
    assert.equal(state.createdData, null);
});

test("prevents modification of system roles", async () => {
    state.role = makeRole({ isSystem: true, isDefault: true });
    const res = makeResponse();

    await controller.updateRole(
        req({ body: { description: "Modified" } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "SYSTEM_ROLE_PROTECTED");
});

test("rejects unsupported fields during role update", async () => {
    const res = makeResponse();

    await controller.updateRole(
        req({ body: { isSystem: true } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "UNKNOWN_ROLE_FIELDS");
});

test("rejects non-object role update bodies", async () => {
    for (const body of [null, [], "invalid"]) {
        const res = makeResponse();

        await controller.updateRole(
            req({ body }),
            res,
            assert.fail
        );

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "INVALID_ROLE_BODY");
    }
});

test("updates custom role and writes audit entry", async () => {
    const res = makeResponse();

    await controller.updateRole(
        req({ body: { permissions: ["dashboard.view", "projects.create"] } }),
        res,
        assert.fail
    );

    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.role.permissions, [
        "dashboard.view",
        "projects.create"
    ]);
    assert.equal(state.auditEntries[0].action, "ROLE_UPDATED");
    assert.equal(state.lockFilter._id.toString(), ROLE_ID.toString());
    assert.deepEqual(state.lockUpdate, {
        $inc: { activityVersion: 1 }
    });
    assert.equal(state.role.activityVersion, 1);
    assert.ok(state.findSession);
    assert.equal(state.lockOptions.session, state.findSession);
    assert.equal(state.roleSaveOptions.session, state.findSession);
    assert.equal(state.auditOptions.session, state.findSession);
    assert.deepEqual(
        state.auditEntries[0].details.changedPermissions,
        ["projects.create"]
    );
});

test("rolls back role changes when audit storage fails during update", async () => {
    state.auditFailure = true;
    const res = makeResponse();
    let forwardedError;

    await controller.updateRole(
        req({
            body: {
                name: "Updated Support",
                permissions: ["dashboard.view", "projects.create"]
            }
        }),
        res,
        (error) => { forwardedError = error; }
    );

    assert.equal(forwardedError.message, "Simulated audit storage failure");
    assert.equal(res.body, null);

    assert.equal(state.role.name, "Support");
    assert.deepEqual(state.role.permissions, ["dashboard.view"]);
    assert.equal(state.role.activityVersion, 0);

    assert.equal(state.auditEntries.length, 0);
    assert.equal(state.transactionStarted, 1);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("prevents deletion of assigned roles and rolls back the role lock", async () => {
    state.assignedUsers = 2;
    const res = makeResponse();

    await controller.deleteRole(req(), res, assert.fail);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "ROLE_IN_USE");
    assert.equal(state.deleted, false);
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionStarted, 1);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("deletes an unused custom role and writes audit entry", async () => {
    const res = makeResponse();

    await controller.deleteRole(req(), res, assert.fail);

    assert.equal(res.statusCode, 200);
    assert.equal(state.deleted, true);
    assert.equal(state.auditEntries[0].action, "ROLE_DELETED");
});

test("forwards audit storage failure instead of reporting success", async () => {
    state.auditFailure = true;
    const res = makeResponse();
    let forwardedError;

    await controller.createRole(
        req({
            body: {
                name: "Support Team",
                permissions: ["dashboard.view"]
            }
        }),
        res,
        (error) => { forwardedError = error; }
    );

    assert.equal(forwardedError.message, "Simulated audit storage failure");
    assert.equal(res.statusCode, 200);
    assert.equal(state.createdData, null);
});
