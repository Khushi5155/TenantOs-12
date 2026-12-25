const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const TenantUsageSchema =
    require("../../../models/TenantUsage");

const {
    getTenantUsageModel
} = require("../../../utils/billingModels");

const connection = mongoose.createConnection();

const TenantUsage = connection.model(
    "TenantUsage",
    TenantUsageSchema
);

function createUsage(overrides = {}) {
    return new TenantUsage({
        tenantId: "tenant_acme",
        metric: "api_requests",
        quantity: 100,
        periodStart: new Date(
            "2026-12-25T00:00:00.000Z"
        ),
        periodEnd: new Date(
            "2026-12-26T00:00:00.000Z"
        ),
        ...overrides
    });
}

async function expectInvalid(overrides, field) {
    await assert.rejects(
        createUsage(overrides).validate(),
        (error) => {
            assert.equal(error.name, "ValidationError");
            assert.ok(error.errors[field]);
            return true;
        }
    );
}

test("Valid usage record", async () => {
    await createUsage().validate();
});

test("Tenant ID is required", async () => {
    await expectInvalid(
        { tenantId: "" },
        "tenantId"
    );
});

test("Unsupported usage metric is rejected", async () => {
    await expectInvalid(
        { metric: "unknown_metric" },
        "metric"
    );
});

test("Default synchronization status is pending", () => {
    assert.equal(
        createUsage().syncStatus,
        "pending"
    );
});

test("Zero quantity is rejected", async () => {
    await expectInvalid(
        { quantity: 0 },
        "quantity"
    );
});

test("Negative quantity is rejected", async () => {
    await expectInvalid(
        { quantity: -10 },
        "quantity"
    );
});

test("Fractional quantity is rejected", async () => {
    await expectInvalid(
        { quantity: 1.5 },
        "quantity"
    );
});

test("Unsafe integer quantity is rejected", async () => {
    await expectInvalid(
        { quantity: Number.MAX_SAFE_INTEGER + 1 },
        "quantity"
    );
});

test("Missing period start is rejected", async () => {
    await expectInvalid(
        { periodStart: undefined },
        "periodStart"
    );
});

test("Missing period end is rejected", async () => {
    await expectInvalid(
        { periodEnd: undefined },
        "periodEnd"
    );
});

test("Reversed usage period is rejected", async () => {
    await expectInvalid(
        {
            periodEnd: new Date(
                "2026-12-24T00:00:00.000Z"
            )
        },
        "periodEnd"
    );
});

test("Non-daily usage window is rejected", async () => {
    await expectInvalid(
        {
            periodEnd: new Date(
                "2026-12-27T00:00:00.000Z"
            )
        },
        "periodEnd"
    );
});

test("Non-midnight UTC start is rejected", async () => {
    await expectInvalid(
        {
            periodStart: new Date(
                "2026-12-25T01:00:00.000Z"
            ),
            periodEnd: new Date(
                "2026-12-26T01:00:00.000Z"
            )
        },
        "periodStart"
    );
});

test("Invalid sync status is rejected", async () => {
    await expectInvalid(
        { syncStatus: "unknown" },
        "syncStatus"
    );
});

test("Processing status is accepted", async () => {
    await createUsage({
        syncStatus: "processing"
    }).validate();
});

test("Failed status is accepted", async () => {
    await createUsage({
        syncStatus: "failed"
    }).validate();
});

test("Synced usage requires syncedAt", async () => {
    await expectInvalid(
        {
            syncStatus: "synced",
            syncedAt: null
        },
        "syncedAt"
    );
});

test("Pending usage cannot have syncedAt", async () => {
    await expectInvalid(
        {
            syncedAt: new Date()
        },
        "syncedAt"
    );
});

test("Valid synchronized usage is accepted", async () => {
    await createUsage({
        syncStatus: "synced",
        stripeEventId: "test_event_001",
        syncedAt: new Date(
            "2026-12-26T01:00:00.000Z"
        )
    }).validate();
});

test("Correct collection name", () => {
    assert.equal(
        TenantUsage.collection.name,
        "tenant_usage"
    );
});

test("Unique usage batch index is declared", () => {
    const index = TenantUsageSchema.indexes().find(
        ([, options]) =>
            options.name === "unique_tenant_usage_window"
    );

    assert.ok(index);

    assert.deepEqual(index[0], {
        tenantId: 1,
        metric: 1,
        periodStart: 1,
        periodEnd: 1
    });

    assert.equal(index[1].unique, true);
});

test("Unique Stripe event index is declared", () => {
    const index = TenantUsageSchema.indexes().find(
        ([, options]) =>
            options.name === "unique_stripe_usage_event"
    );

    assert.ok(index);
    assert.equal(index[1].unique, true);

    assert.deepEqual(
        index[1].partialFilterExpression,
        {
            stripeEventId: {
                $type: "string"
            }
        }
    );
});

test("Synchronization queue index is declared", () => {
    const index = TenantUsageSchema.indexes().find(
        ([, options]) =>
            options.name === "usage_sync_queue"
    );

    assert.ok(index);
});

test("Missing database connection is rejected", () => {
    assert.throws(
        () => getTenantUsageModel(null),
        /active master database connection/
    );
});

test("Disconnected database is rejected", () => {
    assert.throws(
        () => getTenantUsageModel(connection),
        /active master database connection/
    );
});

test("Tenant database registration is rejected", () => {
    assert.throws(
        () => getTenantUsageModel({
            readyState: 1,
            name: "tenantos_acme"
        }),
        /tenantos_master/
    );
});

after(async () => {
    await connection.close();
});