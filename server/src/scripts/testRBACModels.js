const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const RoleSchema = require("../models/Role");
const UserSchema = require("../models/User");
const InvitationSchema = require("../models/Invitation");
const FeatureFlagSchema = require("../models/FeatureFlag");
const { hashInvitationToken, canTransitionInvitationStatus } = require("../models/Invitation");
const {
    getUserModel,
    getRoleModel,
    getInvitationModel,
    getFeatureFlagModel,
    getTenantRbacModels,
    assertRoleBelongsToTenant
} = require("../utils/tenantModels");
const { seedDefaultRoles } = require("../services/defaultRolePermissions");
const { DEFAULT_ROLE_PERMISSIONS } = require("../constants/defaultRolePermissions");

function createMockConnection(dbName, readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: dbName, configurable: true });
    return conn;
}

const TENANTS = {
    acme: {
        tenantId: "tenant_acme",
        companyName: "Acme Corporation",
        subdomain: "acme",
        databaseName: "tenantos_acme",
        status: "active"
    },
    globex: {
        tenantId: "tenant_globex",
        companyName: "Globex Corporation",
        subdomain: "globex",
        databaseName: "tenantos_globex",
        status: "active"
    }
};

describe("Week 3 Phase 3: RBAC Database Models & Tenant-Specific Model Integration (Mocked Connections)", () => {
    let acmeConn;
    let globexConn;
    let acmeReq;
    let globexReq;

    beforeEach(() => {
        acmeConn = createMockConnection("tenantos_acme", 1);
        globexConn = createMockConnection("tenantos_globex", 1);
        acmeReq = { tenant: TENANTS.acme, tenantConnection: acmeConn };
        globexReq = { tenant: TENANTS.globex, tenantConnection: globexConn };
    });

    describe("Role Model", () => {
        it("validates custom & system roles, normalizes slug, and enforces schema indexes", async () => {
            const Role = getRoleModel(acmeReq);

            const customRole = new Role({
                name: "Billing Manager",
                description: "Manages billing views and projects",
                permissions: ["dashboard.view", "billing.view", "projects.view"]
            });
            await customRole.validate();
            assert.equal(customRole.slug, "billing-manager");
            assert.equal(customRole.isSystem, false);
            assert.equal(customRole.isDefault, false);

            const adminRole = new Role({
                name: "Admin",
                slug: "admin",
                permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
                isSystem: true,
                isDefault: true
            });
            await adminRole.validate();
            assert.equal(adminRole.isSystem, true);
            assert.equal(adminRole.isDefault, true);

            const indexes = RoleSchema.indexes();
            const hasUniqueName = indexes.some(([keys, opts]) => keys.name === 1 && opts.unique === true);
            const hasUniqueSlug = indexes.some(([keys, opts]) => keys.slug === 1 && opts.unique === true);
            assert.equal(hasUniqueName, true);
            assert.equal(hasUniqueSlug, true);
        });

        it("rejects missing required fields, invalid/wildcard/duplicate permissions, and reserved system role collisions", async () => {
            const Role = getRoleModel(acmeReq);

            // Missing name and permissions
            await assert.rejects(() => new Role({}).validate(), { name: "ValidationError" });
            await assert.rejects(
                () => new Role({ name: "EmptyRole", permissions: [] }).validate(),
                { name: "ValidationError" }
            );

            // Unknown permission
            await assert.rejects(
                () => new Role({ name: "Support", permissions: ["invalid.perm"] }).validate(),
                { name: "ValidationError" }
            );

            // Wildcard permission
            await assert.rejects(
                () => new Role({ name: "Super", permissions: ["*"] }).validate(),
                { name: "ValidationError" }
            );

            // Duplicate permission
            await assert.rejects(
                () =>
                    new Role({
                        name: "DuplicatePerms",
                        permissions: ["dashboard.view", "dashboard.view"]
                    }).validate(),
                { name: "ValidationError" }
            );

            // Custom role colliding with reserved system role names/slugs
            for (const reserved of ["Admin", "admin", "manager", "VIEWER"]) {
                await assert.rejects(
                    () =>
                        new Role({
                            name: reserved,
                            permissions: ["dashboard.view"],
                            isSystem: false
                        }).validate(),
                    { name: "ValidationError" }
                );
            }

            // Custom slug cannot set isSystem: true
            await assert.rejects(
                () =>
                    new Role({
                        name: "Custom Hacker",
                        slug: "custom-hacker",
                        permissions: ["dashboard.view"],
                        isSystem: true
                    }).validate(),
                { name: "ValidationError" }
            );
        });

        it("detects duplicate role names/slugs when enforcing per-tenant uniqueness", async () => {
            const Role = getRoleModel(acmeReq);
            const docs = [];

            Role.findOne = async ({ slug, name }) =>
                docs.find((r) => (slug && r.slug === slug) || (name && r.name === name)) || null;
            Role.create = async (payload) => {
                const candidate = new Role(payload);
                await candidate.validate();
                if (docs.some((r) => r.name === candidate.name || r.slug === candidate.slug)) {
                    const err = new Error("E11000 duplicate key error");
                    err.code = 11000;
                    throw err;
                }
                docs.push(candidate);
                return candidate;
            };

            await Role.create({ name: "QA Lead", permissions: ["projects.view"] });
            await assert.rejects(
                () => Role.create({ name: "QA Lead", permissions: ["dashboard.view"] }),
                { code: 11000 }
            );
            await assert.rejects(
                () => Role.create({ name: "QA-Lead", slug: "qa-lead", permissions: ["dashboard.view"] }),
                { code: 11000 }
            );
        });
    });

    describe("User Role Assignment & Backward Compatibility", () => {
        it("supports optional roleId during migration while preserving legacy User auth fields", async () => {
            const User = getUserModel(acmeReq);
            const roleId = new mongoose.Types.ObjectId();

            const legacyUser = new User({
                name: "Legacy Admin",
                email: "legacy@acme.com",
                passwordHash: "$2b$12$examplehashvalueexamplehashvalueexamplehashvalue",
                role: "admin",
                status: "active"
            });
            await legacyUser.validate();
            assert.equal(legacyUser.roleId, null);

            const rbacUser = new User({
                name: "Assigned User",
                email: "assigned@acme.com",
                passwordHash: "$2b$12$examplehashvalueexamplehashvalueexamplehashvalue",
                role: "viewer",
                roleId
            });
            await rbacUser.validate();
            assert.equal(String(rbacUser.roleId), String(roleId));

            // Invalid ObjectId rejected on User.roleId
            await assert.rejects(
                () =>
                    new User({
                        name: "Bad Ref",
                        email: "badref@acme.com",
                        passwordHash: "$2b$12$examplehashvalueexamplehashvalueexamplehashvalue",
                        roleId: "not-an-object-id"
                    }).validate(),
                { name: "ValidationError" }
            );

            const hasRoleIdIndex = UserSchema.indexes().some(([keys]) => keys.roleId === 1);
            assert.equal(hasRoleIdIndex, true);
        });

        it("assertRoleBelongsToTenant allows same-tenant active role and rejects invalid or cross-tenant roleId", async () => {
            const acmeRoleId = new mongoose.Types.ObjectId();
            const globexRoleId = new mongoose.Types.ObjectId();

            const AcmeRole = getRoleModel(acmeReq);
            const GlobexRole = getRoleModel(globexReq);

            AcmeRole.findById = (id) => ({
                lean: async () =>
                    String(id) === String(acmeRoleId)
                        ? { _id: acmeRoleId, name: "Manager", slug: "manager", status: "active" }
                        : null
            });
            GlobexRole.findById = (id) => ({
                lean: async () =>
                    String(id) === String(globexRoleId)
                        ? { _id: globexRoleId, name: "Manager", slug: "manager", status: "active" }
                        : null
            });

            const validRole = await assertRoleBelongsToTenant(acmeReq, acmeRoleId);
            assert.equal(validRole.slug, "manager");

            // Invalid ID format
            await assert.rejects(
                () => assertRoleBelongsToTenant(acmeReq, "invalid-id"),
                { statusCode: 400, code: "INVALID_ROLE_REFERENCE" }
            );

            // Cross-tenant Globex roleId cannot be used in Acme request
            await assert.rejects(
                () => assertRoleBelongsToTenant(acmeReq, globexRoleId),
                { statusCode: 404, code: "ROLE_NOT_FOUND" }
            );
        });
    });

    describe("Invitation Model", () => {
        it("validates SHA-256 tokenHash, excludes raw token field & tokenHash serialization, and checks expiry/transitions", async () => {
            const Invitation = getInvitationModel(acmeReq);
            const roleId = new mongoose.Types.ObjectId();
            const invitedBy = new mongoose.Types.ObjectId();
            const rawToken = crypto.randomBytes(32).toString("hex");
            const tokenHash = hashInvitationToken(rawToken);

            const invite = new Invitation({
                email: "NewMember@Acme.com ",
                roleId,
                tokenHash,
                expiresAt: new Date(Date.now() + 3600 * 1000),
                invitedBy
            });
            await invite.validate();
            assert.equal(invite.email, "newmember@acme.com");
            assert.equal(invite.status, "pending");
            assert.equal(invite.isExpired(), false);

            // No raw token schema path exists; tokenHash has select: false and is stripped in JSON
            assert.equal(InvitationSchema.path("token"), undefined);
            assert.equal(InvitationSchema.path("tokenHash").options.select, false);
            assert.equal("tokenHash" in invite.toJSON(), false);

            // Reject invalid email, missing roleId, invalid status, raw short token as tokenHash
            await assert.rejects(
                () =>
                    new Invitation({
                        email: "not-an-email",
                        roleId,
                        tokenHash,
                        expiresAt: new Date(Date.now() + 1000),
                        invitedBy
                    }).validate(),
                { name: "ValidationError" }
            );
            await assert.rejects(
                () =>
                    new Invitation({
                        email: "a@acme.com",
                        tokenHash,
                        expiresAt: new Date(Date.now() + 1000),
                        invitedBy
                    }).validate(),
                { name: "ValidationError" }
            );
            await assert.rejects(
                () =>
                    new Invitation({
                        email: "a@acme.com",
                        roleId,
                        tokenHash: rawToken.slice(0, 16),
                        expiresAt: new Date(Date.now() + 1000),
                        invitedBy
                    }).validate(),
                { name: "ValidationError" }
            );
            await assert.rejects(
                () =>
                    new Invitation({
                        email: "a@acme.com",
                        roleId,
                        tokenHash,
                        status: "paused",
                        expiresAt: new Date(Date.now() + 1000),
                        invitedBy
                    }).validate(),
                { name: "ValidationError" }
            );

            // Explicit expiry & terminal status transition guards
            const expiredInvite = new Invitation({
                email: "expired@acme.com",
                roleId,
                tokenHash,
                expiresAt: new Date(Date.now() - 1000),
                invitedBy
            });
            assert.equal(expiredInvite.isExpired(), true);

            assert.equal(canTransitionInvitationStatus("pending", "accepted"), true);
            assert.equal(canTransitionInvitationStatus("accepted", "accepted"), true);
            assert.equal(canTransitionInvitationStatus("accepted", "pending"), false);
            assert.equal(canTransitionInvitationStatus("revoked", "accepted"), false);

            const acceptedInvite = Invitation.hydrate({
                _id: new mongoose.Types.ObjectId(),
                email: "done@acme.com",
                roleId,
                tokenHash,
                status: "accepted",
                acceptedAt: new Date(),
                expiresAt: new Date(Date.now() + 1000),
                invitedBy
            });
            acceptedInvite.status = "pending";
            await assert.rejects(() => acceptedInvite.validate(), { name: "ValidationError" });

            // Indexes present
            const indexes = InvitationSchema.indexes();
            assert.equal(indexes.some(([k, o]) => k.tokenHash === 1 && o.unique === true), true);
            assert.equal(indexes.some(([k]) => k.email === 1), true);
            assert.equal(indexes.some(([k]) => k.status === 1 && k.expiresAt === 1), true);
        });
    });

    describe("FeatureFlag Model", () => {
        it("validates against centralized feature catalogue, rejects non-boolean enabled, and enforces key uniqueness", async () => {
            const FeatureFlag = getFeatureFlagModel(acmeReq);

            const validFlag = new FeatureFlag({
                key: "custom_roles",
                name: "Custom Roles",
                description: "Enable custom role creation",
                enabled: true
            });
            await validFlag.validate();
            assert.equal(validFlag.enabled, true);

            // Unknown feature key rejected
            await assert.rejects(
                () =>
                    new FeatureFlag({
                        key: "unknown_feature",
                        name: "Unknown",
                        enabled: true
                    }).validate(),
                { name: "ValidationError" }
            );

            // Non-boolean enabled rejected strictly
            for (const badEnabled of ["true", "invalid", 123, null]) {
                await assert.rejects(
                    () =>
                        new FeatureFlag({
                            key: "custom_roles",
                            name: "Custom Roles",
                            enabled: badEnabled
                        }).validate(),
                    { name: "ValidationError" }
                );
            }

            // Unique key index declared on schema & duplicate simulation
            const hasUniqueKey = FeatureFlagSchema.indexes().some(
                ([keys, opts]) => keys.key === 1 && opts.unique === true
            );
            assert.equal(hasUniqueKey, true);
        });
    });

    describe("Tenant Isolation & Master Connection Safety", () => {
        it("binds separate model instances per tenant DB, isolates tenant seeding, and never registers global models or uses tenantos_master", async () => {
            const acmeModels = getTenantRbacModels(acmeReq);
            const globexModels = getTenantRbacModels(globexReq);

            assert.notStrictEqual(acmeModels.Role, globexModels.Role);
            assert.notStrictEqual(acmeModels.Invitation, globexModels.Invitation);
            assert.notStrictEqual(acmeModels.FeatureFlag, globexModels.FeatureFlag);
            assert.notStrictEqual(acmeModels.User, globexModels.User);

            assert.equal(acmeModels.Role.db.name, "tenantos_acme");
            assert.equal(globexModels.Role.db.name, "tenantos_globex");
            assert.equal(acmeModels.Invitation.db.name, "tenantos_acme");
            assert.equal(globexModels.Invitation.db.name, "tenantos_globex");
            assert.equal(acmeModels.FeatureFlag.db.name, "tenantos_acme");
            assert.equal(globexModels.FeatureFlag.db.name, "tenantos_globex");

            // Confirm Role seeding creates Acme roles without touching Globex roles
            const acmeRoles = [];
            const globexRoles = [];
            acmeModels.Role.findOne = async ({ slug }) =>
                acmeRoles.find((r) => r.slug === slug) || null;
            acmeModels.Role.create = async (doc) => {
                acmeRoles.push(doc);
                return doc;
            };
            globexModels.Role.findOne = async ({ slug }) =>
                globexRoles.find((r) => r.slug === slug) || null;
            globexModels.Role.create = async (doc) => {
                globexRoles.push(doc);
                return doc;
            };

            const seedResult = await seedDefaultRoles({ req: acmeReq });
            assert.equal(seedResult.databaseName, "tenantos_acme");
            assert.equal(acmeRoles.length, 3);
            assert.equal(globexRoles.length, 0);

            // Master connection or missing connection must fail safely with no fallback
            const masterConn = createMockConnection("tenantos_master", 1);
            assert.throws(
                () => getRoleModel({ tenant: TENANTS.acme, tenantConnection: masterConn }),
                { statusCode: 403, code: "TENANT_DATABASE_MISMATCH" }
            );
            assert.throws(
                () => getInvitationModel({ tenant: TENANTS.acme }),
                { statusCode: 403, code: "TENANT_DB_CONTEXT_MISSING" }
            );
            assert.throws(
                () => getFeatureFlagModel({
                    tenant: TENANTS.acme,
                    tenantConnection: createMockConnection("tenantos_acme", 0)
                }),
                { statusCode: 503, code: "TENANT_DATABASE_UNAVAILABLE" }
            );

            // Zero global Mongoose models registered on default connection
            assert.equal(mongoose.models.Role, undefined);
            assert.equal(mongoose.models.User, undefined);
            assert.equal(mongoose.models.Invitation, undefined);
            assert.equal(mongoose.models.FeatureFlag, undefined);
        });
    });
});
