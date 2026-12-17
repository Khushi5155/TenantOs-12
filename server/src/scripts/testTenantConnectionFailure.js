
const mongoose = require("mongoose");
const assert = require("node:assert/strict");

const env = require("../config/env");
const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function runTests() {
    const originalURI = env.MASTER_DATABASE_URI;

    try {
        await connectMasterDatabase();

        const acme = await Tenant.findOne({
            subdomain: "acme"
        }).lean();

        const globex = await Tenant.findOne({
            subdomain: "globex"
        }).lean();

        assert.ok(acme, "Acme tenant not found");
        assert.ok(globex, "Globex tenant not found");

        const acmeConnection =
            await getTenantConnection(acme);

        await acmeConnection.db.command({ ping: 1 });

        console.log("PASS: Initial healthy Acme connection");

        // Simulate failure only inside this test process.
        env.MASTER_DATABASE_URI =
            "mongodb://127.0.0.1:1/tenantos_master";

        try {
            await assert.rejects(
                () => getTenantConnection(globex),
                { code: "TENANT_DATABASE_UNAVAILABLE" }
            );

            console.log("PASS: Tenant connection failure handled");

            const healthyConnection =
                await getTenantConnection(acme);

            assert.strictEqual(
                healthyConnection,
                acmeConnection
            );

            await healthyConnection.db.command({ ping: 1 });

            console.log("PASS: Healthy tenant remains available");

        } finally {
            env.MASTER_DATABASE_URI = originalURI;
        }

        const recoveredConnection =
            await getTenantConnection(globex);

        assert.equal(
            recoveredConnection.name,
            "tenantos_globex"
        );

        assert.equal(
            recoveredConnection.readyState,
            1
        );

        await recoveredConnection.db.command({ ping: 1 });

        console.log("PASS: Failed connection cleanup and retry");

        const reusedConnection =
            await getTenantConnection(globex);

        assert.strictEqual(
            recoveredConnection,
            reusedConnection
        );

        console.log("PASS: Recovered connection reused");

    } finally {
        env.MASTER_DATABASE_URI = originalURI;

        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log("\n5/5 connection failure tests passed");
}

runTests().catch((error) => {
    console.error("FAIL:", error.code || error.name);
    process.exitCode = 1;
});
