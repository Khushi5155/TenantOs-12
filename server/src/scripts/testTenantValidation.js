
const mongoose = require("mongoose");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function runTests() {
    let passed = 0;

    async function expectRejection(name, tenant, code) {
        await assert.rejects(
            () => getTenantConnection(tenant),
            { code }
        );

        passed++;
        console.log(`PASS: ${name}`);
    }

    try {
        await connectMasterDatabase();

        const acme = await Tenant.findOne({
            subdomain: "acme"
        }).lean();

        assert.ok(acme, "Acme tenant not found");

        await expectRejection(
            "Missing tenant object",
            null,
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Missing tenant ID",
            { ...acme, tenantId: "" },
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Unknown tenant",
            {
                ...acme,
                tenantId: `unknown_${randomUUID()}`
            },
            "TENANT_NOT_FOUND"
        );

        await expectRejection(
            "Inactive tenant input",
            { ...acme, status: "inactive" },
            "TENANT_INACTIVE"
        );

        await expectRejection(
            "Missing database name",
            { ...acme, databaseName: undefined },
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Empty database name",
            { ...acme, databaseName: "" },
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Invalid database naming pattern",
            { ...acme, databaseName: "invalid_database" },
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Master database selection",
            { ...acme, databaseName: "tenantos_master" },
            "INVALID_TENANT_CONFIGURATION"
        );

        await expectRejection(
            "Cross-tenant database mapping",
            { ...acme, databaseName: "tenantos_globex" },
            "TENANT_DATABASE_MISMATCH"
        );

        await expectRejection(
            "Oversized database name",
            {
                ...acme,
                databaseName: "tenantos_" + "a".repeat(70)
            },
            "INVALID_TENANT_CONFIGURATION"
        );

        const connection = await getTenantConnection(acme);

        assert.equal(connection.name, "tenantos_acme");
        assert.equal(connection.readyState, 1);

        passed++;
        console.log("PASS: Valid tenant remains accessible");

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log(`\n${passed}/11 tenant validation tests passed`);
}

runTests().catch((error) => {
    console.error("FAIL:", error.code || error.name);
    process.exitCode = 1;
});
