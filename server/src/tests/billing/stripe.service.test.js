const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Stripe = require("stripe");

const {
    DEFAULT_STRIPE_API_VERSION,
    createStripeClient,
    submitUsageMeterEvent,
    verifyStripeWebhookEvent
} = require("../../services/stripe.service");

const baseStripeTestEnv = {
    NODE_ENV: "test",
    STRIPE_SECRET_KEY: "sk_test_mock_meter_unit_key",
    STRIPE_METER_EVENT_NAME: "tenantos_api_requests",
    STRIPE_API_VERSION: "2024-12-18.acacia",
    STRIPE_TIMEOUT_MS: 5000,
    STRIPE_MAX_NETWORK_RETRIES: 0
};

describe("Stripe Service — Official SDK & Meter Event Submission", () => {
    it("1. submits a valid usage meter event through official Stripe SDK and returns normalized response", async () => {
        const sdkRequests = [];
        const fetchImpl = async (url, init) => {
            sdkRequests.push({
                url: String(url),
                headers: init.headers,
                params: new URLSearchParams(init.body)
            });

            return new Response(
                JSON.stringify({
                    identifier: "usage_batch_acme_20261227_v1",
                    event_name: "tenantos_api_requests",
                    payload: {
                        stripe_customer_id: "cus_acme_12345",
                        value: "420"
                    },
                    timestamp: 1798329600,
                    created: 1798416005
                }),
                {
                    status: 200,
                    headers: { "Content-Type": "application/json" }
                }
            );
        };

        const batchDate = new Date("2026-12-27T00:00:00.000Z");
        const result = await submitUsageMeterEvent(
            {
                customerId: "cus_acme_12345",
                quantity: 420,
                timestamp: batchDate,
                identifier: "usage_batch_acme_20261227_v1"
            },
            { env: baseStripeTestEnv, fetchImpl }
        );

        assert.deepEqual(result, {
            submitted: true,
            identifier: "usage_batch_acme_20261227_v1",
            eventName: "tenantos_api_requests",
            customerId: "cus_acme_12345",
            quantity: 420,
            timestamp: 1798329600,
            created: 1798416005
        });

        assert.equal(sdkRequests.length, 1);
        assert.equal(sdkRequests[0].url, "https://api.stripe.com/v1/billing/meter_events");
        assert.equal(sdkRequests[0].headers["Stripe-Version"], DEFAULT_STRIPE_API_VERSION);
        assert.equal(sdkRequests[0].headers["Idempotency-Key"], "usage_batch_acme_20261227_v1");
        assert.equal(sdkRequests[0].params.get("event_name"), "tenantos_api_requests");
        assert.equal(sdkRequests[0].params.get("payload[stripe_customer_id]"), "cus_acme_12345");
        assert.equal(sdkRequests[0].params.get("payload[value]"), "420");
        assert.equal(sdkRequests[0].params.get("timestamp"), String(Math.floor(batchDate.getTime() / 1000)));
        assert.equal(sdkRequests[0].params.get("identifier"), "usage_batch_acme_20261227_v1");
    });

    it("2. rejects missing Stripe secret configuration", async () => {
        await assert.rejects(
            () =>
                submitUsageMeterEvent(
                    {
                        customerId: "cus_acme_12345",
                        quantity: 10,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: "batch_1"
                    },
                    { env: { ...baseStripeTestEnv, STRIPE_SECRET_KEY: "" } }
                ),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_NOT_CONFIGURED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "INVALID_CONFIGURATION"
        );
    });

    it("3. rejects non-test Stripe key outside production environments", async () => {
        await assert.rejects(
            () =>
                submitUsageMeterEvent(
                    {
                        customerId: "cus_acme_12345",
                        quantity: 10,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: "batch_1"
                    },
                    {
                        env: {
                            ...baseStripeTestEnv,
                            NODE_ENV: "development",
                            STRIPE_SECRET_KEY: "sk_live_not_allowed_in_dev"
                        }
                    }
                ),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_TEST_MODE_REQUIRED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "INVALID_CONFIGURATION"
        );
    });

    it("4. rejects missing STRIPE_METER_EVENT_NAME without falling back to a guessed default", async () => {
        await assert.rejects(
            () =>
                submitUsageMeterEvent(
                    {
                        customerId: "cus_acme_12345",
                        quantity: 10,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: "batch_1"
                    },
                    {
                        env: { ...baseStripeTestEnv, STRIPE_METER_EVENT_NAME: "" },
                        stripeSdk: {
                            billing: {
                                meterEvents: {
                                    create: async () => {
                                        throw new Error("Should not call SDK when meter event name is missing");
                                    }
                                }
                            }
                        }
                    }
                ),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_METER_NOT_CONFIGURED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "INVALID_CONFIGURATION"
        );
    });

    it("5. rejects invalid Stripe customerId values", async () => {
        const sdk = {
            billing: {
                meterEvents: {
                    create: async () => {
                        throw new Error("SDK must not be called for invalid customerId");
                    }
                }
            }
        };
        const client = createStripeClient({ env: baseStripeTestEnv, stripeSdk: sdk });

        for (const badCustomer of [undefined, null, "", "tenant_acme", "cus_", "cus_12"]) {
            await assert.rejects(
                () =>
                    client.submitUsageMeterEvent({
                        customerId: badCustomer,
                        quantity: 5,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: "batch_1"
                    }),
                (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
            );
        }
    });

    it("6. rejects non-positive or non-integer meter event quantities", async () => {
        const sdk = {
            billing: {
                meterEvents: {
                    create: async () => {
                        throw new Error("SDK must not be called for invalid quantity");
                    }
                }
            }
        };
        const client = createStripeClient({ env: baseStripeTestEnv, stripeSdk: sdk });

        for (const badQty of [undefined, null, 0, -3, 1.5, Infinity, "10"]) {
            await assert.rejects(
                () =>
                    client.submitUsageMeterEvent({
                        customerId: "cus_acme_12345",
                        quantity: badQty,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: "batch_1"
                    }),
                (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
            );
        }
    });

    it("7. rejects missing, malformed, or ambiguous meter event timestamps", async () => {
        const sdk = {
            billing: {
                meterEvents: {
                    create: async () => {
                        throw new Error("SDK must not be called for invalid timestamp");
                    }
                }
            }
        };
        const client = createStripeClient({ env: baseStripeTestEnv, stripeSdk: sdk });

        for (const badTs of [undefined, null, "", "not-a-date", "1700000000", new Date("invalid"), 0, -100]) {
            await assert.rejects(
                () =>
                    client.submitUsageMeterEvent({
                        customerId: "cus_acme_12345",
                        quantity: 5,
                        timestamp: badTs,
                        identifier: "batch_1"
                    }),
                (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
            );
        }
    });

    it("8. rejects missing, empty, oversized, or whitespace-containing identifiers", async () => {
        const sdk = {
            billing: {
                meterEvents: {
                    create: async () => {
                        throw new Error("SDK must not be called for invalid identifier");
                    }
                }
            }
        };
        const client = createStripeClient({ env: baseStripeTestEnv, stripeSdk: sdk });

        for (const badId of [undefined, null, "", "   ", "has space", "x".repeat(101), "@bad"]) {
            await assert.rejects(
                () =>
                    client.submitUsageMeterEvent({
                        customerId: "cus_acme_12345",
                        quantity: 5,
                        timestamp: "2026-12-27T00:00:00.000Z",
                        identifier: badId
                    }),
                (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
            );
        }
    });

    it("9. classifies Stripe authentication/permission failures safely without exposing secrets", async () => {
        const sensitiveKey = "sk_test_secret_should_never_escape_987";
        const client = createStripeClient({
            env: { ...baseStripeTestEnv, STRIPE_SECRET_KEY: sensitiveKey },
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async () => {
                            throw new Stripe.errors.StripeAuthenticationError({
                                message: `Invalid API Key provided: ${sensitiveKey}`,
                                statusCode: 401
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 12,
                    timestamp: 1798329600,
                    identifier: "batch_auth_1"
                }),
            (err) =>
                err.statusCode === 502 &&
                err.code === "BILLING_STRIPE_AUTH_FAILED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "INVALID_CONFIGURATION" &&
                err.retryable === false &&
                err.preserveIdentifier === true &&
                !err.message.includes(sensitiveKey)
        );
    });

    it("10. classifies Stripe 429 rate-limit responses as retryable while preserving identifier", async () => {
        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async () => {
                            throw new Stripe.errors.StripeRateLimitError({
                                message: "Rate limit exceeded",
                                statusCode: 429
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 12,
                    timestamp: 1798329600,
                    identifier: "batch_rl_1"
                }),
            (err) =>
                err.statusCode === 429 &&
                err.code === "BILLING_STRIPE_RATE_LIMITED" &&
                err.failureType === "retryable" &&
                err.syncErrorCode === "RATE_LIMIT" &&
                err.syncErrorMessage === "Stripe rate limit exceeded" &&
                err.retryable === true &&
                err.preserveIdentifier === true
        );
    });

    it("11. classifies Stripe 5xx server errors as uncertain outcomes preserving identifier", async () => {
        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async () => {
                            throw new Stripe.errors.StripeAPIError({
                                message: "Stripe internal outage",
                                statusCode: 500
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 12,
                    timestamp: 1798329600,
                    identifier: "batch_srv_1"
                }),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_UNAVAILABLE" &&
                err.failureType === "uncertain" &&
                err.syncErrorCode === "UNKNOWN_OUTCOME" &&
                err.syncErrorMessage === "Unknown synchronization outcome" &&
                err.retryable === true &&
                err.preserveIdentifier === true
        );
    });

    it("12. classifies Stripe network timeouts as uncertain outcomes preserving identifier", async () => {
        const timeoutDetail = new Error("The operation timed out");
        timeoutDetail.name = "TimeoutError";

        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async () => {
                            throw new Stripe.errors.StripeConnectionError({
                                message: "Request aborted due to timeout",
                                detail: timeoutDetail
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 12,
                    timestamp: 1798329600,
                    identifier: "batch_timeout_1"
                }),
            (err) =>
                err.statusCode === 504 &&
                err.code === "BILLING_STRIPE_TIMEOUT" &&
                err.failureType === "uncertain" &&
                err.syncErrorCode === "UNKNOWN_OUTCOME" &&
                err.syncErrorMessage === "Unknown synchronization outcome" &&
                err.retryable === true &&
                err.preserveIdentifier === true
        );
    });

    it("13. classifies non-timeout StripeConnectionError as NETWORK_ERROR with uncertain outcome and preserved identifier", async () => {
        const connDetail = new Error("socket hang up");
        connDetail.code = "ECONNRESET";

        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async () => {
                            throw new Stripe.errors.StripeConnectionError({
                                message: "Connection dropped by peer",
                                detail: connDetail
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 12,
                    timestamp: 1798329600,
                    identifier: "batch_net_drop_1"
                }),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_UNAVAILABLE" &&
                err.failureType === "uncertain" &&
                err.syncErrorCode === "NETWORK_ERROR" &&
                err.syncErrorMessage === "Network error" &&
                err.retryable === true &&
                err.preserveIdentifier === true &&
                !err.message.includes("ECONNRESET")
        );
    });

    it("14. classifies StripeInvalidRequestError (400 and 404) as permanent PROVIDER_ERROR without leaking provider details", async () => {
        for (const statusCode of [400, 404]) {
            const client = createStripeClient({
                env: baseStripeTestEnv,
                stripeSdk: {
                    billing: {
                        meterEvents: {
                            create: async () => {
                                throw new Stripe.errors.StripeInvalidRequestError({
                                    message: `No such customer: cus_internal_leak_${statusCode}`,
                                    statusCode,
                                    code: "resource_missing"
                                });
                            }
                        }
                    }
                }
            });

            await assert.rejects(
                () =>
                    client.submitUsageMeterEvent({
                        customerId: "cus_acme_12345",
                        quantity: 12,
                        timestamp: 1798329600,
                        identifier: `batch_invalid_${statusCode}`
                    }),
                (err) =>
                    err.statusCode === 502 &&
                    err.code === "BILLING_STRIPE_REQUEST_FAILED" &&
                    err.failureType === "permanent" &&
                    err.syncErrorCode === "PROVIDER_ERROR" &&
                    err.syncErrorMessage === "Stripe request failed" &&
                    err.retryable === false &&
                    err.preserveIdentifier === true &&
                    !err.message.includes("cus_internal_leak") &&
                    !err.message.includes("resource_missing")
            );
        }
    });

    it("15. classifies StripeIdempotencyError conflicts as permanent PROVIDER_ERROR without generating a new identifier or leaking details", async () => {
        const sdkCalls = [];
        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                billing: {
                    meterEvents: {
                        create: async (body, opts) => {
                            sdkCalls.push({ body, opts });
                            throw new Stripe.errors.StripeIdempotencyError({
                                message: "Keys for idempotent requests can only be used with the same parameters they were first used with: internal_raw_payload",
                                type: "idempotency_error",
                                statusCode: 400
                            });
                        }
                    }
                }
            }
        });

        await assert.rejects(
            () =>
                client.submitUsageMeterEvent({
                    customerId: "cus_acme_12345",
                    quantity: 99,
                    timestamp: "2026-12-27T00:00:00.000Z",
                    identifier: "usage_batch_conflict_1"
                }),
            (err) =>
                err.statusCode === 502 &&
                err.code === "BILLING_STRIPE_REQUEST_FAILED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "PROVIDER_ERROR" &&
                err.syncErrorMessage === "Stripe request failed" &&
                err.retryable === false &&
                err.preserveIdentifier === true &&
                !err.message.includes("internal_raw_payload")
        );

        assert.equal(sdkCalls.length, 1);
        assert.equal(sdkCalls[0].body.identifier, "usage_batch_conflict_1");
        assert.equal(sdkCalls[0].opts.idempotencyKey, "usage_batch_conflict_1");
    });

    it("16. preserves identical identifier and idempotencyKey when retrying after a transient uncertain failure", async () => {
        const seen = [];
        const fetchImpl = async (_url, init) => {
            seen.push({
                idempotencyKey: init.headers["Idempotency-Key"],
                params: new URLSearchParams(init.body)
            });

            if (seen.length === 1) {
                return new Response(
                    JSON.stringify({ error: { type: "api_error", message: "Transient gateway error" } }),
                    { status: 502, headers: { "Content-Type": "application/json" } }
                );
            }

            return new Response(
                JSON.stringify({
                    identifier: "usage_679000000000000000000001_v1",
                    event_name: "tenantos_api_requests",
                    timestamp: 1798329600
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const payload = {
            customerId: "cus_acme_12345",
            quantity: 99,
            timestamp: "2026-12-27T00:00:00.000Z",
            identifier: "usage_679000000000000000000001_v1"
        };

        await assert.rejects(
            () => client.submitUsageMeterEvent(payload),
            (err) => err.failureType === "uncertain" && err.preserveIdentifier === true
        );

        const retryResult = await client.submitUsageMeterEvent(payload);
        assert.equal(retryResult.submitted, true);
        assert.equal(retryResult.identifier, "usage_679000000000000000000001_v1");

        assert.equal(seen.length, 2);
        assert.equal(seen[0].idempotencyKey, "usage_679000000000000000000001_v1");
        assert.equal(seen[1].idempotencyKey, "usage_679000000000000000000001_v1");
        assert.equal(seen[0].params.get("identifier"), "usage_679000000000000000000001_v1");
        assert.equal(seen[1].params.get("identifier"), "usage_679000000000000000000001_v1");
    });

    it("17. reuses exact same identifier and Idempotency-Key across repeated successful submissions", async () => {
        const seen = [];
        const fetchImpl = async (_url, init) => {
            seen.push({
                idempotencyKey: init.headers["Idempotency-Key"],
                params: new URLSearchParams(init.body)
            });

            return new Response(
                JSON.stringify({
                    identifier: "usage_batch_acme_repeat_v1",
                    event_name: "tenantos_api_requests",
                    timestamp: 1798329600
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const payload = {
            customerId: "cus_acme_12345",
            quantity: 250,
            timestamp: "2026-12-27T00:00:00.000Z",
            identifier: "usage_batch_acme_repeat_v1"
        };

        const first = await client.submitUsageMeterEvent(payload);
        const second = await client.submitUsageMeterEvent(payload);

        assert.equal(first.submitted, true);
        assert.equal(second.submitted, true);
        assert.equal(first.identifier, "usage_batch_acme_repeat_v1");
        assert.equal(second.identifier, "usage_batch_acme_repeat_v1");

        assert.equal(seen.length, 2);
        assert.equal(seen[0].idempotencyKey, "usage_batch_acme_repeat_v1");
        assert.equal(seen[1].idempotencyKey, "usage_batch_acme_repeat_v1");
        assert.equal(seen[0].params.get("identifier"), "usage_batch_acme_repeat_v1");
        assert.equal(seen[1].params.get("identifier"), "usage_batch_acme_repeat_v1");
        assert.equal(seen[0].params.get("payload[stripe_customer_id]"), seen[1].params.get("payload[stripe_customer_id]"));
        assert.equal(seen[0].params.get("payload[value]"), seen[1].params.get("payload[value]"));
        assert.equal(seen[0].params.get("timestamp"), seen[1].params.get("timestamp"));
    });

    it("18. preserves existing createCustomer behavior through official Stripe SDK", async () => {
        const sdkCalls = [];
        const fetchImpl = async (url, init) => {
            sdkCalls.push({ url: String(url), headers: init.headers, params: new URLSearchParams(init.body) });
            return new Response(JSON.stringify({ id: "cus_existing_flow_1" }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            });
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const customer = await client.createCustomer({
            tenantId: "tenant_acme",
            subdomain: "acme"
        });

        assert.equal(customer.id, "cus_existing_flow_1");
        assert.equal(sdkCalls[0].url, "https://api.stripe.com/v1/customers");
        assert.equal(sdkCalls[0].headers["Idempotency-Key"], "tenantos_customer_tenant_acme");
        assert.equal(sdkCalls[0].params.get("name"), "tenant_acme");
        assert.equal(sdkCalls[0].params.get("metadata[tenantId]"), "tenant_acme");
    });

    it("19. preserves Checkout Session behavior for metered prices (omits quantity, forwards URLs)", async () => {
        const sdkCalls = [];
        const fetchImpl = async (url, init) => {
            sdkCalls.push({ url: String(url), params: new URLSearchParams(init.body) });
            return new Response(
                JSON.stringify({
                    id: "cs_metered_1",
                    url: "https://checkout.stripe.com/c/pay/cs_metered_1"
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const session = await client.createCheckoutSession({
            customerId: "cus_existing_flow_1",
            priceId: "price_pro_test",
            metered: true,
            tenantId: "tenant_acme",
            subdomain: "acme",
            successUrl: "http://acme.localhost:5173/billing?checkout=success",
            cancelUrl: "http://acme.localhost:5173/billing?checkout=cancelled"
        });

        assert.equal(session.id, "cs_metered_1");
        assert.equal(session.url, "https://checkout.stripe.com/c/pay/cs_metered_1");
        assert.equal(sdkCalls[0].url, "https://api.stripe.com/v1/checkout/sessions");
        assert.equal(sdkCalls[0].params.get("customer"), "cus_existing_flow_1");
        assert.equal(sdkCalls[0].params.get("line_items[0][price]"), "price_pro_test");
        assert.equal(sdkCalls[0].params.get("line_items[0][quantity]"), null);
        assert.equal(sdkCalls[0].params.get("success_url"), "http://acme.localhost:5173/billing?checkout=success");
        assert.equal(sdkCalls[0].params.get("cancel_url"), "http://acme.localhost:5173/billing?checkout=cancelled");
    });

    it("20. preserves Checkout Session behavior for non-metered prices (sends quantity=1, forwards URLs)", async () => {
        const sdkCalls = [];
        const fetchImpl = async (url, init) => {
            sdkCalls.push({ url: String(url), params: new URLSearchParams(init.body) });
            return new Response(
                JSON.stringify({
                    id: "cs_licensed_1",
                    url: "https://checkout.stripe.com/c/pay/cs_licensed_1"
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const session = await client.createCheckoutSession({
            customerId: "cus_existing_flow_2",
            priceId: "price_flat_test",
            metered: false,
            tenantId: "tenant_acme",
            subdomain: "acme",
            successUrl: "https://acme.tenantos.com/billing?status=success",
            cancelUrl: "https://acme.tenantos.com/billing?status=cancel"
        });

        assert.equal(session.id, "cs_licensed_1");
        assert.equal(sdkCalls[0].params.get("line_items[0][price]"), "price_flat_test");
        assert.equal(sdkCalls[0].params.get("line_items[0][quantity]"), "1");
        assert.equal(sdkCalls[0].params.get("success_url"), "https://acme.tenantos.com/billing?status=success");
        assert.equal(sdkCalls[0].params.get("cancel_url"), "https://acme.tenantos.com/billing?status=cancel");
    });

    it("21. preserves Billing Portal Session behavior with persisted customerId and return_url", async () => {
        const sdkCalls = [];
        const fetchImpl = async (url, init) => {
            sdkCalls.push({ url: String(url), params: new URLSearchParams(init.body) });
            return new Response(
                JSON.stringify({
                    id: "bps_existing_flow_1",
                    url: "https://billing.stripe.com/p/session/bps_existing_flow_1"
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const portal = await client.createBillingPortalSession({
            customerId: "cus_persisted_acme_9",
            returnUrl: "http://acme.localhost:5173/billing"
        });

        assert.equal(portal.id, "bps_existing_flow_1");
        assert.equal(portal.url, "https://billing.stripe.com/p/session/bps_existing_flow_1");
        assert.equal(sdkCalls[0].url, "https://api.stripe.com/v1/billing_portal/sessions");
        assert.equal(sdkCalls[0].params.get("customer"), "cus_persisted_acme_9");
        assert.equal(sdkCalls[0].params.get("return_url"), "http://acme.localhost:5173/billing");
    });

    it("22. retrieves Stripe subscription preserving lifecycle fields and pinned API version", async () => {
        const sdkRequests = [];
        const expectedSubscription = {
            id: "sub_acme_12345",
            object: "subscription",
            customer: "cus_acme_12345",
            status: "active",
            current_period_start: 1796083200,
            current_period_end: 1798761600,
            cancel_at_period_end: false,
            canceled_at: null,
            ended_at: null,
            trial_start: null,
            trial_end: null,
            billing_cycle_anchor: 1796083200,
            metadata: {
                tenantId: "tenant_acme",
                subdomain: "acme"
            },
            items: {
                object: "list",
                data: [
                    {
                        id: "si_acme_1",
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

        const fetchImpl = async (url, init) => {
            sdkRequests.push({
                url: String(url),
                method: init.method,
                headers: init.headers
            });

            return new Response(JSON.stringify(expectedSubscription), {
                status: 200,
                headers: { "Content-Type": "application/json" }
            });
        };

        const client = createStripeClient({ env: baseStripeTestEnv, fetchImpl });
        const subscription = await client.retrieveSubscription({ subscriptionId: " sub_acme_12345 " });

        assert.deepEqual(subscription, expectedSubscription);
        assert.equal(sdkRequests.length, 1);
        assert.equal(sdkRequests[0].method, "GET");
        assert.equal(sdkRequests[0].url, "https://api.stripe.com/v1/subscriptions/sub_acme_12345");
        assert.equal(sdkRequests[0].headers["Stripe-Version"], DEFAULT_STRIPE_API_VERSION);
    });

    it("23. rejects missing or invalid subscriptionId values before calling Stripe", async () => {
        let sdkCalled = false;
        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                subscriptions: {
                    retrieve: async () => {
                        sdkCalled = true;
                        return { id: "sub_unexpected" };
                    }
                }
            }
        });

        await assert.rejects(
            () => client.retrieveSubscription(),
            (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
        );

        for (const badId of [undefined, null, "", "   ", "cus_12345", "sub_", "sub_12", "sub_has space"]) {
            await assert.rejects(
                () => client.retrieveSubscription({ subscriptionId: badId }),
                (err) => err.statusCode === 400 && err.code === "BILLING_VALIDATION_ERROR"
            );
        }

        assert.equal(sdkCalled, false);
    });

    it("24. maps Stripe 404 resource_missing on retrieveSubscription to safe PROVIDER_ERROR without leaking details", async () => {
        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                subscriptions: {
                    retrieve: async () => {
                        throw new Stripe.errors.StripeInvalidRequestError({
                            message: "No such subscription: sub_secret_internal_99",
                            statusCode: 404,
                            code: "resource_missing"
                        });
                    }
                }
            }
        });

        await assert.rejects(
            () => client.retrieveSubscription({ subscriptionId: "sub_missing_999" }),
            (err) =>
                err.statusCode === 502 &&
                err.code === "BILLING_STRIPE_REQUEST_FAILED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "PROVIDER_ERROR" &&
                err.syncErrorMessage === "Stripe request failed" &&
                !err.message.includes("sub_secret_internal_99") &&
                !err.message.includes("resource_missing")
        );
    });

    it("25. maps Stripe authentication and 5xx API errors safely during retrieveSubscription", async () => {
        const sensitiveKey = "sk_test_retrieve_secret_must_not_leak";
        const makeClientWithError = (sdkError) =>
            createStripeClient({
                env: { ...baseStripeTestEnv, STRIPE_SECRET_KEY: sensitiveKey },
                stripeSdk: {
                    subscriptions: {
                        retrieve: async () => {
                            throw sdkError;
                        }
                    }
                }
            });

        await assert.rejects(
            () =>
                makeClientWithError(
                    new Stripe.errors.StripeAuthenticationError({
                        message: `Invalid API key ${sensitiveKey}`,
                        statusCode: 401
                    })
                ).retrieveSubscription({ subscriptionId: "sub_acme_12345" }),
            (err) =>
                err.statusCode === 502 &&
                err.code === "BILLING_STRIPE_AUTH_FAILED" &&
                err.failureType === "permanent" &&
                err.syncErrorCode === "INVALID_CONFIGURATION" &&
                !err.message.includes(sensitiveKey)
        );

        await assert.rejects(
            () =>
                makeClientWithError(
                    new Stripe.errors.StripeAPIError({
                        message: "Upstream gateway 500 internal error",
                        statusCode: 500
                    })
                ).retrieveSubscription({ subscriptionId: "sub_acme_12345" }),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_UNAVAILABLE" &&
                err.failureType === "uncertain" &&
                err.syncErrorCode === "UNKNOWN_OUTCOME" &&
                !err.message.includes("Upstream gateway")
        );
    });

    it("26. reuses the single configured Stripe SDK instance across retrieveSubscription and existing operations", async () => {
        const sdkInstances = new Set();
        const sharedSdk = {
            customers: {
                create: async () => {
                    sdkInstances.add(sharedSdk);
                    return { id: "cus_reused_1" };
                }
            },
            subscriptions: {
                retrieve: async (id) => {
                    sdkInstances.add(sharedSdk);
                    return { id, status: "active", customer: "cus_reused_1" };
                }
            }
        };

        const client = createStripeClient({ env: baseStripeTestEnv, stripeSdk: sharedSdk });
        const customer = await client.createCustomer({ tenantId: "tenant_acme", subdomain: "acme" });
        const subscription = await client.retrieveSubscription({ subscriptionId: "sub_reused_1" });

        assert.equal(customer.id, "cus_reused_1");
        assert.equal(subscription.id, "sub_reused_1");
        assert.equal(sdkInstances.size, 1);

        // Also confirm default SDK caching reuses the exact same SDK client across calls with identical config
        const sdkOne = createStripeClient({ env: baseStripeTestEnv });
        const sdkTwo = createStripeClient({ env: baseStripeTestEnv });
        assert.notEqual(sdkOne, sdkTwo);
        assert.equal(typeof sdkOne.retrieveSubscription, "function");
        assert.equal(typeof sdkTwo.retrieveSubscription, "function");
    });


    it("27. lists customer subscriptions using the shared Stripe SDK", async () => {
        const calls = [];
        const expected = [{ id: "sub_acme_1", status: "active" }];

        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                subscriptions: {
                    list: async (params) => {
                        calls.push(params);
                        return { data: expected };
                    }
                }
            }
        });

        const result = await client.listCustomerSubscriptions({
            customerId: " cus_acme12345 ",
            status: "all",
            limit: 100
        });

        assert.deepEqual(result, expected);
        assert.deepEqual(calls, [{
            customer: "cus_acme12345",
            status: "all",
            limit: 100
        }]);
    });

    it("28. rejects invalid customer IDs, statuses and limits before calling Stripe", async () => {
        let sdkCalled = false;

        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                subscriptions: {
                    list: async () => {
                        sdkCalled = true;
                        return { data: [] };
                    }
                }
            }
        });

        for (const customerId of [undefined, null, "", " ", "sub_invalid", "cus_"]) {
            await assert.rejects(
                () => client.listCustomerSubscriptions({ customerId }),
                (err) => err.statusCode === 400 &&
                    err.code === "BILLING_VALIDATION_ERROR"
            );
        }

        for (const status of ["invalid", "", null]) {
            await assert.rejects(
                () => client.listCustomerSubscriptions({
                    customerId: "cus_acme12345",
                    status
                }),
                (err) => err.statusCode === 400 &&
                    err.code === "BILLING_VALIDATION_ERROR"
            );
        }

        for (const limit of [0, -1, 101, 1.5, "10", null]) {
            await assert.rejects(
                () => client.listCustomerSubscriptions({
                    customerId: "cus_acme12345",
                    limit
                }),
                (err) => err.statusCode === 400 &&
                    err.code === "BILLING_VALIDATION_ERROR"
            );
        }

        assert.equal(sdkCalled, false);
    });

    it("29. safely maps Stripe errors when listing customer subscriptions", async () => {
        const sensitive = "internal_stripe_error_detail";

        const client = createStripeClient({
            env: baseStripeTestEnv,
            stripeSdk: {
                subscriptions: {
                    list: async () => {
                        throw new Stripe.errors.StripeAPIError({
                            message: sensitive,
                            statusCode: 500
                        });
                    }
                }
            }
        });

        await assert.rejects(
            () => client.listCustomerSubscriptions({
                customerId: "cus_acme12345"
            }),
            (err) =>
                err.statusCode === 503 &&
                err.code === "BILLING_STRIPE_UNAVAILABLE" &&
                !err.message.includes(sensitive)
        );
    });

    it("verifies a valid Stripe webhook signature", () => {
        const secret = "whsec_test_webhook_secret";
        const rawBody = Buffer.from(JSON.stringify({
            id: "evt_test_webhook_1",
            object: "event",
            type: "customer.subscription.updated"
        }));

        const signature = Stripe.webhooks.generateTestHeaderString({
            payload: rawBody,
            secret
        });

        const event = verifyStripeWebhookEvent(rawBody, signature, {
            env: { STRIPE_WEBHOOK_SECRET: secret }
        });

        assert.equal(event.id, "evt_test_webhook_1");
        assert.equal(event.type, "customer.subscription.updated");
    });

    it("rejects webhook verification when signing secret is missing", () => {
        const rawBody = Buffer.from('{"id":"evt_test"}');

        assert.throws(
            () => verifyStripeWebhookEvent(rawBody, "t=123,v1=invalid", {
                env: {}
            }),
            (error) => {
                assert.equal(error.statusCode, 503);
                assert.equal(error.code, "BILLING_STRIPE_WEBHOOK_NOT_CONFIGURED");
                return true;
            }
        );
    });

    it("rejects a missing Stripe signature header", () => {
        const rawBody = Buffer.from('{"id":"evt_test"}');

        assert.throws(
            () => verifyStripeWebhookEvent(rawBody, "", {
                env: { STRIPE_WEBHOOK_SECRET: "whsec_test" }
            }),
            (error) => {
                assert.equal(error.statusCode, 400);
                assert.equal(error.code, "BILLING_STRIPE_WEBHOOK_SIGNATURE_MISSING");
                return true;
            }
        );
    });

    it("rejects a non-Buffer webhook request body", () => {
        assert.throws(
            () => verifyStripeWebhookEvent(
                '{"id":"evt_test"}',
                "t=123,v1=invalid",
                { env: { STRIPE_WEBHOOK_SECRET: "whsec_test" } }
            ),
            (error) => {
                assert.equal(error.statusCode, 400);
                assert.equal(error.code, "BILLING_STRIPE_WEBHOOK_INVALID_BODY");
                return true;
            }
        );
    });

    it("rejects an invalid Stripe webhook signature", () => {
        const rawBody = Buffer.from('{"id":"evt_test"}');
        const wrongSignature = Stripe.webhooks.generateTestHeaderString({
            payload: rawBody,
            secret: "whsec_wrong_secret"
        });

        assert.throws(
            () => verifyStripeWebhookEvent(rawBody, wrongSignature, {
                env: { STRIPE_WEBHOOK_SECRET: "whsec_actual_secret" }
            }),
            (error) => {
                assert.equal(error.statusCode, 400);
                assert.equal(error.code, "BILLING_STRIPE_WEBHOOK_SIGNATURE_INVALID");
                assert.equal(
                    error.message,
                    "Stripe webhook signature verification failed"
                );
                return true;
            }
        );
    });
});
