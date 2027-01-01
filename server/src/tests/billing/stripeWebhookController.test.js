const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const Stripe = require("stripe");
const mongoose = require("mongoose");

const { app } = require("../../server");
const stripeWebhookRoutes = require("../../routes/stripeWebhookRoutes");
const {
    createStripeWebhookHandler,
    normalizeSubscriptionBillingFields
} = require("../../controllers/stripeWebhookController");

function createMockMasterConnection(name = "tenantos_master", readyState = 1) {
    const conn = mongoose.createConnection();
    Object.defineProperty(conn, "readyState", { value: readyState, configurable: true });
    Object.defineProperty(conn, "name", { value: name, configurable: true });
    return conn;
}

function sendRawHttpPost({ baseUrl, path, bodyString, headers = {} }) {
    return new Promise((resolve, reject) => {
        const target = new URL(path, baseUrl);
        const bodyBuf = Buffer.from(bodyString, "utf8");
        const req = http.request(
            target,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Content-Length": bodyBuf.length,
                    ...headers
                }
            },
            (res) => {
                let raw = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => {
                    raw += chunk;
                });
                res.on("end", () => {
                    let json = null;
                    try {
                        json = raw ? JSON.parse(raw) : null;
                    } catch {
                        json = { raw };
                    }
                    resolve({ status: res.statusCode, body: json });
                });
            }
        );
        req.on("error", reject);
        req.write(bodyBuf);
        req.end();
    });
}

function buildAuthoritativeSubscription(overrides = {}) {
    return {
        id: overrides.id || "sub_acme_12345",
        object: "subscription",
        customer: overrides.customer || "cus_acme_12345",
        status: overrides.status || "active",
        current_period_start: 1796083200,
        current_period_end: 1798761600,
        billing_cycle_anchor: 1796083200,
        metadata: overrides.metadata || { tenantId: "tenant_acme" },
        items: {
            data: [
                {
                    price: {
                        id: "price_pro_test",
                        recurring: {
                            interval: "month",
                            interval_count: 1
                        }
                    }
                }
            ]
        }
    };
}


describe("Stripe subscription billing period extraction", () => {
    it("uses subscription item period bounds when top-level period fields are absent", () => {
        const subscription = buildAuthoritativeSubscription();

        delete subscription.current_period_start;
        delete subscription.current_period_end;

        subscription.items.data[0].current_period_start = 1796083200;
        subscription.items.data[0].current_period_end = 1798761600;

        const fields = normalizeSubscriptionBillingFields(subscription);

        assert.equal(fields.billingPeriodStart.toISOString(), "2026-12-01T00:00:00.000Z");
        assert.equal(fields.billingPeriodEnd.toISOString(), "2027-01-01T00:00:00.000Z");
        assert.equal(fields.billingInterval, "month");
        assert.equal(fields.billingIntervalCount, 1);
    });
});

describe("Week 4 — Stripe Webhook Controller & Routes", () => {
    it("1. mounts POST /api/webhooks/stripe with raw body preservation and rejects invalid signature without touching DB", async () => {
        const secret = "whsec_test_route_secret";
        const previousSecret = process.env.STRIPE_WEBHOOK_SECRET;
        process.env.STRIPE_WEBHOOK_SECRET = secret;

        const envConfig = require("../../config/env");
        const oldEnvWebhookSecret = envConfig.STRIPE_WEBHOOK_SECRET;
        envConfig.STRIPE_WEBHOOK_SECRET = secret;

        const server = app.listen(0);
        try {
            const { port } = server.address();
            const baseUrl = `http://127.0.0.1:${port}`;

            const rawPayload = JSON.stringify({
                id: "evt_invalid_sig_test_1",
                type: "customer.subscription.updated",
                created: 1798329600,
                data: { object: { id: "sub_acme_12345", customer: "cus_acme_12345" } }
            });

            const wrongSig = Stripe.webhooks.generateTestHeaderString({
                payload: Buffer.from(rawPayload),
                secret: "whsec_wrong_secret"
            });

            const res = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": wrongSig }
            });

            assert.equal(res.status, 400);
            assert.equal(res.body.code, "BILLING_STRIPE_WEBHOOK_SIGNATURE_INVALID");

            // Confirm empty raw body / missing signature rejects before DB work
            const missingSigRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload
            });
            assert.equal(missingSigRes.status, 400);
            assert.equal(missingSigRes.body.code, "BILLING_STRIPE_WEBHOOK_SIGNATURE_MISSING");
        } finally {
            envConfig.STRIPE_WEBHOOK_SECRET = oldEnvWebhookSecret;
            if (previousSecret === undefined) {
                delete process.env.STRIPE_WEBHOOK_SECRET;
            } else {
                process.env.STRIPE_WEBHOOK_SECRET = previousSecret;
            }
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("2. enforces express.raw middleware even when Stripe signs exact raw formatting whitespace", async () => {
        const secret = "whsec_raw_whitespace_secret";
        const masterConnection = createMockMasterConnection();
        const rawPayload = '{\n  "id": "evt_raw_buf_1",\n  "type": "payment_intent.created",\n  "created": 1798329600,\n  "data": { "object": {} }\n}';
        const sig = Stripe.webhooks.generateTestHeaderString({
            payload: Buffer.from(rawPayload),
            secret
        });

        const testApp = express();
        const handler = createStripeWebhookHandler({
            masterConnection,
            env: { STRIPE_WEBHOOK_SECRET: secret }
        });
        testApp.post("/api/webhooks/stripe", express.raw({ type: "application/json" }), handler);
        assert.ok(stripeWebhookRoutes);

        const server = testApp.listen(0);
        try {
            const { port } = server.address();
            const res = await sendRawHttpPost({
                baseUrl: `http://127.0.0.1:${port}`,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(res.status, 200);
            assert.equal(res.body.processed, false);
            assert.equal(res.body.reason, "EVENT_TYPE_IGNORED");
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("3. deduplicates ALREADY_PROCESSED webhook events and handles concurrent busy/terminal rejections", async () => {
        const secret = "whsec_dedup_secret";
        const masterConnection = createMockMasterConnection();
        let reasonToReturn = "ALREADY_PROCESSED";

        const testApp = express();
        testApp.post(
            "/api/webhooks/stripe",
            express.raw({ type: "application/json" }),
            createStripeWebhookHandler({
                masterConnection,
                env: { STRIPE_WEBHOOK_SECRET: secret },
                webhookStore: {
                    claimWebhookEvent: async () => ({ claimed: false, reason: reasonToReturn })
                }
            })
        );

        const server = testApp.listen(0);
        try {
            const { port } = server.address();
            const baseUrl = `http://127.0.0.1:${port}`;
            const rawPayload = JSON.stringify({
                id: "evt_dedup_12345",
                type: "customer.subscription.updated",
                created: 1798329600,
                data: { object: { id: "sub_acme_12345", customer: "cus_acme_12345" } }
            });
            const sig = Stripe.webhooks.generateTestHeaderString({
                payload: Buffer.from(rawPayload),
                secret
            });

            const dupRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(dupRes.status, 200);
            assert.equal(dupRes.body.deduplicated, true);
            assert.equal(dupRes.body.reason, "ALREADY_PROCESSED");

            reasonToReturn = "BUSY_OR_NOT_DUE";
            const busyRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(busyRes.status, 503);
            assert.equal(busyRes.body.code, "WEBHOOK_BUSY_OR_NOT_DUE");

            reasonToReturn = "TERMINAL_FAILURE";
            const terminalRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(terminalRes.status, 422);
            assert.equal(terminalRes.body.code, "WEBHOOK_TERMINAL_FAILURE");
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("4. rejects unknown customer mapping without creating a TenantBilling record and detects customer-to-tenant mapping mismatch", async () => {
        const secret = "whsec_mapping_secret";
        const masterConnection = createMockMasterConnection();
        const failedMarks = [];
        let persistedBilling = null;
        let retrievedSub = buildAuthoritativeSubscription();

        const testApp = express();
        testApp.post(
            "/api/webhooks/stripe",
            express.raw({ type: "application/json" }),
            createStripeWebhookHandler({
                masterConnection,
                env: { STRIPE_WEBHOOK_SECRET: secret },
                stripeClient: {
                    retrieveSubscription: async () => retrievedSub
                },
                webhookStore: {
                    claimWebhookEvent: async () => ({
                        claimed: true,
                        claimToken: "claim-tok-map-1",
                        attemptCount: 1
                    }),
                    findTenantBillingByStripeCustomerId: async () => persistedBilling,
                    markWebhookSucceeded: async () => {
                        throw new Error("Should not succeed on mapping conflict");
                    },
                    markWebhookFailed: async (_conn, params) => {
                        failedMarks.push(params);
                        return { updated: true, status: "failed" };
                    }
                }
            })
        );

        const server = testApp.listen(0);
        try {
            const { port } = server.address();
            const baseUrl = `http://127.0.0.1:${port}`;
            const rawPayload = JSON.stringify({
                id: "evt_mapping_test_1",
                type: "customer.subscription.created",
                created: 1798329600,
                data: {
                    object: {
                        id: "sub_acme_12345",
                        customer: "cus_acme_12345",
                        metadata: { tenantId: "tenant_acme" }
                    }
                }
            });
            const sig = Stripe.webhooks.generateTestHeaderString({
                payload: Buffer.from(rawPayload),
                secret
            });

            // A. Unknown customer mapping -> must NOT upsert TenantBilling
            const unknownCustomerRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(unknownCustomerRes.status, 422);
            assert.equal(unknownCustomerRes.body.code, "WEBHOOK_CUSTOMER_NOT_MAPPED");

            // B. Customer belongs to tenant_acme, but retrieved Stripe subscription belongs to cus_globex_999
            persistedBilling = {
                tenantId: "tenant_acme",
                stripeCustomerId: "cus_acme_12345",
                updatedAt: new Date("2026-12-28T00:00:00.000Z")
            };
            retrievedSub = buildAuthoritativeSubscription({
                customer: "cus_globex_999",
                metadata: { tenantId: "tenant_globex" }
            });

            const mismatchRes = await sendRawHttpPost({
                baseUrl,
                path: "/api/webhooks/stripe",
                bodyString: rawPayload,
                headers: { "stripe-signature": sig }
            });
            assert.equal(mismatchRes.status, 422);
            assert.equal(mismatchRes.body.code, "WEBHOOK_MAPPING_CONFLICT");

            assert.equal(failedMarks.length, 2);
            assert.equal(failedMarks[0].errorCode, "MAPPING_CONFLICT");
            assert.equal(failedMarks[0].retryable, false);
            assert.equal(failedMarks[1].errorCode, "MAPPING_CONFLICT");
            assert.equal(failedMarks[1].retryable, false);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("5. processes all 6 subscription/checkout/invoice event types, normalizes lifecycle fields, and retries stale billing snapshots cleanly", async () => {
        const secret = "whsec_lifecycle_secret";
        const masterConnection = createMockMasterConnection();
        const callOrder = [];
        const persistedUpdates = [];
        let revision = new Date("2026-12-28T00:00:00.000Z");
        let simulateFirstStaleSnapshot = true;

        const eventPayloads = [
            {
                id: "evt_checkout_1",
                type: "checkout.session.completed",
                data: { object: { mode: "subscription", customer: "cus_acme_12345", subscription: "sub_acme_12345" } }
            },
            {
                id: "evt_sub_created_1",
                type: "customer.subscription.created",
                data: { object: { id: "sub_acme_12345", customer: "cus_acme_12345" } }
            },
            {
                id: "evt_sub_updated_1",
                type: "customer.subscription.updated",
                data: { object: { id: "sub_acme_12345", customer: "cus_acme_12345" } }
            },
            {
                id: "evt_invoice_paid_1",
                type: "invoice.paid",
                data: { object: { customer: "cus_acme_12345", subscription: "sub_acme_12345" } }
            },
            {
                id: "evt_invoice_failed_1",
                type: "invoice.payment_failed",
                data: { object: { customer: "cus_acme_12345", subscription: "sub_acme_12345" } }
            },
            {
                id: "evt_sub_deleted_1",
                type: "customer.subscription.deleted",
                data: { object: { id: "sub_acme_12345", customer: "cus_acme_12345" } }
            }
        ];

        const statusByEventId = {
            evt_checkout_1: "active",
            evt_sub_created_1: "trialing",
            evt_sub_updated_1: "active",
            evt_invoice_paid_1: "active",
            evt_invoice_failed_1: "past_due",
            evt_sub_deleted_1: "canceled"
        };

        let activeEventId = null;

        const testApp = express();
        testApp.post(
            "/api/webhooks/stripe",
            express.raw({ type: "application/json" }),
            createStripeWebhookHandler({
                masterConnection,
                env: {
                    STRIPE_WEBHOOK_SECRET: secret,
                    STRIPE_PRICE_PRO: "price_pro_test"
                },
                stripeClient: {
                    retrieveSubscription: async ({ subscriptionId }) => {
                        callOrder.push("retrieveSubscription");
                        return buildAuthoritativeSubscription({
                            id: subscriptionId,
                            customer: "cus_acme_12345",
                            status: statusByEventId[activeEventId]
                        });
                    }
                },
                webhookStore: {
                    claimWebhookEvent: async (_conn, { eventId }) => {
                        activeEventId = eventId;
                        callOrder.push(`claim:${eventId}`);
                        return { claimed: true, claimToken: `tok-${eventId}`, attemptCount: 1 };
                    },
                    findTenantBillingByStripeCustomerId: async () => {
                        callOrder.push("findBilling");
                        return {
                            tenantId: "tenant_acme",
                            stripeCustomerId: "cus_acme_12345",
                            updatedAt: revision
                        };
                    },
                    markWebhookSucceeded: async (_conn, params) => {
                        callOrder.push("markSucceeded");
                        if (simulateFirstStaleSnapshot) {
                            simulateFirstStaleSnapshot = false;
                            revision = new Date("2026-12-28T00:01:00.000Z");
                            throw Object.assign(new Error("Stale snapshot"), { code: "STALE_BILLING_SNAPSHOT" });
                        }
                        persistedUpdates.push(params.billingUpdate);
                        return { updated: true, status: "success", billing: params.billingUpdate.fields };
                    },
                    markWebhookFailed: async () => {
                        throw new Error("Unexpected webhook failure");
                    }
                }
            })
        );

        const server = testApp.listen(0);
        try {
            const { port } = server.address();
            const baseUrl = `http://127.0.0.1:${port}`;

            for (const item of eventPayloads) {
                const rawPayload = JSON.stringify({
                    id: item.id,
                    type: item.type,
                    created: 1798329600,
                    data: item.data
                });
                const sig = Stripe.webhooks.generateTestHeaderString({
                    payload: Buffer.from(rawPayload),
                    secret
                });

                const res = await sendRawHttpPost({
                    baseUrl,
                    path: "/api/webhooks/stripe",
                    bodyString: rawPayload,
                    headers: { "stripe-signature": sig }
                });

                assert.equal(res.status, 200);
                assert.equal(res.body.processed, true);
                assert.equal(res.body.billingUpdated, true);
            }

            // First event hit STALE_BILLING_SNAPSHOT once and cleanly re-read + retrieved + succeeded
            assert.deepEqual(callOrder.slice(0, 7), [
                "claim:evt_checkout_1",
                "findBilling",
                "retrieveSubscription",
                "markSucceeded",
                "findBilling",
                "retrieveSubscription",
                "markSucceeded"
            ]);

            assert.equal(persistedUpdates.length, 6);
            assert.equal(persistedUpdates[0].fields.planName, "Pro");
            assert.equal(persistedUpdates[0].fields.stripePriceId, "price_pro_test");
            assert.equal(persistedUpdates[0].fields.billingInterval, "month");
            assert.equal(persistedUpdates[0].fields.billingIntervalCount, 1);
            assert.equal(persistedUpdates[0].fields.billingCycleAnchorDay, 1);
            assert.equal(persistedUpdates[4].fields.subscriptionStatus, "past_due");
            assert.equal(persistedUpdates[5].fields.subscriptionStatus, "canceled");
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});
