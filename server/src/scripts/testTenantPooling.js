
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const envPath = path.resolve(
    __dirname,
    "../config/env.js"
);

const defaults = {
    TENANT_MAX_CONNECTIONS: "20",
    TENANT_MAX_POOL_SIZE: "10",
    TENANT_MIN_POOL_SIZE: "0",
    TENANT_CONNECT_TIMEOUT_MS: "10000",
    TENANT_SERVER_SELECTION_TIMEOUT_MS: "10000",
    TENANT_WAIT_QUEUE_TIMEOUT_MS: "10000",
    TENANT_MAX_IDLE_TIME_MS: "60000"
};

function runConfigCheck(overrides = {}) {
    return spawnSync(
        process.execPath,
        [
            "-e",
            `require(${JSON.stringify(envPath)})`
        ],
        {
            env: {
                ...process.env,
                ...defaults,
                ...overrides
            },
            encoding: "utf8",
            timeout: 15000
        }
    );
}

function expectInvalid(name, overrides, expected) {
    const result = runConfigCheck(overrides);

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(expected));

    console.log(`PASS: ${name}`);
}

// Test-specific configuration.
// Only affects this Node.js process.
Object.assign(process.env, defaults, {
    TENANT_MAX_CONNECTIONS: "1",
    TENANT_MAX_POOL_SIZE: "5",
    TENANT_MIN_POOL_SIZE: "0",
    TENANT_MAX_IDLE_TIME_MS: "30000"
});

const env = require("../config/env");
const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function runTests() {
    try {
        const defaultResult = runConfigCheck();

        assert.equal(defaultResult.status, 0);
        console.log("PASS: Valid default-equivalent configuration");

        assert.equal(env.TENANT_MAX_CONNECTIONS, 1);
        assert.equal(env.TENANT_MAX_POOL_SIZE, 5);
        assert.equal(env.TENANT_MAX_IDLE_TIME_MS, 30000);

        console.log("PASS: Custom pool configuration");

        expectInvalid(
            "Zero maximum pool size rejected",
            { TENANT_MAX_POOL_SIZE: "0" },
            "Invalid TENANT_MAX_POOL_SIZE"
        );

        expectInvalid(
            "Negative minimum pool size rejected",
            { TENANT_MIN_POOL_SIZE: "-1" },
            "Invalid TENANT_MIN_POOL_SIZE"
        );

        expectInvalid(
            "Minimum pool exceeds maximum rejected",
            {
                TENANT_MIN_POOL_SIZE: "11",
                TENANT_MAX_POOL_SIZE: "10"
            },
            "TENANT_MIN_POOL_SIZE cannot exceed"
        );

        expectInvalid(
            "Invalid timeout rejected",
            { TENANT_CONNECT_TIMEOUT_MS: "abc" },
            "Invalid TENANT_CONNECT_TIMEOUT_MS"
        );

        expectInvalid(
            "Fractional pool size rejected",
            { TENANT_MAX_POOL_SIZE: "2.5" },
            "Invalid TENANT_MAX_POOL_SIZE"
        );

        expectInvalid(
            "Invalid tenant capacity rejected",
            { TENANT_MAX_CONNECTIONS: "0" },
            "Invalid TENANT_MAX_CONNECTIONS"
        );

        await connectMasterDatabase();

        const acme = await Tenant.findOne({
            subdomain: "acme"
        }).lean();

        const globex = await Tenant.findOne({
            subdomain: "globex"
        }).lean();

        assert.ok(acme);
        assert.ok(globex);

        const connection =
            await getTenantConnection(acme);

        assert.equal(connection.readyState, 1);
        await connection.db.command({ ping: 1 });

        console.log("PASS: Connection with custom pool settings");

        // Inspect actual MongoDB driver configuration.
        const options = connection.getClient().options;

        assert.equal(options.maxPoolSize, 5);
        assert.equal(options.minPoolSize, 0);
        assert.equal(options.maxIdleTimeMS, 30000);
        assert.equal(options.connectTimeoutMS, 10000);
        assert.equal(options.serverSelectionTimeoutMS, 10000);
        assert.equal(options.waitQueueTimeoutMS, 10000);

        console.log("PASS: Actual driver pool options verified");

        await assert.rejects(
            () => getTenantConnection(globex),
            { code: "TENANT_CONNECTION_LIMIT" }
        );

        console.log("PASS: Tenant capacity limit enforced");

        const reused = await getTenantConnection(acme);

        assert.strictEqual(connection, reused);
        await reused.db.command({ ping: 1 });

        console.log("PASS: Existing connection reused at capacity");

        await closeAllTenantConnections();

        const globexConnection =
            await getTenantConnection(globex);

        assert.equal(globexConnection.name, "tenantos_globex");
        assert.equal(globexConnection.readyState, 1);

        await globexConnection.db.command({ ping: 1 });

        console.log("PASS: Capacity released after cleanup");

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log("\n13/13 tenant pooling checks passed");
}

runTests().catch((error) => {
    console.error(
        "FAIL:",
        error.code || error.name || "TEST_ERROR"
    );

    process.exitCode = 1;
});
