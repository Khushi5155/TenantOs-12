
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

const TARGET_TENANTS = [
    {
        subdomain: "acme",
        tenantId: "tenant_acme",
        databaseName: "tenantos_acme"
    },
    {
        subdomain: "globex",
        tenantId: "tenant_globex",
        databaseName: "tenantos_globex"
    }
];

// Known original mappings before the final contract.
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

function samePermissions(first, second) {
    if (
        !Array.isArray(first) ||
        !Array.isArray(second)
    ) {
        return false;
    }

    if (first.length !== second.length) {
        return false;
    }

    if (
        new Set(first).size !== first.length ||
        new Set(second).size !== second.length
    ) {
        return false;
    }

    return first.every(
        permission => second.includes(permission)
    );
}

function isObjectId(value) {
    return Boolean(
        value &&
        value._bsontype === "ObjectId"
    );
}

async function inspectTenant(target) {
    const tenant = await Tenant.findOne({
        subdomain: target.subdomain,
        tenantId: target.tenantId,
        status: "active"
    }).lean();

    if (!tenant) {
        throw new Error(
            `Active tenant not found: ${target.subdomain}`
        );
    }

    if (
        tenant.databaseName !== target.databaseName
    ) {
        throw new Error(
            "Unexpected tenant database configuration"
        );
    }

    const connection =
        await getTenantConnection(tenant);

    if (
        connection.name !== target.databaseName ||
        connection.name === "tenantos_master"
    ) {
        throw new Error(
            "Tenant database isolation check failed"
        );
    }

    const db = connection.db;

    const report = {
        database: db.databaseName,
        roleChanges: [],
        userChanges: [],
        featureChanges: [],
        warnings: [],
        blockers: []
    };

    const collections =
        await db.listCollections().toArray();

    const collectionNames =
        collections.map(item => item.name);

    const roles = await db
        .collection("roles")
        .find({})
        .toArray();

    const users = await db
        .collection("users")
        .find({}, {
            projection: {
                _id: 1,
                role: 1,
                roleId: 1,
                status: 1
            }
        })
        .toArray();

    const roleById = new Map(
        roles.map(role => [
            String(role._id),
            role
        ])
    );

    const eligibleRoles = new Map();

    // Verify existing physical indexes.
    if (collectionNames.includes("roles")) {
        const indexes = await db
            .collection("roles")
            .indexes();

        const nameIndex = indexes.find(index =>
            index.key.name === 1 &&
            Object.keys(index.key).length === 1 &&
            index.unique === true &&
            index.collation?.locale === "en" &&
            index.collation?.strength === 2
        );

        const slugIndex = indexes.find(index =>
            index.key.slug === 1 &&
            Object.keys(index.key).length === 1 &&
            index.unique === true
        );

        if (!nameIndex) {
            report.blockers.push(
                "Case-insensitive unique role-name index missing"
            );
        }

        if (!slugIndex) {
            report.blockers.push(
                "Unique role-slug index missing"
            );
        }
    }

    // Inspect each expected system role.
    for (const definition of DEFAULT_ROLE_LIST) {
        const slug = definition.normalizedName;

        const matches = roles.filter(
            role => role.slug === slug
        );

        if (matches.length !== 1) {
            report.blockers.push(
                `Expected exactly one role: ${slug}`
            );

            continue;
        }

        const role = matches[0];

        if (
            role.isSystem !== true ||
            role.isDefault !== true
        ) {
            report.blockers.push(
                `Reserved role has unexpected flags: ${slug}`
            );

            continue;
        }

        const matchesPrevious = samePermissions(
            role.permissions,
            PREVIOUS_PERMISSIONS[slug]
        );

        const matchesFinal = samePermissions(
            role.permissions,
            definition.permissions
        );

        if (!matchesPrevious && !matchesFinal) {
            report.blockers.push(
                `Customized system role requires review: ${slug}`
            );

            continue;
        }

        const update = {};

        if (!matchesFinal) {
            update.permissions = [
                ...definition.permissions
            ];
        }

        const statusMissing =
            !Object.prototype.hasOwnProperty.call(
                role,
                "status"
            );

        if (statusMissing) {
            update.status = "active";
        } else if (role.status === "inactive") {
            report.warnings.push(
                `Inactive role preserved: ${slug}`
            );
        } else if (role.status !== "active") {
            report.blockers.push(
                `Unexpected role status: ${slug}`
            );

            continue;
        }

        const finalStatus =
            statusMissing
                ? "active"
                : role.status;

        if (finalStatus === "active") {
            eligibleRoles.set(slug, role);
        }

        report.roleChanges.push({
            roleId: String(role._id),
            slug,
            previousPermissions:
                role.permissions.length,
            finalPermissions:
                definition.permissions.length,
            removePermissions:
                role.permissions.filter(
                    key => !definition.permissions.includes(key)
                ),
            addPermissions:
                definition.permissions.filter(
                    key => !role.permissions.includes(key)
                ),
            previousStatus:
                role.status ?? "MISSING",
            finalStatus,
            action:
                Object.keys(update).length > 0
                    ? "UPDATE"
                    : "PRESERVE"
        });
    }

    // Preserve custom roles and report invalid permissions.
    for (const role of roles) {
        if (role.isSystem === true) {
            continue;
        }

        const validation = validatePermissionArray(
            role.permissions,
            {
                allowEmpty: false,
                allowDuplicates: false
            }
        );

        report.warnings.push(
            `Custom role preserved: ${role.slug}`
        );

        if (!validation.valid) {
            report.blockers.push(
                `Custom role has invalid permissions: ${role.slug}`
            );
        }
    }

    // Verify existing references and plan missing assignments.
    for (const user of users) {
        if (user.roleId !== null &&
            user.roleId !== undefined) {

            if (
                !isObjectId(user.roleId) ||
                !roleById.has(String(user.roleId))
            ) {
                report.blockers.push(
                    `Invalid existing role reference for user ${user._id}`
                );

                continue;
            }

            const assignedRole =
                roleById.get(String(user.roleId));

            if (assignedRole.status === "inactive") {
                report.warnings.push(
                    `User references an inactive role: ${user._id}`
                );
            }

            report.userChanges.push({
                userId: String(user._id),
                legacyRole: user.role,
                targetRoleId: String(user.roleId),
                action: "PRESERVE"
            });

            continue;
        }

        if (user.status !== "active") {
            report.warnings.push(
                `Inactive or unexpected user status; assignment skipped: ${user._id}`
            );

            continue;
        }

        const assignedRole =
            eligibleRoles.get(user.role);

        if (!assignedRole) {
            report.blockers.push(
                `No eligible tenant role for user ${user._id}`
            );

            continue;
        }

        report.userChanges.push({
            userId: String(user._id),
            legacyRole: user.role,
            targetRoleId: String(assignedRole._id),
            action: "ASSIGN_ROLE"
        });
    }

    // Inspect the legacy feature collection.
    if (
        collectionNames.includes("featureflags")
    ) {
        const legacyCount = await db
            .collection("featureflags")
            .countDocuments();

        if (legacyCount > 0) {
            report.blockers.push(
                "Legacy featureflags contains records; reconciliation required"
            );
        } else {
            report.warnings.push(
                "Empty legacy featureflags collection will remain untouched"
            );
        }
    }

    const existingFlags = await db
        .collection("feature_flags")
        .find({})
        .toArray();

    const seenKeys = new Set();

    for (const flag of existingFlags) {
        if (seenKeys.has(flag.key)) {
            report.blockers.push(
                `Duplicate feature flag: ${flag.key}`
            );
        }

        seenKeys.add(flag.key);

        if (
            !FEATURE_CATALOGUE.some(
                feature => feature.key === flag.key
            )
        ) {
            report.blockers.push(
                `Unexpected existing feature: ${flag.key}`
            );
        }

        if (typeof flag.enabled !== "boolean") {
            report.blockers.push(
                `Invalid enabled value: ${flag.key}`
            );
        }
    }

    for (const definition of FEATURE_CATALOGUE) {
        const existing = existingFlags.find(
            flag => flag.key === definition.key
        );

        report.featureChanges.push({
            key: definition.key,
            enabled: existing
                ? existing.enabled
                : definition.defaultEnabled,
            action: existing
                ? "PRESERVE"
                : "CREATE"
        });
    }

    return report;
}

async function run() {
    let totalBlockers = 0;

    try {
        console.log(
            "RBAC MIGRATION PREVIEW — READ ONLY"
        );

        await connectMasterDatabase();

        for (const target of TARGET_TENANTS) {
            const report =
                await inspectTenant(target);

            console.log("\n================================");
            console.log("DATABASE:", report.database);
            console.log("================================");

            console.log("\nROLE MIGRATION");
            console.table(
                report.roleChanges.map(role => ({
                    slug: role.slug,
                    roleId: role.roleId,
                    previous: role.previousPermissions,
                    final: role.finalPermissions,
                    status: role.finalStatus,
                    action: role.action
                }))
            );

            for (const role of report.roleChanges) {
                console.log(role.slug, {
                    remove: role.removePermissions,
                    add: role.addPermissions
                });
            }

            console.log("\nUSER MIGRATION");
            console.table(report.userChanges);

            console.log("\nFEATURE FLAG MIGRATION");
            console.table(report.featureChanges);

            console.log("\nWARNINGS:");
            console.log(report.warnings);

            console.log("\nBLOCKERS:");
            console.log(report.blockers);

            totalBlockers += report.blockers.length;
        }

        console.log("\n================================");
        console.log("MIGRATION PREVIEW SUMMARY");
        console.log("Tenants inspected:", TARGET_TENANTS.length);
        console.log("Total blockers:", totalBlockers);
        console.log("RBAC database writes performed: 0");

        if (totalBlockers > 0) {
            console.log("RESULT: REVIEW REQUIRED");
            process.exitCode = 1;
        } else {
            console.log("RESULT: PREVIEW PASSED");
        }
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
        "Migration preview failed:",
        error.code || error.name
    );

    process.exitCode = 1;
});
