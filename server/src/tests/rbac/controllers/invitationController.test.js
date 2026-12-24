const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const tenantModels = require("../../../utils/tenantModels");
const passwordUtils = require("../../../utils/password");

const ACTOR_ID = new mongoose.Types.ObjectId();
const ROLE_ID = new mongoose.Types.ObjectId();
const INVITATION_ID = new mongoose.Types.ObjectId();
const USER_ID = new mongoose.Types.ObjectId();

const RAW_TOKEN = "a".repeat(64);
const TOKEN_HASH = crypto
    .createHash("sha256")
    .update(RAW_TOKEN)
    .digest("hex");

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

const query = (value) => ({
    select() { return this; },
    session() { return this; },
    then(resolve, reject) {
        return Promise.resolve(value).then(resolve, reject);
    }
});

const makeRole = (overrides = {}) => ({
    _id: ROLE_ID,
    slug: "manager",
    status: "active",
    activityVersion: 0,
    ...overrides
});

const makeInvitation = (overrides = {}) => ({
    _id: INVITATION_ID,
    email: "person@example.com",
    roleId: ROLE_ID,
    tokenHash: TOKEN_HASH,
    status: "pending",
    expiresAt: new Date(Date.now() + 86400000),
    invitedBy: ACTOR_ID,
    acceptedAt: null,
    save: async function () {
        state.savedInvitation = this;
        return this;
    },
    ...overrides
});

const makeConnection = () => ({
    readyState: 1,
    startSession: async () => ({
        withTransaction: async (callback) => {
            state.transactionStarted++;

            const snapshot = {
                invitations: [...state.invitations],
                users: [...state.users],
                audits: [...state.auditEntries],
                invitationStatus: state.invitation?.status,
                acceptedAt: state.invitation?.acceptedAt,
                roleActivityVersion: state.role?.activityVersion
            };

            try {
                await callback();
                state.transactionCommitted++;
            } catch (error) {
                state.invitations = snapshot.invitations;
                state.users = snapshot.users;
                state.auditEntries = snapshot.audits;

                if (state.invitation) {
                    state.invitation.status = snapshot.invitationStatus;
                    state.invitation.acceptedAt = snapshot.acceptedAt;
                }

                if (state.role) {
                    state.role.activityVersion = snapshot.roleActivityVersion;
                }

                throw error;
            }
        },
        endSession: async () => {
            state.sessionEnded++;
        }
    })
});

tenantModels.getRoleModel = () => ({
    findOneAndUpdate: (filter, update, options) => {
        state.lockFilter = filter;
        state.lockUpdate = update;
        state.lockOptions = options;

        if (!state.role) return query(null);

        state.role.activityVersion += update.$inc.activityVersion;
        return query(state.role);
    }
});

tenantModels.getUserModel = () => ({
    findOne: (filter) => {
        state.userFilter = filter;
        return query(state.existingUser);
    },
    create: async (documents, options) => {
        state.userCreateOptions = options;
        state.createdUserData = documents[0];

        const user = {
            _id: USER_ID,
            ...documents[0]
        };

        state.users.push(user);
        return [user];
    }
});

tenantModels.getInvitationModel = () => ({
    findOne: (filter) => {
        state.invitationFilter = filter;

        if (filter.tokenHash) {
            return query(state.acceptInvitationLookup);
        }

        if (state.pendingInvitation?.status === "expired") {
            return query(null);
        }

        return query(state.pendingInvitation);
    },
    create: async (documents, options) => {
        state.invitationCreateOptions = options;

        if (state.duplicateKeyFailure) {
            const error = new Error("duplicate");
            error.code = 11000;
            throw error;
        }

        state.createdInvitationData = documents[0];

        const invitation = {
            _id: INVITATION_ID,
            ...documents[0]
        };

        state.invitations.push(invitation);
        return [invitation];
    },
    findById: (id) => {
        state.findInvitationId = id;
        return query(state.invitation);
    }
});

tenantModels.getAuditLogModel = () => ({
    create: async (documents, options) => {
        state.auditOptions = options;

        if (state.auditFailure) {
            throw new Error("Simulated audit storage failure");
        }

        state.auditEntries.push(...documents);
        return documents;
    }
});

passwordUtils.hashPassword = async (password) => {
    state.passwordInput = password;
    return "test-bcrypt-password-hash";
};

const controller = require("../../../controllers/invitation.controller");

const req = (overrides = {}) => ({
    body: {},
    params: { id: INVITATION_ID.toString() },
    user: { userId: ACTOR_ID.toString() },
    tenantConnection: makeConnection(),
    ...overrides
});

beforeEach(() => {
    state.role = makeRole();
    state.invitation = makeInvitation();
    state.acceptInvitationLookup = state.invitation;
    state.pendingInvitation = null;
    state.existingUser = null;
    state.users = [];
    state.invitations = [];
    state.auditEntries = [];
    state.auditFailure = false;
    state.duplicateKeyFailure = false;
    state.transactionStarted = 0;
    state.transactionCommitted = 0;
    state.sessionEnded = 0;
    state.lockFilter = null;
    state.lockUpdate = null;
    state.lockOptions = null;
    state.createdInvitationData = null;
    state.createdUserData = null;
    state.invitationCreateOptions = null;
    state.userCreateOptions = null;
    state.auditOptions = null;
    state.passwordInput = null;
    state.savedInvitation = null;
});

test("creates invitation with normalized email and hashed token", async () => {
    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "  Person@Example.com ",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.invitation.email, "person@example.com");
    assert.equal(res.body.data.invitation.status, "pending");
    assert.equal(res.body.data.token.length, 64);

    assert.equal(state.createdInvitationData.email, "person@example.com");
    assert.equal(
        state.createdInvitationData.tokenHash,
        crypto.createHash("sha256").update(res.body.data.token).digest("hex")
    );

    assert.equal(state.createdInvitationData.invitedBy, ACTOR_ID.toString());
    assert.equal(state.auditEntries[0].action, "USER_INVITED");
    assert.equal(state.transactionCommitted, 1);
    assert.equal(state.sessionEnded, 1);
});

test("rejects invalid invitation request bodies", async () => {
    const invalidBodies = [
        {},
        { email: "invalid", roleId: ROLE_ID.toString() },
        { email: "person@example.com", roleId: 123 },
        { email: "person@example.com", roleId: "" }
    ];

    for (const body of invalidBodies) {
        const res = makeResponse();

        await controller.createInvitation(req({ body }), res);

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "INVALID_INVITATION_BODY");
    }

    assert.equal(state.transactionStarted, 0);
});

test("returns 404 when requested role does not exist", async () => {
    state.role = null;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "ROLE_NOT_FOUND");
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("rejects invitation for inactive role", async () => {
    state.role = makeRole({ status: "inactive" });

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "ROLE_NOT_FOUND");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("rejects invitation when user already exists", async () => {
    state.existingUser = { _id: USER_ID };

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "USER_ALREADY_EXISTS");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("expires an old pending invitation before creating a replacement", async () => {
    const expiredInvitation = makeInvitation({
        expiresAt: new Date(Date.now() - 60000)
    });

    state.invitation = expiredInvitation;
    state.pendingInvitation = expiredInvitation;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(expiredInvitation.status, "expired");
    assert.equal(state.invitations.length, 1);
    assert.equal(state.invitations[0].status, "pending");
    assert.equal(state.auditEntries.length, 2);
    assert.equal(state.auditEntries[0].action, "INVITATION_EXPIRED");
    assert.equal(state.transactionStarted, 2);
    assert.equal(state.transactionCommitted, 2);
    assert.equal(state.sessionEnded, 2);
});

test("rolls back invitation expiry when audit writing fails", async () => {
    const expiredInvitation = makeInvitation({
        expiresAt: new Date(Date.now() - 60000)
    });

    state.invitation = expiredInvitation;
    state.pendingInvitation = expiredInvitation;
    state.auditFailure = true;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 500);
    assert.equal(expiredInvitation.status, "pending");
    assert.equal(state.invitations.length, 0);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("does not expire a pending invitation that is still valid", async () => {
    const activeInvitation = makeInvitation({
        expiresAt: new Date(Date.now() + 86400000)
    });

    state.invitation = activeInvitation;
    state.pendingInvitation = activeInvitation;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "INVITATION_ALREADY_PENDING");
    assert.equal(activeInvitation.status, "pending");
    assert.equal(state.transactionStarted, 1);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("rejects duplicate pending invitation", async () => {
    state.pendingInvitation = { _id: INVITATION_ID };

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "INVITATION_ALREADY_PENDING");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("returns safe conflict response for duplicate database key", async () => {
    state.duplicateKeyFailure = true;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "INVITATION_ALREADY_EXISTS");
    assert.equal(res.body.message, "Unable to complete invitation operation");
});

test("rejects malformed invitation acceptance input", async () => {
    const invalidBodies = [
        {},
        { token: "bad", name: "Person", password: "password123" },
        { token: RAW_TOKEN, name: "A", password: "password123" },
        { token: RAW_TOKEN, name: "Person", password: "short" }
    ];

    for (const body of invalidBodies) {
        const res = makeResponse();

        await controller.acceptInvitation(req({ body }), res);

        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "INVALID_INVITATION_ACCEPTANCE");
    }

    assert.equal(state.transactionStarted, 0);
});

test("accepts valid invitation and creates tenant user", async () => {
    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            body: {
                token: RAW_TOKEN,
                name: "  New Person  ",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.user.name, "New Person");
    assert.equal(res.body.data.user.email, "person@example.com");
    assert.equal(res.body.data.user.role, "manager");
    assert.equal(res.body.data.user.roleId, ROLE_ID);

    assert.equal(state.passwordInput, "securePassword123");
    assert.equal(state.createdUserData.passwordHash, "test-bcrypt-password-hash");
    assert.equal(state.createdUserData.status, "active");
    assert.equal(state.invitation.status, "accepted");
    assert.ok(state.invitation.acceptedAt instanceof Date);

    assert.equal(state.auditEntries[0].action, "INVITATION_ACCEPTED");
    assert.equal(state.auditEntries[0].actorId, ACTOR_ID);
    assert.equal(state.transactionCommitted, 1);
    assert.equal(state.sessionEnded, 1);
});

test("uses viewer legacy role for custom roles", async () => {
    state.role = makeRole({ slug: "custom-support" });

    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.user.role, "viewer");
});

test("rejects invalid, expired or already used invitation", async () => {
    state.acceptInvitationLookup = null;

    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVITATION_INVALID_OR_EXPIRED");
});

test("rejects acceptance when invitation role is unavailable", async () => {
    state.role = null;

    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVITATION_ROLE_UNAVAILABLE");
    assert.equal(state.role, null);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("rejects acceptance when account already exists", async () => {
    state.existingUser = { _id: USER_ID };

    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "USER_ALREADY_EXISTS");
    assert.equal(state.role.activityVersion, 0);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});

test("rejects malformed invitation identifier during revocation", async () => {
    const res = makeResponse();

    await controller.revokeInvitation(
        req({ params: { id: "invalid-id" } }),
        res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_INVITATION_ID");
    assert.equal(state.transactionStarted, 0);
});

test("returns 404 when invitation does not exist during revocation", async () => {
    state.invitation = null;

    const res = makeResponse();

    await controller.revokeInvitation(req(), res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, "INVITATION_NOT_FOUND");
});

test("rejects revocation of non-pending invitation", async () => {
    state.invitation = makeInvitation({ status: "accepted" });

    const res = makeResponse();

    await controller.revokeInvitation(req(), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "INVITATION_NOT_PENDING");
});

test("rolls back revocation when the invitation role is missing", async () => {
    state.role = null;

    const res = makeResponse();

    await controller.revokeInvitation(req(), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "INVITATION_ROLE_NOT_FOUND");
    assert.equal(state.invitation.status, "pending");
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
    assert.equal(state.auditEntries.length, 0);
});

test("revokes pending invitation and writes audit record", async () => {
    const res = makeResponse();

    await controller.revokeInvitation(req(), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(state.invitation.status, "revoked");
    assert.equal(state.auditEntries[0].action, "INVITATION_REVOKED");
    assert.equal(state.transactionCommitted, 1);
    assert.equal(state.sessionEnded, 1);
});

test("returns 503 when tenant transaction is unavailable", async () => {
    const res = makeResponse();

    await controller.createInvitation(
        req({
            tenantConnection: { readyState: 0 },
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, "TENANT_TRANSACTION_UNAVAILABLE");
});

test("does not report success when audit storage fails", async () => {
    state.auditFailure = true;

    const res = makeResponse();

    await controller.createInvitation(
        req({
            body: {
                email: "person@example.com",
                roleId: ROLE_ID.toString()
            }
        }),
        res
    );

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, false);
    assert.equal(res.body.message, "Unable to complete invitation operation");
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
    assert.equal(state.auditEntries.length, 0);
});

test("uses invitation creator as audit actor during public acceptance", async () => {
    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            user: undefined,
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(state.auditEntries[0].actorId, ACTOR_ID);
});

test("returns safe 500 when audit actor is missing", async () => {
    state.invitation = makeInvitation({ invitedBy: null });
    state.acceptInvitationLookup = state.invitation;

    const res = makeResponse();

    await controller.acceptInvitation(
        req({
            user: undefined,
            body: {
                token: RAW_TOKEN,
                name: "New Person",
                password: "securePassword123"
            }
        }),
        res
    );

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, false);
    assert.equal(state.transactionCommitted, 0);
    assert.equal(state.sessionEnded, 1);
});
