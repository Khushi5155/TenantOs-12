const mongoose = require("mongoose");
const assert = require("node:assert/strict");
const connectDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

async function testUpdates() {

    let testTenant;

    try {
        await connectDatabase();

        const suffix = Date.now();

        // Create temporary tenant
        testTenant = await Tenant.create({
            tenantId: `test_update_${suffix}`,
            companyName: "Test Corporation",
            subdomain: `test-update-${suffix}`,
            databaseName: `tenantos_test_${suffix}`,
            status: "active"
        });

        // Test 1: Update branding
        const updated = await Tenant.findByIdAndUpdate(
            testTenant._id,
            {
                $set: {
                    "branding.primaryColor": "#FF5733"
                }
            },
            {
                returnDocument: "after",
                runValidators: true
            }
        );

        assert.equal(
            updated.branding.primaryColor,
            "#FF5733"
        );

        console.log("PASS: Branding updated");

        // Test 2: Update status
        const inactive = await Tenant.findByIdAndUpdate(
            testTenant._id,
            { $set: { status: "inactive" } },
            {
                returnDocument: "after",
                runValidators: true
            }
        );

        assert.equal(inactive.status, "inactive");

        console.log("PASS: Tenant status updated");

        // Test 3: Active tenant lookup
        const activeTenant = await Tenant.findOne({
            tenantId: testTenant.tenantId,
            status: "active"
        });

        assert.equal(activeTenant, null);

        console.log("PASS: Inactive tenant excluded");

        // Test 4: Tenant ID lookup
        const tenant = await Tenant.findOne({
            tenantId: testTenant.tenantId
        });

        assert.equal(
            tenant.tenantId,
            testTenant.tenantId
        );

        console.log("PASS: Tenant ID lookup working");

        console.log("\nAll 4 update tests passed!");

    } catch (error) {
        console.error("Test failed:", error.message);
        process.exitCode = 1;

    } finally {
        try {
            if (testTenant) {
                await Tenant.deleteOne({
                    _id: testTenant._id
                });

                console.log("Temporary test data removed");
            }
        } finally {
            await mongoose.disconnect();
        }
    }
}

testUpdates();