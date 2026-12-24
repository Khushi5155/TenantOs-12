
const {
    test,
    before,
    after
} = require("node:test");

const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
    randomUUID,
    randomBytes
} = require("node:crypto");

const connectMasterDatabase =
    require("../../../config/database");

const Tenant =
    require("../../../models/Tenant");

const InvitationSchema =
    require("../../../models/Invitation");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../../../config/tenantConnectionManager");

const {
    getTenantModel
} = require("../../../utils/tenantContext");

const RoleSchema =
    require("../../../models/Role");

const UserSchema =
    require("../../../models/User");

const contexts = {};

const suffix =
    randomUUID().replace(/-/g, "");

const testEmail =
    `rbac-test-${suffix}@example.invalid`;

const testIds = {
    acme: [],
    globex: []
};

function createTokenHash() {
    return InvitationSchema.hashInvitationToken(
        randomBytes(32).toString("hex")
    );
}

function invitationData(
    subdomain,
    overrides = {}
) {
    const context = contexts[subdomain];

    const id = new mongoose.Types.ObjectId();

    testIds[subdomain].push(id);

    return {
        _id: id,
        email: testEmail,
        roleId: context.viewerRole._id,
        invitedBy: context.adminUser._id,
        tokenHash: createTokenHash(),

        status: "pending",

        expiresAt: new Date(
            Date.now() + 60 * 60 * 1000
        ),

        ...overrides
    };
}

before(async () => {
    await connectMasterDatabase();

    for (const subdomain of ["acme", "globex"]) {
        const tenant = await Tenant.findOne({
            subdomain,
            status: "active"
        }).lean();

        assert.ok(
            tenant,
            `Missing active tenant: ${subdomain}`
        );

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

        assert.notEqual(
            connection.name,
            "tenantos_master"
        );

        const req = {
            tenant,
            tenantConnection: connection
        };

        const Invitation = getTenantModel(
            req,
            "Invitation",
            InvitationSchema
        );

        const Role = getTenantModel(
            req,
            "Role",
            RoleSchema
        );

        const User = getTenantModel(
            req,
            "User",
            UserSchema
        );

        // Register context for safe cleanup.
        contexts[subdomain] = {
            Invitation,
            Role,
            User,
            connection
        };

        await Invitation.init();

        const viewerRole = await Role.findOne({
            slug: "viewer",
            status: "active",
            isSystem: true
        }).lean();

        const adminRole = await Role.findOne({
            slug: "admin",
            status: "active",
            isSystem: true
        }).lean();

        assert.ok(viewerRole);
        assert.ok(adminRole);

        const adminUser = await User.findOne({
            roleId: adminRole._id,
            status: "active"
        }).select("_id").lean();

        assert.ok(
            adminUser,
            "Active tenant administrator missing"
        );

        contexts[subdomain].viewerRole =
            viewerRole;

        contexts[subdomain].adminUser =
            adminUser;
    }
});

test(
    "Invitation models are tenant-scoped",
    () => {
        assert.notEqual(
            contexts.acme.Invitation,
            contexts.globex.Invitation
        );

        assert.equal(
            contexts.acme.Invitation.db.name,
            "tenantos_acme"
        );

        assert.equal(
            contexts.globex.Invitation.db.name,
            "tenantos_globex"
        );

        assert.equal(
            mongoose.models.Invitation,
            undefined
        );
    }
);

for (const subdomain of ["acme", "globex"]) {
    test(
        `${subdomain}: required partial unique index exists`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            const indexes =
                await Invitation.collection.indexes();

            const index = indexes.find(
                item =>
                    item.name ===
                    "unique_pending_invitation_email"
            );

            assert.ok(index);

            assert.equal(index.unique, true);

            assert.deepEqual(
                index.key,
                { email: 1 }
            );

            assert.deepEqual(
                index.partialFilterExpression,
                { status: "pending" }
            );
        }
    );

    test(
        `${subdomain}: valid pending invitation can be created`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            const invitation =
                await Invitation.create(
                    invitationData(subdomain)
                );

            assert.equal(
                invitation.email,
                testEmail
            );

            assert.equal(
                invitation.status,
                "pending"
            );

            assert.equal(
                invitation.isExpired(),
                false
            );
        }
    );

    test(
        `${subdomain}: duplicate pending email is rejected`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            await assert.rejects(
                Invitation.create(
                    invitationData(subdomain)
                ),
                error =>
                    error.code === 11000 &&
                    error.keyPattern?.email === 1
            );
        }
    );

    test(
        `${subdomain}: duplicate token hash is rejected`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            const existing =
                await Invitation.findOne({
                    email: testEmail,
                    status: "pending"
                }).select("+tokenHash");

            assert.ok(existing);

            await assert.rejects(
                Invitation.create(
                    invitationData(subdomain, {
                        email:
                            `token-${testEmail}`,

                        tokenHash:
                            existing.tokenHash
                    })
                ),
                error =>
                    error.code === 11000 &&
                    error.keyPattern?.tokenHash === 1
            );
        }
    );

    test(
        `${subdomain}: invitation token hash is protected`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            const invitation =
                await Invitation.findOne({
                    email: testEmail,
                    status: "pending"
                });

            assert.ok(invitation);

            assert.equal(
                invitation.tokenHash,
                undefined
            );

            const withToken =
                await Invitation.findById(
                    invitation._id
                ).select("+tokenHash");

            assert.ok(withToken.tokenHash);

            assert.equal(
                withToken.toJSON().tokenHash,
                undefined
            );

            assert.equal(
                withToken.toObject().tokenHash,
                undefined
            );
        }
    );

    test(
        `${subdomain}: revoked invitation allows reinvitation`,
        async () => {
            const { Invitation } =
                contexts[subdomain];

            const existing =
                await Invitation.findOne({
                    email: testEmail,
                    status: "pending"
                });

            assert.ok(existing);

            // Preserve historical invitation.
            existing.status = "revoked";

            await existing.save();

            const replacement =
                await Invitation.create(
                    invitationData(subdomain)
                );

            assert.equal(
                replacement.status,
                "pending"
            );

            assert.notEqual(
                String(existing._id),
                String(replacement._id)
            );

            const history =
                await Invitation.find({
                    email: testEmail
                }).lean();

            assert.equal(history.length, 2);

            assert.equal(
                history.filter(
                    item => item.status === "revoked"
                ).length,
                1
            );

            assert.equal(
                history.filter(
                    item => item.status === "pending"
                ).length,
                1
            );
        }
    );
}

test(
    "Same pending email is allowed across separate tenants",
    async () => {
        const acme =
            await contexts.acme.Invitation.findOne({
                email: testEmail,
                status: "pending"
            }).lean();

        const globex =
            await contexts.globex.Invitation.findOne({
                email: testEmail,
                status: "pending"
            }).lean();

        assert.ok(acme);
        assert.ok(globex);

        assert.notEqual(
            String(acme._id),
            String(globex._id)
        );
    }
);

test(
    "Acme cannot retrieve Globex invitation",
    async () => {
        const globex =
            await contexts.globex.Invitation.findOne({
                email: testEmail,
                status: "pending"
            }).lean();

        assert.ok(globex);

        const result =
            await contexts.acme.Invitation.findById(
                globex._id
            ).lean();

        assert.equal(result, null);
    }
);

test(
    "Globex cannot retrieve Acme invitation",
    async () => {
        const acme =
            await contexts.acme.Invitation.findOne({
                email: testEmail,
                status: "pending"
            }).lean();

        assert.ok(acme);

        const result =
            await contexts.globex.Invitation.findById(
                acme._id
            ).lean();

        assert.equal(result, null);
    }
);

test(
    "Temporary invitation records are absent from master",
    async () => {
        const masterDb =
            mongoose.connection.db;

        assert.equal(
            masterDb.databaseName,
            "tenantos_master"
        );

        const count = await masterDb
            .collection("invitations")
            .countDocuments({
                _id: {
                    $in: [
                        ...testIds.acme,
                        ...testIds.globex
                    ]
                }
            });

        assert.equal(count, 0);
    }
);

after(async () => {
    const cleanupErrors = [];

    try {
        for (const subdomain of ["acme", "globex"]) {
            const context = contexts[subdomain];

            if (!context) {
                continue;
            }

            try {
                assert.equal(
                    context.Invitation.db.name,
                    `tenantos_${subdomain}`
                );

                // Delete only records generated
                // during this test execution.
                await context.Invitation.deleteMany({
                    _id: {
                        $in: testIds[subdomain]
                    }
                });

                const remaining =
                    await context.Invitation.countDocuments({
                        _id: {
                            $in: testIds[subdomain]
                        }
                    });

                assert.equal(remaining, 0);

                console.log(
                    `PASS: ${subdomain} temporary invitations cleaned up`
                );

            } catch (error) {
                cleanupErrors.push(error);
            }
        }
    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    if (cleanupErrors.length > 0) {
        throw new AggregateError(
            cleanupErrors,
            "Invitation test cleanup failed"
        );
    }
});
