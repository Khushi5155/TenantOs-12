
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const {
    DEFAULT_ROLE_LIST
} = require("../constants/defaultRolePermissions");

const {
    VALID_PERMISSION_KEYS,
    validatePermissionArray
} = require("../constants/permissions");

const {
    FEATURE_CATALOGUE
} = require("../constants/features");

const APPLY = process.argv.includes("--apply");

const TARGETS = [
    {
        subdomain: "acme",
        tenantId: "tenant_acme",
        databaseName: "tenantos_acme",
        roleIds: {
            admin: "6b27a3559c31ae396f90e589",
            manager: "6b27a3559c31ae396f90e58a",
            viewer: "6b27a3559c31ae396f90e58b"
        },
        adminUserId: "6b1d7f5a552767f3a153101b"
    },
    {
        subdomain: "globex",
        tenantId: "tenant_globex",
        databaseName: "tenantos_globex",
        roleIds: {
            admin: "6b27a3579c31ae396f90e58c",
            manager: "6b27a3579c31ae396f90e58d",
            viewer: "6b27a3589c31ae396f90e58e"
        },
        adminUserId: "6b1d7f5c552767f3a153101c"
    }
];

const PREVIOUS_PERMISSIONS = {
    admin: [...VALID_PERMISSION_KEYS],

    manager: [
        "dashboard.view",
        "users.view",
        "projects.view",
        "projects.create",
        "projects.update",
        "billing.view",
        "settings.view"
    ],

    viewer: [
        "dashboard.view",
        "projects.view",
        "billing.view"
    ]
};

const objectId = value =>
    new mongoose.Types.ObjectId(value);

function ensure(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function samePermissions(first, second) {
    return (
        Array.isArray(first) &&
        Array.isArray(second) &&
        first.length === second.length &&
        new Set(first).size === first.length &&
        new Set(second).size === second.length &&
        first.every(key => second.includes(key))
    );
}

function isObjectId(value) {
    return Boolean(
        value &&
        value._bsontype === "ObjectId"
    );
}

async function getContext(target) {
    const tenant = await Tenant.findOne({
        subdomain: target.subdomain,
        tenantId: target.tenantId,
        status: "active"
    }).lean();

    ensure(
        tenant,
        `Active tenant missing: ${target.subdomain}`
    );

    ensure(
        tenant.databaseName === target.databaseName,
        "Tenant registry database mismatch"
    );

    const connection =
        await getTenantConnection(tenant);

    ensure(
        connection.readyState === 1,
        "Tenant connection unavailable"
    );

    ensure(
        connection.name === target.databaseName &&
        connection.db.databaseName === target.databaseName &&
        connection.name !== "tenantos_master",
        "Tenant isolation violation"
    );

    return {
        target,
        connection,
        db: connection.db
    };
}

async function verifyRoleIndexes(db) {
    const indexes = await db
        .collection("roles")
        .indexes();

    const nameIndex = indexes.find(index =>
        index.key.name === 1 &&
        Object.keys(index.key).length === 1 &&
        index.unique === true &&
        !index.sparse &&
        !index.partialFilterExpression &&
        index.collation?.locale === "en" &&
        index.collation?.strength === 2
    );

    const slugIndex = indexes.find(index =>
        index.key.slug === 1 &&
        Object.keys(index.key).length === 1 &&
        index.unique === true &&
        !index.sparse &&
        !index.partialFilterExpression
    );

    ensure(
        nameIndex,
        "Required case-insensitive role-name index missing"
    );

    ensure(
        slugIndex,
        "Required unique role-slug index missing"
    );
}

async function buildPlan(context, session) {
    const { target, db } = context;

    const options = session
        ? { session }
        : {};

    const roles = db.collection("roles");
    const users = db.collection("users");
    const features = db.collection("feature_flags");

    const existingRoles =
        await roles.find({}, options).toArray();

    const existingUsers =
        await users.find({}, {
            ...options,
            projection: {
                _id: 1,
                role: 1,
                roleId: 1,
                status: 1
            }
        }).toArray();

    const existingFeatures =
        await features.find({}, options).toArray();

    const legacyCount = await db
        .collection("featureflags")
        .countDocuments({}, options);

    ensure(
        legacyCount === 0,
        "Legacy featureflags contains data; review required"
    );

    const plan = {
        roleUpdates: [],
        userUpdates: [],
        featureInserts: [],
        preservedRoles: [],
        preservedUsers: [],
        preservedFeatures: []
    };

    const roleById = new Map(
        existingRoles.map(role => [
            String(role._id),
            role
        ])
    );

    const finalRoles = new Map();

    // Validate the exact previously inspected roles.
    for (const definition of DEFAULT_ROLE_LIST) {
        const slug = definition.normalizedName;

        const role = roleById.get(
            target.roleIds[slug]
        );

        ensure(
            role,
            `Expected role ID missing: ${slug}`
        );

        ensure(
            role.slug === slug &&
            role.isSystem === true &&
            role.isDefault === true,
            `Unexpected role structure: ${slug}`
        );

        ensure(
            samePermissions(
                role.permissions,
                PREVIOUS_PERMISSIONS[slug]
            ) ||
            samePermissions(
                role.permissions,
                definition.permissions
            ),
            `Customized permissions detected: ${slug}`
        );

        const statusMissing =
            !Object.prototype.hasOwnProperty.call(
                role,
                "status"
            );

        ensure(
            statusMissing ||
            ["active", "inactive"].includes(role.status),
            `Invalid role status: ${slug}`
        );

        const update = {};

        if (statusMissing) {
            update.status = "active";
        }

        if (
            !samePermissions(
                role.permissions,
                definition.permissions
            )
        ) {
            update.permissions = [
                ...definition.permissions
            ];
        }

        finalRoles.set(slug, {
            ...role,
            ...update
        });

        if (Object.keys(update).length > 0) {
            const filter = {
                _id: role._id,
                slug,
                isSystem: true,
                isDefault: true,
                permissions: role.permissions,
                status: statusMissing
                    ? { $exists: false }
                    : role.status
            };

            plan.roleUpdates.push({
                slug,
                filter,
                update
            });
        } else {
            plan.preservedRoles.push(slug);
        }
    }

    // Preserve custom roles and reject unexpected
    // additional system-role records.
    for (const role of existingRoles) {
        const knownSystemRole = Object.values(
            target.roleIds
        ).includes(String(role._id));

        if (knownSystemRole) {
            continue;
        }

        ensure(
            role.isSystem !== true,
            `Unexpected system role: ${role.slug}`
        );

        ensure(
            validatePermissionArray(
                role.permissions,
                {
                    allowEmpty: false,
                    allowDuplicates: false
                }
            ).valid,
            `Invalid custom role permissions: ${role.slug}`
        );

        plan.preservedRoles.push(role.slug);
    }

    // Verify existing references.
    // Only migrate the inspected existing admin.
    let knownAdminFound = false;

    for (const user of existingUsers) {
        const isKnownAdmin =
            String(user._id) === target.adminUserId;

        if (isKnownAdmin) {
            knownAdminFound = true;
        }

        if (
            user.roleId !== null &&
            user.roleId !== undefined
        ) {
            ensure(
                isObjectId(user.roleId) &&
                roleById.has(String(user.roleId)),
                `Invalid tenant role reference: ${user._id}`
            );

            plan.preservedUsers.push(
                String(user._id)
            );

            continue;
        }

        if (!isKnownAdmin) {
            ensure(
                user.status === "inactive",
                `Unexpected unassigned user: ${user._id}`
            );

            plan.preservedUsers.push(
                String(user._id)
            );

            continue;
        }

        ensure(
            user.role === "admin" &&
            user.status === "active",
            "Existing admin identity or status changed"
        );

        const adminRole =
            finalRoles.get("admin");

        ensure(
            adminRole.status === "active",
            "Admin role is not active"
        );

        plan.userUpdates.push({
            userId: String(user._id),

            filter: {
                _id: user._id,
                role: "admin",
                status: "active",
                roleId: null
            },

            roleId: adminRole._id
        });
    }

    ensure(
        knownAdminFound,
        "Previously inspected admin user missing"
    );

    // Validate and preserve existing feature settings.
    const featureByKey = new Map();

    for (const flag of existingFeatures) {
        ensure(
            !featureByKey.has(flag.key),
            `Duplicate feature: ${flag.key}`
        );

        ensure(
            FEATURE_CATALOGUE.some(
                item => item.key === flag.key
            ),
            `Unexpected feature: ${flag.key}`
        );

        ensure(
            typeof flag.enabled === "boolean",
            `Invalid feature value: ${flag.key}`
        );

        featureByKey.set(flag.key, flag);
    }

    for (const definition of FEATURE_CATALOGUE) {
        if (featureByKey.has(definition.key)) {
            plan.preservedFeatures.push(
                definition.key
            );

            continue;
        }

        plan.featureInserts.push({
            key: definition.key,
            name: definition.name,
            description: definition.description,
            enabled: definition.defaultEnabled,
            updatedBy: null
        });
    }

    return plan;
}

function summarize(plan) {
    return {
        roleUpdates: plan.roleUpdates.length,
        userUpdates: plan.userUpdates.length,
        featureInserts: plan.featureInserts.length,
        preservedRoles: plan.preservedRoles.length,
        preservedUsers: plan.preservedUsers.length,
        preservedFeatures: plan.preservedFeatures.length
    };
}

async function ensureFeatureIndex(db) {
    // Index creation must occur outside the transaction.
    // Never drop or replace an existing index.
    await db.collection("feature_flags").createIndex(
        { key: 1 },
        { unique: true }
    );

    const indexes = await db
        .collection("feature_flags")
        .indexes();

    ensure(
        indexes.some(index =>
            index.key.key === 1 &&
            Object.keys(index.key).length === 1 &&
            index.unique === true &&
            !index.sparse &&
            !index.partialFilterExpression
        ),
        "Required feature key index missing"
    );
}

async function applyMigration(context) {
    const { db, connection } = context;

    const session =
        connection.getClient().startSession();

    let result;

    try {
        await session.withTransaction(async () => {
            // Reinspect records inside the transaction.
            const plan =
                await buildPlan(context, session);

            const now = new Date();

            const roles =
                db.collection("roles");

            const users =
                db.collection("users");

            const features =
                db.collection("feature_flags");

            for (const item of plan.roleUpdates) {
                const updateResult =
                    await roles.updateOne(
                        item.filter,
                        {
                            $set: {
                                ...item.update,
                                updatedAt: now
                            }
                        },
                        { session }
                    );

                ensure(
                    updateResult.matchedCount === 1 &&
                    updateResult.modifiedCount === 1,
                    `Role changed during migration: ${item.slug}`
                );
            }

            for (const item of plan.userUpdates) {
                const updateResult =
                    await users.updateOne(
                        item.filter,
                        {
                            $set: {
                                roleId: item.roleId,
                                updatedAt: now
                            }
                        },
                        { session }
                    );

                ensure(
                    updateResult.matchedCount === 1 &&
                    updateResult.modifiedCount === 1,
                    "User changed during migration"
                );
            }

            for (const feature of plan.featureInserts) {
                await features.insertOne(
                    {
                        ...feature,
                        createdAt: now,
                        updatedAt: now
                    },
                    { session }
                );
            }

            // Confirm that rerunning the same migration
            // would require no additional writes.
            const verification =
                await buildPlan(context, session);

            ensure(
                verification.roleUpdates.length === 0 &&
                verification.userUpdates.length === 0 &&
                verification.featureInserts.length === 0,
                "Migration verification failed"
            );

            result = summarize(plan);
        }, {
            readPreference: "primary",
            readConcern: {
                level: "snapshot"
            },
            writeConcern: {
                w: "majority"
            }
        });

        return result;
    } finally {
        await session.endSession();
    }
}

async function verifyTenant(context) {
    const { db, target } = context;

    await verifyRoleIndexes(db);

    const roles =
        db.collection("roles");

    const users =
        db.collection("users");

    const features =
        db.collection("feature_flags");

    for (const definition of DEFAULT_ROLE_LIST) {
        const slug =
            definition.normalizedName;

        const role = await roles.findOne({
            _id: objectId(target.roleIds[slug])
        });

        ensure(
            role &&
            role.slug === slug,
            `Role identity verification failed: ${slug}`
        );

        ensure(
            samePermissions(
                role.permissions,
                definition.permissions
            ),
            `Permission verification failed: ${slug}`
        );

        ensure(
            ["active", "inactive"].includes(role.status),
            `Role status verification failed: ${slug}`
        );
    }

    const admin = await users.findOne({
        _id: objectId(target.adminUserId)
    }, {
        projection: {
            role: 1,
            roleId: 1,
            status: 1
        }
    });

    ensure(
        admin &&
        admin.role === "admin" &&
        admin.status === "active" &&
        String(admin.roleId) === target.roleIds.admin,
        "Admin role assignment verification failed"
    );

    const adminRole = await roles.findOne({
        _id: admin.roleId,
        status: "active"
    });

    ensure(
        adminRole,
        "Assigned admin role is not active"
    );

    for (const definition of FEATURE_CATALOGUE) {
        const count = await features.countDocuments({
            key: definition.key
        });

        ensure(
            count === 1,
            `Feature verification failed: ${definition.key}`
        );
    }

    const otherTenant = TARGETS.find(
        item => item.tenantId !== target.tenantId
    );

    for (const id of Object.values(otherTenant.roleIds)) {
        const foreignRole = await roles.findOne({
            _id: objectId(id)
        });

        ensure(
            !foreignRole,
            "Cross-tenant role isolation failed"
        );
    }

    const repeatPlan =
        await buildPlan(context);

    ensure(
        repeatPlan.roleUpdates.length === 0 &&
        repeatPlan.userUpdates.length === 0 &&
        repeatPlan.featureInserts.length === 0,
        "Migration idempotency verification failed"
    );

    return {
        database: target.databaseName,
        roleIdsPreserved: true,
        permissionsVerified: true,
        adminRoleAssigned: true,
        featureFlagsVerified: true,
        roleIndexesPreserved: true,
        crossTenantIsolation: true,
        idempotency: true
    };
}

async function run() {
    const completedTenants = [];

    try {
        console.log(
            APPLY
                ? "RBAC MIGRATION — APPLY MODE"
                : "RBAC MIGRATION — READ ONLY"
        );

        await connectMasterDatabase();

        const masterDb =
            mongoose.connection.db;

        const masterCollectionsBefore = (
            await masterDb.listCollections()
                .toArray()
        ).map(item => item.name).sort();

        const contexts = [];

        // Preflight BOTH tenants before any migration writes.
        for (const target of TARGETS) {
            const context =
                await getContext(target);

            await verifyRoleIndexes(context.db);

            const plan =
                await buildPlan(context);

            console.log(
                "\nPreflight:",
                target.databaseName
            );

            console.table(summarize(plan));

            contexts.push(context);
        }

        if (!APPLY) {
            console.log(
                "\nRESULT: READ-ONLY PREFLIGHT PASSED"
            );

            return;
        }

        // Prepare feature indexes outside transactions.
        for (const context of contexts) {
            await ensureFeatureIndex(context.db);
        }

        const results = [];

        for (const context of contexts) {
            console.log(
                "\nApplying:",
                context.target.databaseName
            );

            const result =
                await applyMigration(context);

            completedTenants.push(
                context.target.databaseName
            );

            console.table(result);

            results.push({
                database: context.target.databaseName,
                ...result
            });
        }

        console.log("\nFINAL VERIFICATION");

        for (const context of contexts) {
            console.table(
                await verifyTenant(context)
            );
        }

        const masterCollectionsAfter = (
            await masterDb.listCollections()
                .toArray()
        ).map(item => item.name).sort();

        ensure(
            JSON.stringify(masterCollectionsBefore) ===
            JSON.stringify(masterCollectionsAfter),
            "Master collection inventory changed"
        );

        console.log("\nMIGRATION SUMMARY");
        console.table(results);

        console.log(
            "Tenants completed:",
            completedTenants.length
        );

        console.log("Records deleted: 0");
        console.log("Existing role IDs preserved");
        console.log("No RBAC writes targeted master DB");
        console.log("RESULT: MIGRATION PASSED");

    } catch (error) {
        console.error(
            "Migration failed:",
            error.code || error.name
        );

        // Internal validation errors contain no credentials.
        if (error.name === "Error" && !error.code) {
            console.error(error.message);
        }

        console.error(
            "Previously committed tenant migrations:",
            completedTenants
        );

        process.exitCode = 1;

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }
}

run().catch(error => {
    console.error(
        "Fatal migration error:",
        error.code || error.name
    );

    process.exitCode = 1;
});
