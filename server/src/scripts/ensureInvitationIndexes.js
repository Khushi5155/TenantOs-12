
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const APPLY = process.argv.includes("--apply");

const INDEX_NAME =
    "unique_pending_invitation_email";

const TARGETS = [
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

function isRequiredIndex(index) {
    return (
        index.name === INDEX_NAME &&
        index.key.email === 1 &&
        Object.keys(index.key).length === 1 &&
        index.unique === true &&
        !index.sparse &&
        index.partialFilterExpression?.status === "pending" &&
        Object.keys(
            index.partialFilterExpression || {}
        ).length === 1
    );
}

async function inspectTarget(target) {
    const tenant = await Tenant.findOne({
        subdomain: target.subdomain,
        tenantId: target.tenantId,
        status: "active"
    }).lean();

    if (!tenant) {
        throw new Error(
            `Active tenant missing: ${target.subdomain}`
        );
    }

    if (tenant.databaseName !== target.databaseName) {
        throw new Error(
            "Tenant registry database mismatch"
        );
    }

    const connection =
        await getTenantConnection(tenant);

    if (
        connection.readyState !== 1 ||
        connection.name !== target.databaseName ||
        connection.db.databaseName !== target.databaseName ||
        connection.name === "tenantos_master"
    ) {
        throw new Error(
            "Tenant database isolation violation"
        );
    }

    const collection =
        connection.db.collection("invitations");

    const indexes = await collection.indexes();

    const existing = indexes.find(
        index => index.name === INDEX_NAME
    );

    if (existing && !isRequiredIndex(existing)) {
        throw new Error(
            `Conflicting named index in ${target.databaseName}`
        );
    }

    const duplicates = await collection.aggregate([
        {
            $match: {
                status: "pending"
            }
        },
        {
            $group: {
                _id: "$email",
                count: { $sum: 1 }
            }
        },
        {
            $match: {
                count: { $gt: 1 }
            }
        },
        {
            $count: "duplicateGroups"
        }
    ]).toArray();

    const duplicateGroups =
        duplicates[0]?.duplicateGroups || 0;

    if (duplicateGroups > 0) {
        throw new Error(
            `Duplicate pending invitations detected in ${target.databaseName}`
        );
    }

    return {
        target,
        collection,
        existing,
        indexesBefore: indexes.map(index => index.name),
        duplicateGroups
    };
}

async function run() {
    const completed = [];

    try {
        console.log(
            APPLY
                ? "INVITATION INDEX MIGRATION — APPLY"
                : "INVITATION INDEX MIGRATION — READ ONLY"
        );

        await connectMasterDatabase();

        const contexts = [];

        // Validate both tenants before creating indexes.
        for (const target of TARGETS) {
            const context =
                await inspectTarget(target);

            contexts.push(context);

            console.table({
                database: target.databaseName,
                duplicateGroups: context.duplicateGroups,
                action: context.existing
                    ? "PRESERVE"
                    : "CREATE"
            });
        }

        if (!APPLY) {
            console.log(
                "RESULT: INDEX PREFLIGHT PASSED"
            );

            return;
        }

        for (const context of contexts) {
            const {
                target,
                collection,
                existing,
                indexesBefore
            } = context;

            if (!existing) {
                await collection.createIndex(
                    { email: 1 },
                    {
                        name: INDEX_NAME,
                        unique: true,
                        partialFilterExpression: {
                            status: "pending"
                        }
                    }
                );
            }

            const indexesAfter =
                await collection.indexes();

            if (!indexesAfter.some(isRequiredIndex)) {
                throw new Error(
                    "Required index verification failed"
                );
            }

            const existingIndexesPreserved =
                indexesBefore.every(name =>
                    indexesAfter.some(
                        index => index.name === name
                    )
                );

            if (!existingIndexesPreserved) {
                throw new Error(
                    "Existing index preservation failed"
                );
            }

            completed.push(target.databaseName);

            console.table({
                database: target.databaseName,
                pendingInvitationIndex: true,
                existingIndexesPreserved: true,
                action: existing
                    ? "PRESERVED"
                    : "CREATED"
            });
        }

        console.log(
            "Tenants completed:",
            completed.length
        );

        console.log("Indexes dropped: 0");
        console.log("Records deleted: 0");
        console.log("No master RBAC writes targeted");

        console.log(
            "RESULT: INVITATION INDEX MIGRATION PASSED"
        );

    } catch (error) {
        console.error(
            "Index migration failed:",
            error.code || error.name
        );

        if (error.name === "Error" && !error.code) {
            console.error(error.message);
        }

        console.error(
            "Completed tenants:",
            completed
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
        "Fatal error:",
        error.code || error.name
    );

    process.exitCode = 1;
});
