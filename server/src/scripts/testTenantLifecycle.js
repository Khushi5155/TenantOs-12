
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    getTenantConnectionState,
    closeTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

async function runTests() {
    let passed = 0;

    const pass = (message) => {
        passed++;
        console.log(`PASS: ${message}`);
    };

    try {
        await connectMasterDatabase();

        const acme = await Tenant.findOne({
            subdomain: "acme"
        }).lean();

        const globex = await Tenant.findOne({
            subdomain: "globex"
        }).lean();

        assert.ok(acme);
        assert.ok(globex);

        assert.equal(
            getTenantConnectionState(acme.tenantId).state,
            "not_cached"
        );

        pass("Initial uncached connection state");

        const acmeConnection =
            await getTenantConnection(acme);

        const globexConnection =
            await getTenantConnection(globex);

        assert.equal(
            getTenantConnectionState(acme.tenantId).state,
            "connected"
        );

        assert.equal(acmeConnection.readyState, 1);

        pass("Connected state tracking");

        const closeResults = await Promise.all([
            closeTenantConnection(acme.tenantId),
            closeTenantConnection(acme.tenantId)
        ]);

        assert.deepEqual(closeResults, [true, true]);

        pass("Concurrent closure coordinated safely");

        assert.equal(acmeConnection.readyState, 0);

        pass("Individual tenant connection closed");

        assert.equal(
            getTenantConnectionState(acme.tenantId).cached,
            false
        );

        pass("Closed connection removed from cache");

        assert.equal(globexConnection.readyState, 1);

        await globexConnection.db.command({ ping: 1 });

        pass("Other tenant remains connected");

        assert.equal(
            await closeTenantConnection(acme.tenantId),
            false
        );

        pass("Already closed tenant handled safely");

        const recoveredAcme =
            await getTenantConnection(acme);

        assert.notStrictEqual(
            recoveredAcme,
            acmeConnection
        );

        assert.equal(recoveredAcme.readyState, 1);

        await recoveredAcme.db.command({ ping: 1 });

        pass("Closed tenant connection recreated");

        // Simulate connection state notifications.
        // This is not a real network outage.
        recoveredAcme.emit("disconnected");

        assert.equal(
            getTenantConnectionState(acme.tenantId).state,
            "disconnected"
        );

        pass("Disconnection event tracked");

        recoveredAcme.emit("reconnected");

        assert.equal(
            getTenantConnectionState(acme.tenantId).state,
            "connected"
        );

        pass("Reconnection event tracked");

        const firstCleanup =
            closeAllTenantConnections();

        const secondCleanup =
            closeAllTenantConnections();

        assert.strictEqual(
            firstCleanup,
            secondCleanup
        );

        await Promise.all([
            firstCleanup,
            secondCleanup
        ]);

        pass("Concurrent global cleanup coordinated");

        assert.equal(recoveredAcme.readyState, 0);
        assert.equal(globexConnection.readyState, 0);

        assert.equal(
            getTenantConnectionState(acme.tenantId).cached,
            false
        );

        assert.equal(
            getTenantConnectionState(globex.tenantId).cached,
            false
        );

        pass("All managed connections closed and removed");

        const finalConnection =
            await getTenantConnection(globex);

        assert.equal(finalConnection.readyState, 1);

        await finalConnection.db.command({ ping: 1 });

        pass("Manager reusable after global cleanup");

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log(
        `\n${passed}/13 tenant lifecycle checks passed`
    );
}

runTests().catch((error) => {
    console.error("FAIL:", error.message);
    console.error(error.stack);

    process.exitCode = 1;
});
