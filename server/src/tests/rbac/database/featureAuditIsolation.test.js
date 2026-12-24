
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../../../config/database");

const Tenant = require("../../../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../../../config/tenantConnectionManager");

const {
    getRoleModel,
    getUserModel,
    getFeatureFlagModel
} = require("../../../utils/tenantModels");

const {
    getAuditLogModel
} = require("../../../utils/rbacModels");

const {
    recordAudit
} = require("../../../services/audit.service");

const {
    DEFAULT_FEATURE_FLAGS
} = require("../../../constants/featureFlags");

const contexts = {};

const auditTargets = {
    acme: new mongoose.Types.ObjectId(),
    globex: new mongoose.Types.ObjectId()
};

const immutableError = error =>
    error.code === "AUDIT_LOG_IMMUTABLE" &&
    error.statusCode === 403;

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

        const FeatureFlag =
            getFeatureFlagModel(req);

        const AuditLog =
            getAuditLogModel(req);

        const Role = getRoleModel(req);
        const User = getUserModel(req);

        contexts[subdomain] = {
            req,
            connection,
            FeatureFlag,
            AuditLog,
            Role,
            User
        };

        const adminRole = await Role.findOne({
            slug: "admin",
            isSystem: true,
            status: "active"
        }).lean();

        assert.ok(adminRole);

        const adminUser = await User.findOne({
            roleId: adminRole._id,
            status: "active"
        }).select("_id").lean();

        assert.ok(adminUser);

        req.user = {
            userId: String(adminUser._id),
            tenantId: tenant.tenantId
        };

        contexts[subdomain].adminUser =
            adminUser;
    }
});

test("Feature flag models are tenant-specific", () => {
    assert.notEqual(
        contexts.acme.FeatureFlag,
        contexts.globex.FeatureFlag
    );

    assert.equal(
        contexts.acme.FeatureFlag.db.name,
        "tenantos_acme"
    );

    assert.equal(
        contexts.globex.FeatureFlag.db.name,
        "tenantos_globex"
    );

    assert.equal(
        mongoose.models.FeatureFlag,
        undefined
    );
});

test("Audit models are tenant-specific", () => {
    assert.notEqual(
        contexts.acme.AuditLog,
        contexts.globex.AuditLog
    );

    assert.equal(
        mongoose.models.AuditLog,
        undefined
    );
});

for (const subdomain of ["acme", "globex"]) {

    test(
        `${subdomain}: all approved feature flags exist`,
        async () => {
            const { FeatureFlag } =
                contexts[subdomain];

            const flags =
                await FeatureFlag.find({}).lean();

            const actualKeys =
                flags.map(flag => flag.key).sort();

            const expectedKeys =
                DEFAULT_FEATURE_FLAGS
                    .map(flag => flag.key)
                    .sort();

            assert.deepEqual(
                actualKeys,
                expectedKeys
            );

            for (const flag of flags) {
                assert.equal(
                    typeof flag.enabled,
                    "boolean"
                );
            }
        }
    );

    test(
        `${subdomain}: feature key unique index exists`,
        async () => {
            const indexes =
                await contexts[subdomain]
                    .FeatureFlag.collection.indexes();

            assert.ok(
                indexes.some(index =>
                    index.unique === true &&
                    index.key.key === 1 &&
                    Object.keys(index.key).length === 1
                )
            );
        }
    );

    test(
        `${subdomain}: duplicate feature key is rejected`,
        async () => {
            const { FeatureFlag } =
                contexts[subdomain];

            const existing =
                await FeatureFlag.findOne({
                    key: "custom_roles"
                }).lean();

            assert.ok(existing);

            const id =
                new mongoose.Types.ObjectId();

            try {
                await assert.rejects(
                    FeatureFlag.create({
                        _id: id,
                        key: existing.key,
                        name: existing.name,
                        description:
                            existing.description,
                        enabled: existing.enabled
                    }),
                    error => error.code === 11000
                );
            } finally {
                await FeatureFlag.deleteOne({
                    _id: id
                });
            }
        }
    );

    test(
        `${subdomain}: audit record is created locally`,
        async () => {
            const context = contexts[subdomain];

            const result = await recordAudit({
                req: context.req,
                action: "ROLE_CREATED",
                targetType: "Role",
                targetId: auditTargets[subdomain],
                details: {
                    roleName: "RBAC Test Fixture",
                    roleSlug: "rbac-test-fixture"
                }
            });

            assert.ok(result._id);

            context.auditId = result._id;

            const stored =
                await context.AuditLog.findById(
                    result._id
                ).lean();

            assert.ok(stored);

            assert.equal(
                stored.action,
                "ROLE_CREATED"
            );

            assert.equal(
                String(stored.actorId),
                String(context.adminUser._id)
            );

            assert.equal(
                stored.targetId,
                String(auditTargets[subdomain])
            );
        }
    );

    test(
        `${subdomain}: audit update is blocked`,
        async () => {
            const { AuditLog, auditId } =
                contexts[subdomain];

            assert.ok(auditId);

            await assert.rejects(
                AuditLog.updateOne(
                    { _id: auditId },
                    {
                        $set: {
                            action: "ROLE_DELETED"
                        }
                    }
                ),
                immutableError
            );
        }
    );

    test(
        `${subdomain}: audit replacement is blocked`,
        async () => {
            const { AuditLog, auditId } =
                contexts[subdomain];

            const existing =
                await AuditLog.findById(
                    auditId
                ).lean();

            assert.ok(existing);

            await assert.rejects(
                AuditLog.replaceOne(
                    { _id: auditId },
                    {
                        ...existing,
                        action: "ROLE_DELETED"
                    }
                ),
                immutableError
            );
        }
    );

    test(
        `${subdomain}: audit deletion is blocked`,
        async () => {
            const { AuditLog, auditId } =
                contexts[subdomain];

            await assert.rejects(
                AuditLog.deleteOne({
                    _id: auditId
                }),
                immutableError
            );

            assert.ok(
                await AuditLog.findById(auditId)
            );
        }
    );

    test(
        `${subdomain}: original audit history is preserved`,
        async () => {
            const { AuditLog, auditId } =
                contexts[subdomain];

            const record =
                await AuditLog.findById(
                    auditId
                ).lean();

            assert.ok(record);

            assert.equal(
                record.action,
                "ROLE_CREATED"
            );

            assert.equal(
                record.targetId,
                String(auditTargets[subdomain])
            );
        }
    );

    test(
        `${subdomain}: repeated connection is reused`,
        async () => {
            const { req, connection } =
                contexts[subdomain];

            assert.equal(
                await getTenantConnection(req.tenant),
                connection
            );
        }
    );
}

test("Feature flag IDs differ across tenants", async () => {
    const acme =
        await contexts.acme.FeatureFlag.findOne({
            key: "custom_roles"
        }).lean();

    const globex =
        await contexts.globex.FeatureFlag.findOne({
            key: "custom_roles"
        }).lean();

    assert.ok(acme);
    assert.ok(globex);

    assert.notEqual(
        String(acme._id),
        String(globex._id)
    );

    assert.equal(
        await contexts.acme.FeatureFlag.findById(
            globex._id
        ),
        null
    );

    assert.equal(
        await contexts.globex.FeatureFlag.findById(
            acme._id
        ),
        null
    );
});

test(
    "Globex feature update does not affect Acme",
    async () => {
        const acme = contexts.acme;
        const globex = contexts.globex;

        const acmeBefore =
            await acme.FeatureFlag.findOne({
                key: "usage_analytics"
            }).lean();

        const globexBefore =
            await globex.FeatureFlag.findOne({
                key: "usage_analytics"
            }).lean();

        assert.ok(acmeBefore);
        assert.ok(globexBefore);

        // Transaction is deliberately aborted.
        // No existing feature configuration is
        // permanently modified.
        const session =
            await globex.connection.startSession();

        try {
            session.startTransaction();

            const result =
                await globex.FeatureFlag.findOneAndUpdate(
                    { _id: globexBefore._id },
                    {
                        $set: {
                            enabled:
                                !globexBefore.enabled
                        }
                    },
                    {
                        session,
                        new: true,
                        runValidators: true
                    }
                ).lean();

            assert.equal(
                result.enabled,
                !globexBefore.enabled
            );

            const acmeAfter =
                await acme.FeatureFlag.findById(
                    acmeBefore._id
                ).lean();

            assert.equal(
                acmeAfter.enabled,
                acmeBefore.enabled
            );

        } finally {
            try {
                if (session.inTransaction()) {
                    await session.abortTransaction();
                }
            } finally {
                await session.endSession();
            }
        }

        const globexAfter =
            await globex.FeatureFlag.findById(
                globexBefore._id
            ).lean();

        assert.equal(
            globexAfter.enabled,
            globexBefore.enabled
        );
    }
);

test(
    "Acme cannot retrieve Globex audit history",
    async () => {
        assert.ok(contexts.globex.auditId);

        assert.equal(
            await contexts.acme.AuditLog.findById(
                contexts.globex.auditId
            ),
            null
        );
    }
);

test(
    "Globex cannot retrieve Acme audit history",
    async () => {
        assert.ok(contexts.acme.auditId);

        assert.equal(
            await contexts.globex.AuditLog.findById(
                contexts.acme.auditId
            ),
            null
        );
    }
);

test(
    "Master database cannot register tenant audit model",
    () => {
        assert.throws(
            () => getAuditLogModel({
                tenant: contexts.acme.req.tenant,
                tenantConnection:
                    mongoose.connection
            }),
            error =>
                error.code ===
                "TENANT_DATABASE_MISMATCH"
        );
    }
);

test(
    "Temporary audit records are absent from master",
    async () => {
        assert.equal(
            mongoose.connection.db.databaseName,
            "tenantos_master"
        );

        const count =
            await mongoose.connection.db
                .collection("auditlogs")
                .countDocuments({
                    targetId: {
                        $in: [
                            String(auditTargets.acme),
                            String(auditTargets.globex)
                        ]
                    }
                });

        assert.equal(count, 0);
    }
);

after(async () => {
    const errors = [];

    try {
        for (
            const subdomain of ["acme", "globex"]
        ) {
            const context =
                contexts[subdomain];

            if (!context) continue;

            try {
                assert.equal(
                    context.AuditLog.db.name,
                    `tenantos_${subdomain}`
                );

                // Privileged test-fixture cleanup only.
                // Native collection access bypasses
                // application-level mutation middleware.
                // Never use this in application routes.
                const filter = {
                    targetId: String(
                        auditTargets[subdomain]
                    ),
                    action: "ROLE_CREATED",
                    "details.roleSlug":
                        "rbac-test-fixture"
                };

                await context.AuditLog.collection
                    .deleteMany(filter);

                assert.equal(
                    await context.AuditLog.collection
                        .countDocuments(filter),
                    0
                );

                console.log(
                    `PASS: ${subdomain} audit fixtures cleaned up`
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

    if (errors.length) {
        throw new AggregateError(
            errors,
            "Audit fixture cleanup failed"
        );
    }
});

