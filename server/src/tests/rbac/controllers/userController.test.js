
const test = require("node:test");
const { beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const tenantModels = require("../../../utils/tenantModels");

const ACTOR_ID = new mongoose.Types.ObjectId();
const USER_ID = new mongoose.Types.ObjectId();
const ROLE_ID = new mongoose.Types.ObjectId();
const ADMIN_ROLE_ID = new mongoose.Types.ObjectId();

const state = {};

function makeResponse() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(data) {
            this.body = data;
            return this;
        }
    };
}

function makeUser(overrides = {}) {
    return {
        _id: USER_ID,
        email: "member@acme.com",
        status: "active",
        role: "viewer",
        roleId: null,
        async save(options) {
            state.userSaveOptions = options;
            if (state.userSaveFailure) {
                throw new Error("Simulated user save failure");
            }
            state.savedUser = this;
        },
        ...overrides
    };
}

function makeRole(overrides = {}) {
    return {
        _id: ROLE_ID,
        name: "Manager",
        slug: "manager",
        status: "active",
        activityVersion: 0,
        ...overrides
    };
}

function query(value) {
    return {
        session(session) {
            state.querySession = session;
            return this;
        },
        then(resolve, reject) {
            return Promise.resolve(value).then(resolve, reject);
        }
    };
}

// Set mocks before requiring the controller because its imports
// are destructured when the module is loaded.
tenantModels.getUserModel = () => ({
    findById(id) {
        state.findUserId = id;
        return query(state.user);
    },
    countDocuments(filter) {
        state.adminCountFilter = filter;
        return query(state.remainingAdmins);
    }
});

tenantModels.getRoleModel = () => ({
    findOne(filter) {
        state.adminRoleFilter = filter;
        return query(state.adminRole);
    },
    findOneAndUpdate(filter, update, options) {
        state.lockFilter = filter;
        state.lockUpdate = update;
        state.lockOptions = options;

        const matchedRole = [state.role, state.adminRole].find(
            role => role && String(role._id) === String(filter._id)
        );

        if (!matchedRole) return Promise.resolve(null);

        matchedRole.activityVersion += update.$inc.activityVersion;
        state.lockedRole = matchedRole;
        return Promise.resolve(matchedRole);
    }
});

tenantModels.getAuditLogModel = () => ({
    create(records, options) {
        state.auditRecords = records;
        state.auditOptions = options;

        if (state.auditFailure) {
            throw new Error("Simulated audit failure");
        }

        return Promise.resolve(records);
    }
});

const controller = require("../../../controllers/user.controller");

function makeConnection() {
    return {
        readyState: 1,

        async startSession() {
            state.sessionStarted += 1;

            const session = {
                async withTransaction(callback) {
                    state.transactionStarted += 1;

                    const userSnapshot = state.user
                        ? { ...state.user }
                        : null;
                    const roleSnapshot = state.role
                        ? { ...state.role }
                        : null;
                    const adminRoleSnapshot = state.adminRole
                        ? { ...state.adminRole }
                        : null;
                    const auditSnapshot = state.auditRecords;

                    try {
                        await callback(session);
                        state.transactionCommitted += 1;
                    } catch (error) {
                        state.user = userSnapshot;
                        state.role = roleSnapshot;
                        state.adminRole = adminRoleSnapshot;
                        state.auditRecords = auditSnapshot;
                        throw error;
                    }
                },

                async endSession() {
                    state.sessionEnded += 1;
                }
            };

            return session;
        }
    };
}

function req(overrides = {}) {
    return {
        params: { id: USER_ID.toString() },
        body: { roleId: ROLE_ID.toString() },
        user: { userId: ACTOR_ID.toString() },
        tenantConnection: makeConnection(),
        ...overrides
    };
}

beforeEach(() => {
    state.user = makeUser();
    state.role = makeRole();
    state.adminRole = makeRole({
        _id: ADMIN_ROLE_ID,
        slug: "admin",
        name: "Admin"
    });
    state.remainingAdmins = 1;
    state.adminRoleFilter = null;
    state.adminCountFilter = null;
    state.lockedRole = null;
    state.auditRecords = null;
    state.auditOptions = null;
    state.userSaveOptions = null;
    state.savedUser = null;
    state.findUserId = null;
    state.querySession = null;
    state.lockFilter = null;
    state.lockUpdate = null;
    state.lockOptions = null;
    state.sessionStarted = 0;
    state.transactionStarted = 0;
    state.transactionCommitted = 0;
    state.sessionEnded = 0;
    state.auditFailure = false;
    state.userSaveFailure = false;
});

test("assigns an active role and creates an audit record", async () => {
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(String(state.savedUser.roleId), ROLE_ID.toString());
    assert.equal(state.savedUser.role, "manager");
    assert.equal(state.auditRecords.length, 1);
    assert.equal(state.auditRecords[0].action, "USER_ROLE_CHANGED");
    assert.equal(state.auditRecords[0].targetType, "User");
    assert.equal(state.auditRecords[0].actorId, ACTOR_ID.toString());
});

test("rejects malformed user and role IDs", async () => {
    for (const input of [
        { params: { id: "invalid" }, body: { roleId: ROLE_ID.toString() } },
        { params: { id: USER_ID.toString() }, body: { roleId: "invalid" } }
    ]) {
        const res = makeResponse();

        await controller.assignUserRole(req(input), res);

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "INVALID_ROLE_ASSIGNMENT");
    }
});

test("returns 404 when the user does not exist", async () => {
    state.user = null;
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "USER_NOT_FOUND");
});

test("rejects an inactive user", async () => {
    state.user = makeUser({ status: "inactive" });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "USER_INACTIVE");
});

test("returns 404 when the requested role does not exist", async () => {
    state.role = null;
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "ROLE_NOT_FOUND");
});

test("rejects an inactive role", async () => {
    state.role = makeRole({ status: "inactive" });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "ROLE_NOT_FOUND");
});

test("synchronizes the legacy role field for admin roles", async () => {
    state.role = makeRole({ slug: "admin" });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(state.savedUser.role, "admin");
});

test("synchronizes the legacy role field for viewer roles", async () => {
    state.role = makeRole({ slug: "viewer" });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(state.savedUser.role, "viewer");
});

test("uses viewer as the legacy role for custom roles", async () => {
    state.role = makeRole({ slug: "billing-specialist" });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(state.savedUser.role, "viewer");
});

test("records the previous role ID in audit details", async () => {
    const previousRoleId = new mongoose.Types.ObjectId();
    state.user = makeUser({ roleId: previousRoleId });
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(
        state.auditRecords[0].details.previousRoleId,
        previousRoleId.toString()
    );
    assert.equal(
        state.auditRecords[0].details.newRoleId,
        ROLE_ID.toString()
    );
});

test("uses the same transaction session for user, role lock and audit", async () => {
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.ok(state.querySession);
    assert.equal(state.lockOptions.session, state.querySession);
    assert.equal(state.auditOptions.session, state.querySession);
    assert.equal(state.userSaveOptions.session, state.querySession);
});

test("increments the role activity version when locking it", async () => {
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.lockUpdate, {
        $inc: { activityVersion: 1 }
    });
    assert.equal(state.role.activityVersion, 1);
});

test("rolls back when audit creation fails", async () => {
    state.auditFailure = true;
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, "USER_ROLE_ASSIGNMENT_FAILED");
    assert.equal(res.body.message, "Unable to assign user role");
    assert.equal(state.user.roleId, null);
    assert.equal(state.user.role, "viewer");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
});

test("rolls back when saving the user fails", async () => {
    state.userSaveFailure = true;
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 500);
    assert.equal(state.user.roleId, null);
    assert.equal(state.user.role, "viewer");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
});

test("returns 503 when the tenant transaction is unavailable", async () => {
    const res = makeResponse();
    const request = req({
        tenantConnection: { readyState: 0 }
    });

    await controller.assignUserRole(request, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, "TENANT_TRANSACTION_UNAVAILABLE");
    assert.equal(state.sessionStarted, 0);
});

test("ends the transaction session after successful assignment", async () => {
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(state.sessionStarted, 1);
    assert.equal(state.transactionStarted, 1);
    assert.equal(state.transactionCommitted, 1);
    assert.equal(state.sessionEnded, 1);
});

test("ends the transaction session after transaction failure", async () => {
    state.auditFailure = true;
    const res = makeResponse();

    await controller.assignUserRole(req(), res);

    assert.equal(res.statusCode, 500);
    assert.equal(state.sessionStarted, 1);
    assert.equal(state.transactionStarted, 1);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});



test("deactivates an active user and creates an audit record", async () => {
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(state.user.status, "inactive");
    assert.equal(state.auditRecords.length, 1);
    assert.equal(state.auditRecords[0].action, "USER_DEACTIVATED");
    assert.equal(state.auditRecords[0].targetType, "User");
    assert.equal(state.auditRecords[0].targetId, USER_ID.toString());
    assert.equal(state.userSaveOptions.session, state.auditOptions.session);
});

test("rejects malformed user ID during deactivation", async () => {
    const res = makeResponse();

    await controller.deactivateUser(req({
        params: { id: "invalid" }
    }), res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_USER_ID");
});

test("prevents self-deactivation", async () => {
    const res = makeResponse();

    await controller.deactivateUser(req({
        params: { id: ACTOR_ID.toString() }
    }), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "SELF_DEACTIVATION_NOT_ALLOWED");
    assert.equal(state.transactionStarted, 0);
});

test("returns 404 when deactivation target does not exist", async () => {
    state.user = null;
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "USER_NOT_FOUND");
});

test("rejects deactivation of an already inactive user", async () => {
    state.user = makeUser({ status: "inactive" });
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "USER_INACTIVE");
});

test("prevents deactivation of the last active Admin", async () => {
    state.user = makeUser({
        role: "admin",
        roleId: ADMIN_ROLE_ID
    });
    state.remainingAdmins = 0;
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "LAST_ACTIVE_ADMIN");
    assert.equal(state.user.status, "active");
    assert.equal(state.auditRecords, null);
    assert.equal(String(state.lockFilter._id), ADMIN_ROLE_ID.toString());
});

test("allows Admin deactivation when another active Admin remains", async () => {
    state.user = makeUser({
        role: "admin",
        roleId: ADMIN_ROLE_ID
    });
    state.remainingAdmins = 1;
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(state.user.status, "inactive");
    assert.equal(state.auditRecords[0].action, "USER_DEACTIVATED");
    assert.equal(state.adminCountFilter.status, "active");
});

test("rolls back user deactivation when audit creation fails", async () => {
    state.auditFailure = true;
    const res = makeResponse();

    await controller.deactivateUser(req(), res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, "USER_DEACTIVATION_FAILED");
    assert.equal(state.user.status, "active");
    assert.equal(state.transactionCommitted, 0);
});
