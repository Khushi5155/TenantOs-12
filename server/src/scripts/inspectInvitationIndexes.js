
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");

const InvitationSchema =
    require("../models/Invitation");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function run() {
    try {
        console.log("\nDECLARED SCHEMA INDEXES");

        console.dir(
            InvitationSchema.indexes(),
            { depth: null }
        );

        await connectMasterDatabase();

        for (const subdomain of ["acme", "globex"]) {

            const tenant = await Tenant.findOne({
                subdomain,
                status: "active"
            }).lean();

            if (!tenant) {
                throw new Error(
                    `Tenant missing: ${subdomain}`
                );
            }

            const connection =
                await getTenantConnection(tenant);

            if (
                connection.name !==
                    `tenantos_${subdomain}` ||
                connection.name === "tenantos_master"
            ) {
                throw new Error(
                    "Tenant database mismatch"
                );
            }

            const db = connection.db;

            const collections =
                await db.listCollections({
                    name: "invitations"
                }).toArray();

            console.log("\n====================");
            console.log("Database:", connection.name);

            if (collections.length === 0) {
                console.log(
                    "Invitations collection missing"
                );

                continue;
            }

            const invitations =
                db.collection("invitations");

            console.log("\nACTUAL INDEXES");

            console.dir(
                await invitations.indexes(),
                { depth: null }
            );

            const total =
                await invitations.countDocuments();

            const pending =
                await invitations.countDocuments({
                    status: "pending"
                });

            const duplicates =
                await invitations.aggregate([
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

            console.log("Total invitations:", total);

            console.log(
                "Pending invitations:",
                pending
            );

            console.log(
                "Duplicate pending email groups:",
                duplicates[0]?.duplicateGroups || 0
            );
        }

        console.log(
            "\nINDEX INSPECTION COMPLETED"
        );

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
        "Inspection failed:",
        error.code || error.name
    );

    process.exitCode = 1;
});
