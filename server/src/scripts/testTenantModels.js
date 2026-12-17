
const mongoose = require("mongoose");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const { randomUUID } = require("node:crypto");

const connectMasterDatabase = require("../config/database");
const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");

const {
    getTenantConnection,
    closeAllTenantConnections
} = require("../config/tenantConnectionManager");

const {
    getTenantModel
} = require("../utils/tenantContext");

async function runTests() {
    let passed = 0;

    function pass(message) {
        passed++;
        console.log(`PASS: ${message}`);
    }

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

        const globexConnection =
            await getTenantConnection(globex);

        // Trusted contexts for database-level testing.
        const acmeRequest = {
            tenant: acme,
            tenantConnection: acmeConnection
        };

        const globexRequest = {
            tenant: globex,
            tenantConnection: globexConnection
        };

        const AcmeUser = getTenantModel(
            acmeRequest,
            "User",
            UserSchema
        );

        assert.equal(AcmeUser.modelName, "User");
        pass("Acme User model registered");

        const GlobexUser = getTenantModel(
            globexRequest,
            "User",
            UserSchema
        );

        assert.equal(GlobexUser.modelName, "User");
        pass("Globex User model registered");

        assert.notStrictEqual(AcmeUser, GlobexUser);
        pass("Independent tenant User models");

        assert.strictEqual(
            getTenantModel(acmeRequest, "User", UserSchema),
            AcmeUser
        );

        assert.strictEqual(
            getTenantModel(globexRequest, "User", UserSchema),
            GlobexUser
        );

        pass("Repeated model registration reuses existing models");

        assert.strictEqual(AcmeUser.db, acmeConnection);
        assert.equal(AcmeUser.db.name, "tenantos_acme");
        pass("Acme model bound to correct database");

        assert.strictEqual(GlobexUser.db, globexConnection);
        assert.equal(GlobexUser.db.name, "tenantos_globex");
        pass("Globex model bound to correct database");

        assert.equal(mongoose.models.User, undefined);
        pass("No global User model registration");

        assert.equal(AcmeUser.collection.name, "users");
        assert.equal(GlobexUser.collection.name, "users");
        pass("Correct users collection");

        const invalidUser = new AcmeUser({
            name: "",
            email: "invalid-email",
            role: "invalid-role"
        });

       await assert.rejects(
    () => invalidUser.validate(),
    (error) => {
        assert.equal(error.name, "ValidationError");
        assert.ok(error.errors.name);
        assert.ok(error.errors.email);
        assert.ok(error.errors.passwordHash);
        assert.ok(error.errors.role);

        return true;
    }
);

        pass("User schema validation");

        const defaultUser = new AcmeUser();

        assert.equal(defaultUser.role, "viewer");
        assert.equal(defaultUser.status, "active");

        pass("Default user role and status");

        // Temporary test users with unique identifiers.
        // Existing authentication users are not modified.
        const passwordHash = await bcrypt.hash(
            randomUUID(),
            12
        );

        for (const [name, User] of [
            ["Acme", AcmeUser],
            ["Globex", GlobexUser]
        ]) {
            const testId = new mongoose.Types.ObjectId();

            const testEmail =
                `model-test-${randomUUID()}@example.invalid`;

            try {
                await User.create({
                    _id: testId,
                    name: "Temporary Model Test",
                    email: testEmail,
                    passwordHash,
                    role: "viewer",
                    status: "inactive"
                });

                const user = await User.findById(
                    testId
                ).lean();

                assert.ok(user);
                assert.equal(user.email, testEmail);
                assert.equal(user.status, "inactive");

                pass(`${name} actual model create and read`);

                assert.equal(
                    Object.hasOwn(user, "passwordHash"),
                    false
                );

                const authUser = await User.findById(
                    testId
                ).select("+passwordHash").lean();

                assert.equal(
                    authUser.passwordHash,
                    passwordHash
                );

                pass(`${name} passwordHash field protection`);

            } finally {
                // Delete only the specific test record.
                await User.deleteOne({
                    _id: testId,
                    email: testEmail
                });

                assert.equal(
                    await User.findById(testId).lean(),
                    null
                );
            }

            pass(`${name} temporary user cleanup`);
        }

    } finally {
        try {
            await closeAllTenantConnections();
        } finally {
            await mongoose.disconnect();
        }
    }

    console.log(
        `\n${passed}/16 tenant model checks passed`
    );
}

runTests().catch((error) => {
    console.error(
        "FAIL:",
        error.code || error.name || "TEST_ERROR"
    );

    process.exitCode = 1;
});
