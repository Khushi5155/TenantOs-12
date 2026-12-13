
const mongoose = require("mongoose");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const TEST_COLLECTION = "database_permission_tests";

async function testPermissions(tenant) {
    const connection = await getTenantConnection(tenant);

    assert.equal(connection.name, tenant.databaseName);

    const collection =
        connection.db.collection(TEST_COLLECTION);

    const testId = randomUUID();

    let inserted = false;

    try {
        // Verify read access to the actual users collection.
        await connection.db
            .collection("users")
            .countDocuments({});

        console.log(`PASS: ${tenant.subdomain} users read access`);

        // CREATE
        const result = await collection.insertOne({
            testId,
            tenantId: tenant.tenantId,
            value: "initial",
            createdAt: new Date()
        });

        inserted = result.acknowledged;

        assert.equal(inserted, true);
        console.log(`PASS: ${tenant.subdomain} insert permission`);

        // READ
        const record = await collection.findOne({ testId });

        assert.ok(record);
        assert.equal(record.tenantId, tenant.tenantId);

        console.log(`PASS: ${tenant.subdomain} read permission`);

        // UPDATE
        const updateResult = await collection.updateOne(
            { testId },
            { $set: { value: "updated" } }
        );

        assert.equal(updateResult.modifiedCount, 1);

        const updatedRecord = await collection.findOne({
            testId
        });

        assert.equal(updatedRecord.value, "updated");

        console.log(`PASS: ${tenant.subdomain} update permission`);

        // DELETE
        const deleteResult = await collection.deleteOne({
            testId
        });

        assert.equal(deleteResult.deletedCount, 1);

        assert.equal(
            await collection.findOne({ testId }),
            null
        );

        inserted = false;

        console.log(`PASS: ${tenant.subdomain} delete permission`);

    } finally {
        // Remove only the record created by this test.
        if (inserted) {
            await collection.deleteOne({ testId });
        }
    }
}

async function runTests() {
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

        await testPermissions(acme);
        await testPermissions(globex);

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log("\n10/10 database permission tests passed");
}

runTests().catch((error) => {
    console.error("FAIL:", error.code || error.name);
    process.exitCode = 1;
});
