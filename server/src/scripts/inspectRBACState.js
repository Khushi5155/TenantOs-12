
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function run() {
    try {
        await connectMasterDatabase();

        for (const subdomain of ["acme", "globex"]) {
            const tenant = await Tenant.findOne({
                subdomain,
                status: "active"
            }).lean();

            if (!tenant) {
                throw new Error("Active tenant missing");
            }

            const connection =
                await getTenantConnection(tenant);

            console.log("\n====================");
            console.log("Database:", connection.name);

            const collections =
                await connection.db.listCollections()
                    .toArray();

            const names =
                collections.map(item => item.name);

            console.log("Collections:", names);

            if (names.includes("roles")) {
                const roles = connection.db
                    .collection("roles");

                const records = await roles.find(
                    {},
                    {
                        projection: {
                            name: 1,
                            slug: 1,
                            status: 1,
                            permissions: 1,
                            isSystem: 1,
                            isDefault: 1
                        }
                    }
                ).toArray();

                console.log("Existing roles:", records);

                console.log(
                    "Role indexes:",
                    await roles.indexes()
                );
            } else {
                console.log("Roles collection not found");
            }

            for (const name of [
                "featureflags",
                "feature_flags"
            ]) {
                if (names.includes(name)) {
                    const records = await connection.db
                        .collection(name)
                        .find({}, {
                            projection: {
                                key: 1,
                                enabled: 1
                            }
                        })
                        .toArray();

                    console.log(name, records);
                }
            }

            const users = connection.db
                .collection("users");

            console.log(
                "Users without roleId:",
                await users.countDocuments({
                    roleId: null
                })
            );

            console.log(
                "Users with roleId:",
                await users.countDocuments({
                    roleId: {
                        $exists: true,
                        $ne: null
                    }
                })
            );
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
        "Inspection failed:",
        error.code || error.name
    );

    process.exitCode = 1;
});
