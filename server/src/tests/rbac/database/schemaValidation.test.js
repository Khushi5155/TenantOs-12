
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomBytes, createHash } = require("crypto");

const {
    VALID_PERMISSION_KEYS
} = require("../../../constants/permissions");

const {
    DEFAULT_ROLES
} = require("../../../constants/defaultRoles");

const RoleSchema = require("../../../models/Role");
const UserSchema = require("../../../models/User");
const InvitationSchema = require("../../../models/Invitation");
const FeatureFlagSchema = require("../../../models/FeatureFlag");
const AuditLogSchema = require("../../../models/AuditLog");

// Disconnected model context for schema-only testing.
// No live MongoDB records are created or modified.
const connection = mongoose.createConnection();

const Role = connection.model("Role", RoleSchema);
const User = connection.model("User", UserSchema);

const Invitation = connection.model(
    "Invitation",
    InvitationSchema
);

const FeatureFlag = connection.model(
    "FeatureFlag",
    FeatureFlagSchema
);

const AuditLog = connection.model(
    "AuditLog",
    AuditLogSchema
);

const userId = new mongoose.Types.ObjectId();
const roleId = new mongoose.Types.ObjectId();

const validRole = {
    name: "Custom Manager",
    slug: "custom-manager",
    permissions: ["dashboard.view", "projects.view"]
};

const validUser = {
    name: "Test User",
    email: "test@example.com",
    passwordHash: "schema-test-placeholder"
};

const tokenHash = createHash("sha256")
    .update(randomBytes(32))
    .digest("hex");

const validInvitation = {
    email: " Test@Example.com ",
    roleId,
    tokenHash,
    invitedBy: userId,
    expiresAt: new Date(Date.now() + 3600000)
};

const validFeature = {
    key: "metered_billing",
    name: "Metered Billing",
    enabled: true
};

const validAudit = {
    actorId: userId,
    action: "ROLE_CREATED",
    targetType: "Role",
    targetId: roleId.toString()
};

// Permission catalogue tests

test("Catalogue contains 20 unique permissions", () => {
    assert.equal(VALID_PERMISSION_KEYS.length, 20);

    assert.equal(
        new Set(VALID_PERMISSION_KEYS).size,
        20
    );
});

test("Default roles contain 20, 6 and 3 permissions", () => {
    assert.deepEqual(
        DEFAULT_ROLES.map(role => role.permissions.length),
        [20, 6, 3]
    );
});

test("All default permissions belong to the catalogue", () => {
    for (const role of DEFAULT_ROLES) {
        assert.ok(
            role.permissions.every(key =>
                VALID_PERMISSION_KEYS.includes(key)
            )
        );
    }
});

// Role tests

test("Valid custom role passes validation", async () => {
    await new Role(validRole).validate();
});

test("Empty role name is rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            name: ""
        }).validate()
    );
});

test("Invalid role slug is rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            slug: "invalid slug!"
        }).validate()
    );
});

test("Unknown permission is rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            permissions: ["unknown.permission"]
        }).validate()
    );
});

test("Colon-notation permission is rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            permissions: ["projects:view"]
        }).validate()
    );
});

test("Duplicate permissions are rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            permissions: [
                "dashboard.view",
                "dashboard.view"
            ]
        }).validate(),
        { name: "ValidationError" }
    );
});





test("Non-array permissions are rejected", async () => {
    await assert.rejects(
        new Role({
            ...validRole,
            permissions: "dashboard.view"
        }).validate()
    );
});

// User tests

test("Legacy user remains valid without roleId", async () => {
    const user = new User(validUser);

    await user.validate();

    assert.equal(user.role, "viewer");
    assert.equal(user.roleId, null);
});

test("User accepts valid ObjectId role reference", async () => {
    const user = new User({
        ...validUser,
        roleId
    });

    await user.validate();

    assert.equal(
        user.roleId.toString(),
        roleId.toString()
    );
});

test("Malformed user roleId is rejected", async () => {
    await assert.rejects(
        new User({
            ...validUser,
            roleId: "invalid-object-id"
        }).validate()
    );
});

// Invitation tests

test("Valid invitation normalizes email", async () => {
    const invitation = new Invitation(validInvitation);

    await invitation.validate();

    assert.equal(
        invitation.email,
        "test@example.com"
    );
});

test("Invitation rejects malformed token hash", async () => {
    await assert.rejects(
        new Invitation({
            ...validInvitation,
            tokenHash: "raw-token"
        }).validate()
    );
});

test("Invitation rejects invalid status", async () => {
    await assert.rejects(
        new Invitation({
            ...validInvitation,
            status: "unknown"
        }).validate()
    );
});

test("Invitation requires a role reference", async () => {
    await assert.rejects(
        new Invitation({
            ...validInvitation,
            roleId: null
        }).validate()
    );
});

test("Invitation token hash is excluded by default", () => {
    assert.equal(
        InvitationSchema.path("tokenHash").options.select,
        false
    );
});

// Feature flag tests

test("Approved feature passes validation", async () => {
    await new FeatureFlag(validFeature).validate();
});

test("Unknown feature key is rejected", async () => {
    await assert.rejects(
        new FeatureFlag({
            ...validFeature,
            key: "unknown-feature"
        }).validate()
    );
});

test("Non-Boolean feature value is rejected", async () => {
    await assert.rejects(
        new FeatureFlag({
            ...validFeature,
            enabled: "true"
        }).validate()
    );
});

// Audit tests

test("Valid audit record passes validation", async () => {
    await new AuditLog(validAudit).validate();
});

test("Unknown audit action is rejected", async () => {
    await assert.rejects(
        new AuditLog({
            ...validAudit,
            action: "UNKNOWN_ACTION"
        }).validate()
    );
});

test("Audit record requires an actor", async () => {
    await assert.rejects(
        new AuditLog({
            ...validAudit,
            actorId: null
        }).validate()
    );
});

test("Audit details reject arbitrary secret fields", async () => {
    await assert.rejects(async () => {
        const record = new AuditLog({
            ...validAudit,
            details: {
                password: "not-allowed"
            }
        });

        await record.validate();
    });
});

after(async () => {
    await connection.destroy();
});
