
const mongoose = require("mongoose");

const connectMasterDatabase =
    require("../config/database");

const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const {
    seedDefaultRoles
} = require("../services/roleSeed.service");

async function run() {
    try {
        await connectMasterDatabase();

        const targets = [
            {
                subdomain: "acme",
                databaseName: "tenantos_acme"
            },
            {
                subdomain: "globex",
                databaseName: "tenantos_globex"
            }
        ];

        // Verify both tenants before starting writes.
        const tenants = [];

        for (const target of targets) {
            const tenant = await Tenant.findOne({
                subdomain: target.subdomain,
                status: "active"
            }).lean();

            if (!tenant) {
                throw new Error(
                    `Active tenant not found: ${target.subdomain}`
                );
            }

            if (tenant.databaseName !== target.databaseName) {
                throw new Error(
                    `Unexpected database for ${target.subdomain}`
                );
            }

            tenants.push(tenant);
        }

        let totalCreated = 0;
        let totalPreserved = 0;

        for (const tenant of tenants) {
            const connection =
                await getTenantConnection(tenant);

            const result = await seedDefaultRoles({
                tenant,
                tenantConnection: connection
            });

            console.log("\n========================");
            console.log("Tenant:", tenant.companyName);
            console.log("Database:", result.database);

            console.table(result.roles);

            console.log("Created:", result.created);
            console.log("Preserved:", result.preserved);

            totalCreated += result.created;
            totalPreserved += result.preserved;
        }

        console.log("\n========================");
        console.log("Default role seeding completed");
        console.log("Tenants processed:", tenants.length);
        console.log("Total roles created:", totalCreated);
        console.log("Total roles preserved:", totalPreserved);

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
        "Role seeding failed:",
        error.code || error.name
    );

    process.exitCode = 1;
});
