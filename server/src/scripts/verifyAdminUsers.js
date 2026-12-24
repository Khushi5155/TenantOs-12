
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const {
    getTenantModel
} = require("../utils/tenantContext");

async function run() {
    try {
        await connectMasterDatabase();

        for (const subdomain of ["acme", "globex"]) {
            console.log("\n==========================");
            console.log("Tenant:", subdomain);

            const tenant = await Tenant.findOne({
                subdomain,
                status: "active"
            }).lean();

            if (!tenant) {
                console.log("Active tenant not found");
                continue;
            }

            const connection =
                await getTenantConnection(tenant);

            const User = getTenantModel(
                {
                    tenant,
                    tenantConnection: connection
                },
                "User",
                UserSchema
            );

            console.log("Database:", connection.name);

            const admins = await User.find({
                role: "admin"
            })
                .select("+passwordHash")
                .lean();

            console.log("Admin accounts:", admins.length);

            for (const user of admins) {
                const validHash =
                    typeof user.passwordHash === "string" &&
                    /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/
                        .test(user.passwordHash);

                console.log({
                    email: user.email,
                    status: user.status,
                    role: user.role,
                    validBcryptFormat: validHash,
                    roleId: user.roleId || null
                });
            }

            const expectedEmail =
                `admin@${subdomain}.com`;

            const expectedUser = await User.findOne({
                email: expectedEmail
            }).select("email role status").lean();

            console.log(
                "Expected admin:",
                expectedEmail
            );

            console.log(
                "Expected account exists:",
                Boolean(expectedUser)
            );

            if (expectedUser) {
                console.log(
                    "Expected account status:",
                    expectedUser.status
                );

                console.log(
                    "Expected account role:",
                    expectedUser.role
                );
            }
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
        "Verification failed:",
        error.code || error.name
    );

    process.exitCode = 1;
});
