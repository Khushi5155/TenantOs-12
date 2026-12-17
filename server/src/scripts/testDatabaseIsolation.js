
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const COLLECTION = "database_isolation_tests";

async function runTests() {
    let passed = 0;

    const pass = (message) => {
        passed++;
        console.log(`PASS: ${message}`);
    };

    const runId = randomUUID();

    const acmeId = new mongoose.Types.ObjectId();
    const globexId = new mongoose.Types.ObjectId();

    let acmeCollection;
    let globexCollection;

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

        const acmeConnection =
            await getTenantConnection(acme);

        const globexConnection =
            await getTenantConnection(globex);

        assert.equal(
            acmeConnection.db.databaseName,
            "tenantos_acme"
        );

        pass("Acme actual database binding");

        assert.equal(
            globexConnection.db.databaseName,
            "tenantos_globex"
        );

        pass("Globex actual database binding");

        assert.notStrictEqual(
            acmeConnection,
            globexConnection
        );

        pass("Separate database connection instances");

        acmeCollection =
            acmeConnection.db.collection(COLLECTION);

        globexCollection =
            globexConnection.db.collection(COLLECTION);

        await acmeCollection.insertOne({
            _id: acmeId,
            runId,
            tenantId: acme.tenantId,
            value: "Acme private record"
        });

        const acmeRecord =
            await acmeCollection.findOne({
                _id: acmeId,
                runId
            });

        assert.equal(acmeRecord.tenantId, acme.tenantId);

        pass("Acme record inserted and retrieved");

        await globexCollection.insertOne({
            _id: globexId,
            runId,
            tenantId: globex.tenantId,
            value: "Globex private record"
        });

        const globexRecord =
            await globexCollection.findOne({
                _id: globexId,
                runId
            });

        assert.equal(
            globexRecord.tenantId,
            globex.tenantId
        );

        pass("Globex record inserted and retrieved");

        assert.equal(
            await acmeCollection.findOne({
                _id: globexId
            }),
            null
        );

        pass("Acme cannot find Globex test record");

        assert.equal(
            await globexCollection.findOne({
                _id: acmeId
            }),
            null
        );

        pass("Globex cannot find Acme test record");

        const acmeRecords =
            await acmeCollection.find({ runId }).toArray();

        const globexRecords =
            await globexCollection.find({ runId }).toArray();

        assert.equal(acmeRecords.length, 1);
        assert.equal(globexRecords.length, 1);

        assert.equal(
            acmeRecords[0].tenantId,
            acme.tenantId
        );

        assert.equal(
            globexRecords[0].tenantId,
            globex.tenantId
        );

        pass("Tenant query results remain isolated");

        const crossUpdate =
            await acmeCollection.updateOne(
                { _id: globexId, runId },
                { $set: { value: "Invalid update" } }
            );

        assert.equal(crossUpdate.matchedCount, 0);

        const unchangedGlobex =
            await globexCollection.findOne({
                _id: globexId
            });

        assert.equal(
            unchangedGlobex.value,
            "Globex private record"
        );

        pass("Cross-database update does not affect Globex");

        const crossDelete =
            await globexCollection.deleteOne({
                _id: acmeId,
                runId
            });

        assert.equal(crossDelete.deletedCount, 0);

        assert.ok(
            await acmeCollection.findOne({
                _id: acmeId
            })
        );

        pass("Cross-database deletion does not affect Acme");

        assert.strictEqual(
            await getTenantConnection(acme),
            acmeConnection
        );

        pass("Connection reuse during isolation testing");

        const concurrentConnections =
            await Promise.all(
                Array.from(
                    { length: 5 },
                    () => getTenantConnection(globex)
                )
            );

        assert.ok(
            concurrentConnections.every(
                connection => connection === globexConnection
            )
        );

        pass("Concurrent requests preserve tenant connection");

        const masterRecord =
            await mongoose.connection.db
                .collection(COLLECTION)
                .findOne({ runId });

        assert.equal(masterRecord, null);

        pass("Test records are absent from master database");

    } finally {
        try {
            const cleanup = await Promise.allSettled([
                acmeCollection
                    ? acmeCollection.deleteOne({
                        _id: acmeId,
                        runId
                    })
                    : Promise.resolve(),

                globexCollection
                    ? globexCollection.deleteOne({
                        _id: globexId,
                        runId
                    })
                    : Promise.resolve()
            ]);

            assert.ok(
                cleanup.every(
                    result => result.status === "fulfilled"
                ),
                "Temporary record cleanup failed"
            );

            if (acmeCollection && globexCollection) {
                assert.equal(
                    await acmeCollection.findOne({
                        _id: acmeId,
                        runId
                    }),
                    null
                );

                assert.equal(
                    await globexCollection.findOne({
                        _id: globexId,
                        runId
                    }),
                    null
                );

                pass("Temporary isolation records cleaned up");
            }

        } finally {
            try {
                await closeAllTenantConnections();
            } finally {
                await mongoose.disconnect();
            }
        }
    }

    console.log(
        `\n${passed}/14 database isolation checks passed`
    );
}

runTests().catch((error) => {
    console.error(
        "FAIL:",
        error.code || error.name || "TEST_ERROR"
    );

    process.exitCode = 1;
});
