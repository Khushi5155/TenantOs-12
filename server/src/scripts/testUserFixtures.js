const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const createTestUserStore = require("../fixtures/testUsers");
const { hashPassword, comparePassword } = require("../utils/password");
const { generateAccessToken, verifyAccessToken } = require("../utils/token");

async function runTests() {
    if (!process.env.TEST_USER_PASSWORD) {
        throw new Error(
            "TEST_USER_PASSWORD environment variable must be set to run auth fixture tests"
        );
    }

    const testPassword = process.env.TEST_USER_PASSWORD;

    // 1. Test-mode restriction check
    const originalNodeEnv = process.env.NODE_ENV;
    try {
        process.env.NODE_ENV = "production";
        await assert.rejects(
            () => createTestUserStore(),
            { message: "Test user fixtures are only allowed in test mode" }
        );
        console.log("PASS: Test user fixtures blocked outside test mode");
    } finally {
        process.env.NODE_ENV = originalNodeEnv;
    }

    // 2. Fixture store creation and tenant-scoped user lookups
    const store = await createTestUserStore();

    const acmeAdmin = await store.findUser("tenant_acme", "admin@acme.com");
    assert.ok(acmeAdmin);
    assert.equal(acmeAdmin.tenantId, "tenant_acme");
    assert.equal(acmeAdmin.role, "admin");
    console.log("PASS: Acme admin user found");

    const acmeViewer = await store.findUser("tenant_acme", "  VIEWER@ACME.COM  ");
    assert.ok(acmeViewer);
    assert.equal(acmeViewer.tenantId, "tenant_acme");
    assert.equal(acmeViewer.role, "viewer");
    console.log("PASS: Acme viewer user found with normalized email");

    const globexAdmin = await store.findUser("tenant_globex", "admin@globex.com");
    assert.ok(globexAdmin);
    assert.equal(globexAdmin.tenantId, "tenant_globex");
    assert.equal(globexAdmin.role, "admin");
    console.log("PASS: Globex admin user found");

    const globexViewer = await store.findUser("tenant_globex", "viewer@globex.com");
    assert.ok(globexViewer);
    assert.equal(globexViewer.tenantId, "tenant_globex");
    assert.equal(globexViewer.role, "viewer");
    console.log("PASS: Globex viewer user found");

    // 3. Cross-tenant & unknown tenant lookup rejections
    const acmeInGlobex = await store.findUser("tenant_globex", "admin@acme.com");
    assert.equal(acmeInGlobex, null);
    console.log("PASS: Acme user rejected under Globex tenantId");

    const globexInAcme = await store.findUser("tenant_acme", "admin@globex.com");
    assert.equal(globexInAcme, null);
    console.log("PASS: Globex user rejected under Acme tenantId");

    const unknownTenant = await store.findUser("tenant_unknown", "admin@acme.com");
    assert.equal(unknownTenant, null);
    console.log("PASS: Unknown tenant rejected");

    // 4. Password hashing and comparison utilities
    const fixturePasswordMatch = await comparePassword(
        testPassword,
        acmeAdmin.passwordHash
    );
    assert.equal(fixturePasswordMatch, true);

    const fixtureWrongPassword = await comparePassword(
        "WrongPassword!999",
        acmeAdmin.passwordHash
    );
    assert.equal(fixtureWrongPassword, false);

    const freshHash = await hashPassword(testPassword);
    assert.notEqual(freshHash, testPassword);
    assert.equal(await comparePassword(testPassword, freshHash), true);
    assert.equal(await comparePassword(null, freshHash), false);
    console.log("PASS: bcrypt password hashing and comparison verified");

    // 5. JWT generation, verification, and invalid/expired rejection
    const token = generateAccessToken({
        id: acmeAdmin._id,
        tenantId: acmeAdmin.tenantId,
        role: acmeAdmin.role
    });
    const decoded = verifyAccessToken(token);
    assert.equal(decoded.sub, acmeAdmin._id);
    assert.equal(decoded.tenantId, "tenant_acme");
    assert.equal(decoded.role, "admin");
    assert.equal(decoded.iss, "tenantos");
    console.log("PASS: JWT generation and verification verified");

    assert.throws(() => verifyAccessToken(`${token}tampered`));

    const expiredToken = jwt.sign(
        { tenantId: "tenant_acme", role: "admin" },
        process.env.JWT_ACCESS_SECRET,
        {
            subject: acmeAdmin._id,
            expiresIn: -10,
            issuer: "tenantos",
            algorithm: "HS256"
        }
    );
    assert.throws(
        () => verifyAccessToken(expiredToken),
        { name: "TokenExpiredError" }
    );
    console.log("PASS: Invalid and expired JWTs rejected");

    console.log("\nAll Week 1 authentication fixture & utility tests passed!");
}

runTests().catch((error) => {
    console.error("Test failed:", error.message);
    process.exitCode = 1;
});
