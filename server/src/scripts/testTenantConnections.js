
const mongoose = require("mongoose");
const assert = require("node:assert/strict");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const runTests = async () => {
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

        const concurrentConnections = await Promise.all([
            getTenantConnection(acme),
            getTenantConnection(acme),
            getTenantConnection(acme)
        ]);

        const acmeConnection = concurrentConnections[0];

        assert.equal(acmeConnection.name, "tenantos_acme");
        assert.equal(acmeConnection.readyState, 1);
        await acmeConnection.db.command({ ping: 1 });

        console.log("PASS: Acme database connection");

        const globexConnection =
            await getTenantConnection(globex);

        assert.equal(globexConnection.name, "tenantos_globex");
        assert.equal(globexConnection.readyState, 1);
        await globexConnection.db.command({ ping: 1 });

        console.log("PASS: Globex database connection");

        assert.notStrictEqual(
            acmeConnection,
            globexConnection
        );

        console.log("PASS: Separate tenant connections");

        const reusedConnection =
            await getTenantConnection(acme);

        assert.strictEqual(
            acmeConnection,
            reusedConnection
        );

        console.log("PASS: Connection reuse");

        assert.ok(
            concurrentConnections.every(
                connection => connection === acmeConnection
            )
        );

        console.log("PASS: Concurrent connection protection");

        await assert.rejects(
            () => getTenantConnection({
                ...acme,
                databaseName: "tenantos_globex"
            }),
            { code: "TENANT_DATABASE_MISMATCH" }
        );

        console.log("PASS: Incorrect database rejected");

        await assert.rejects(
            () => getTenantConnection({
                ...acme,
                databaseName: "tenantos_master"
            }),
            { code: "INVALID_TENANT_CONFIGURATION" }
        );

        console.log("PASS: Master database selection rejected");

        console.log("\n7/7 initial connection tests passed");

    } catch (error) {
        console.error(
            "FAIL:",
            error.code || error.name || "TEST_ERROR"
        );

        process.exitCode = 1;

    } finally {
        try {
            await closeAllTenantConnections();
        } catch {
            console.error("Tenant connection cleanup failed");
            process.exitCode = 1;
        }

        await mongoose.disconnect();
    }
};

runTests().catch(() => {
    console.error("Test execution failed");
    process.exitCode = 1;
});
