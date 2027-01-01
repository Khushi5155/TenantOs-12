const test = require("node:test");
const assert = require("node:assert/strict");

const { redactSensitiveText } = require("../utils/redact");

test("redacts Stripe test and live secret API keys", () => {
    const secrets = [
        "sk_test_abcdefghijklmnop123456",
        "sk_live_abcdefghijklmnop123456",
        "rk_test_abcdefghijklmnop123456",
        "rk_live_abcdefghijklmnop123456"
    ];

    for (const secret of secrets) {
        const result = redactSensitiveText(`Credential: ${secret}`);
        assert.equal(result.includes(secret), false);
        assert.ok(result.includes("[REDACTED]"));
    }
});

test("redacts Stripe webhook signing secrets", () => {
    const secret = "whsec_abcdefghijklmnop123456";
    const result = redactSensitiveText(`Webhook: ${secret}`);

    assert.equal(result.includes(secret), false);
    assert.ok(result.includes("[REDACTED]"));
});

test("redacts multiple Stripe secrets in one message", () => {
    const message =
        "API sk_test_abcdefghijklmnop123456 webhook whsec_abcdefghijklmnop123456";

    const result = redactSensitiveText(message);

    assert.equal(result.includes("sk_test_"), false);
    assert.equal(result.includes("whsec_"), false);
    assert.equal((result.match(/\[REDACTED\]/g) || []).length, 2);
});

test("preserves public Stripe publishable keys", () => {
    const publicKey = "pk_test_abcdefghijklmnop123456";
    assert.equal(redactSensitiveText(publicKey), publicKey);
});

test("continues redacting MongoDB URIs, Bearer tokens and assignments", () => {
    const message =
        "mongodb+srv://admin:db_password@cluster.example.net/test " +
        "Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature " +
        "password=my_password token=my_token";

    const result = redactSensitiveText(message);

    assert.equal(result.includes("db_password"), false);
    assert.equal(result.includes("eyJhbGciOiJIUzI1NiJ9"), false);
    assert.equal(result.includes("my_password"), false);
    assert.equal(result.includes("my_token"), false);
});

test("returns non-string values unchanged", () => {
    assert.equal(redactSensitiveText(null), null);
    assert.equal(redactSensitiveText(123), 123);
    assert.deepEqual(redactSensitiveText({ safe: true }), { safe: true });
});
