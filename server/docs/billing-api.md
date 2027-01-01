# TenantOS — Billing, Stripe & Usage Synchronization Backend Documentation (Week 4)

## 1. Scope & Ownership Boundaries

- **Member 2 owned persistence files (present in `server/src/`, unmodified by Member 1):** [tenantConnectionManager.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/tenantConnectionManager.js), [TenantUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/TenantUsage.js), [TenantBilling.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/TenantBilling.js), [UsageSyncLog.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/UsageSyncLog.js), [StripeWebhookEvent.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/StripeWebhookEvent.js), [billingModels.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/billingModels.js), [billing.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/billing.js), [usageSyncStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncStore.service.js), [webhookStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/webhookStore.service.js), and [usageReconciliation.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageReconciliation.service.js).
- **Integrated Week 4 worker, webhook & shutdown layers (present in `server/src/`):** [usageSyncWorker.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncWorker.service.js), [stripeWebhookController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/stripeWebhookController.js), [stripeWebhookRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/stripeWebhookRoutes.js), raw-body pre-JSON mounting + opt-in scheduler startup (`BILLING_USAGE_SYNC_ENABLED=false` by default) in [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js), and ordered draining in [gracefulShutdown.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/gracefulShutdown.js). Authentication flows in [token.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/token.js) remain untouched.
- **Single centralized Stripe SDK integration:** [stripe.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/stripe.service.js) uses the official `stripe` Node SDK (`stripe@23.4.0`), pinned API version (`2024-12-18.acacia`), configured `STRIPE_TIMEOUT_MS` (`10000` default) and bounded `STRIPE_MAX_NETWORK_RETRIES` (`2` default, `0..5`), and non-production `sk_test_`/`rk_test_` key enforcement. No second Stripe SDK client is created elsewhere.

---

## 2. Mounted Endpoints (`/api/billing`)

Mounted in [routes/index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js) via [billingRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/billingRoutes.js). Every route enforces:

`tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission(...) -> controller`

All `/api/billing/*` endpoints are intentionally excluded from `trackBillableUsage` and never increment `TenantUsage` `api_requests`. Tenant identity is derived exclusively from `assertTenantDatabaseContext(req)`, and [billing.validator.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/validators/billing.validator.js) rejects client-supplied override fields (`tenantId`, `databaseName`, `priceId`, `stripePriceId`, `customerId`, `stripeCustomerId`, `subscriptionId`, `stripeSubscriptionId`, `successUrl`, `cancelUrl`, `returnUrl`, `mode`).

| Method | Path | Permission | Feature Gate | Controller |
|---|---|---|---|---|
| `GET` | `/api/billing/usage` | `billing.view` | `metered_billing` | `getUsage` |
| `GET` | `/api/billing/usage/history` | `billing.view` | `metered_billing` | `getUsageHistory` |
| `GET` | `/api/billing/subscription` | `billing.view` | `metered_billing` | `getSubscription` |
| `POST` | `/api/billing/checkout-session` | `billing.manage` | `metered_billing` | `createCheckoutSession` |
| `POST` | `/api/billing/portal-session` | `billing.manage` | `metered_billing` | `createPortalSession` |

---

## 3. Usage Aggregation, Calendar Cycles & Status Semantics

Implemented in [billingUsage.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/billingUsage.service.js):

1. **Previous Billing Period Calculation:** Uses explicit interval metadata (`billingInterval`, `billingIntervalCount`, `billingCycleAnchorDay`) when present on `TenantBilling`, otherwise infers monthly cycles via UTC calendar-clamped arithmetic (`addUtcMonthsClamped`) or falls back explicitly to `provisional_utc_month_fallback`.
2. **Daily UTC Bucket Alignment Policy:** `TenantUsage` records use whole UTC day windows `[periodStart, periodEnd)` starting at midnight UTC (`DAY_IN_MS`). UTC-midnight subscription bounds mark `isUtcMidnightAligned: true`, `isApproximate: false`; sub-day subscription timestamps never round silently and mark `isUtcMidnightAligned: false`, `isApproximate: true`, `requiresFinerGrainedTracking: true`.
3. **Sync Status Breakdown:** `GET /api/billing/usage` returns total `quantity` plus `bySyncStatus: { pending, processing, synced, failed }`.
4. **History `dayCount` Accuracy:** `GET /api/billing/usage/history` validates strict `YYYY-MM-DD` dates (`MAX_HISTORY_DAYS = 90`) and returns `dayCount: days.length` alongside `requestedDayCount`.

---

## 4. Stripe Service Contracts ([stripe.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/stripe.service.js))

### Exported Entry Points

- `createStripeClient(options)` returns `{ createCustomer, createCheckoutSession, createBillingPortalSession, retrieveSubscription, submitUsageMeterEvent }` backed by the single cached/configured `stripe@23.4.0` SDK (`2024-12-18.acacia`).
- Standalone convenience functions:
  - `submitUsageMeterEvent({ customerId, quantity, timestamp, identifier }, options)`
  - `retrieveSubscription({ subscriptionId }, options)`
  - `verifyStripeWebhookEvent(rawBody, signature, options)`

### Configuration Variables ([env.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/env.js) & [.env.example](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/.env.example))

| Variable | Required For | Behavior / Agreed Value |
|---|---|---|
| `STRIPE_SECRET_KEY` | Customer, Checkout, Portal, Subscription, Meter Events | Must start with `sk_test_` or `rk_test_` outside `production`. Never logged or returned. |
| `STRIPE_METER_EVENT_NAME` | Meter Events | Finalized team value: `tenantos_api_requests` (set in [.env.example](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/.env.example)). Runtime code intentionally refuses to guess a default — unset throws `503 BILLING_METER_NOT_CONFIGURED` (`INVALID_CONFIGURATION`). |
| `STRIPE_WEBHOOK_SECRET` | Webhook Verification | Signing secret for `verifyStripeWebhookEvent()`. Unset throws `503 BILLING_STRIPE_WEBHOOK_NOT_CONFIGURED` (`INVALID_CONFIGURATION`). |
| `STRIPE_API_VERSION` | Optional Override | Defaults to `"2024-12-18.acacia"`. |
| `STRIPE_TIMEOUT_MS` | Optional Override | Integer `1000..60000`, default `10000`. |
| `STRIPE_MAX_NETWORK_RETRIES` | Optional Override | Integer `0..5`, default `2`. |

### A. Meter Event Submission Contract (`submitUsageMeterEvent`)

#### Finalized Inputs & Semantics

- **`customerId`** *(string, required)*: Trusted `TenantBilling.stripeCustomerId` resolved and persisted on `tenantos_master` (captured by `claimUsageRecord()` as `payload.customerId` / `usage.syncCustomerId`), matching `^cus_[A-Za-z0-9_-]{3,128}$`. Never sourced from client input.
- **`quantity`** *(integer, required)*: Positive safe integer (`TenantUsage.quantity`), serialized to Stripe as `payload.value = String(quantity)`.
- **`timestamp`** *(Date | ISO-8601 string | positive Unix timestamp, required)*: Normalized to positive integer UTC Unix seconds (`Math.floor(ms / 1000)`). Never defaults to `new Date()`. **Finalized team convention:** `usageSyncStore.service.js` sets `syncTimestamp = new Date(usage.periodEnd.getTime() - 1000)` (`periodEnd` minus one second, i.e., `23:59:59.000Z` of the closed daily UTC window) and passes it in `claim.payload.timestamp`.
- **`identifier`** *(string, required)*: Caller-supplied deterministic identifier (`1..100` chars matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`), generated once by Member 2's `generateIdempotencyKey(usageRecordId)` as `usage_<24-hex-id>_v1` (33 chars), stored on `TenantUsage.idempotencyKey` and `UsageSyncLog.idempotencyKey`, and passed identically by `submitUsageMeterEvent()` as both Stripe `identifier` and HTTP `idempotencyKey` across all retries.

#### Normalized Success Response (Stripe Acceptance Only)

`submitUsageMeterEvent()` performs no database writes; DB finalization must be executed afterward via `markUsageSynced()`.

```json
{
  "submitted": true,
  "identifier": "usage_679000000000000000000001_v1",
  "eventName": "tenantos_api_requests",
  "customerId": "cus_...",
  "quantity": 420,
  "timestamp": 1798329599,
  "created": 1798416005
}
```

#### Classified Error Contract & Retry / Reconciliation Policy

Every rejected call throws a sanitized error with `{ statusCode, code, failureType, syncErrorCode, syncErrorMessage, retryable, preserveIdentifier: true }` without exposing `STRIPE_SECRET_KEY` or raw provider payloads:

| Condition | HTTP / App Code | `failureType` | `syncErrorCode` | Finalized Handling Policy |
|---|---|---|---|---|
| Rate limit (`429`) | `429 BILLING_STRIPE_RATE_LIMITED` | `retryable` | `RATE_LIMIT` | Persist via `markUsageFailed()`; scheduled exponential backoff (`nextRetryAt = 60000 * 2^(attemptCount - 1)` ms, up to `MAX_ATTEMPTS = 5`) reusing **exact same `identifier`**. |
| Connection / DNS drop (`StripeConnectionError`) | `503 BILLING_STRIPE_UNAVAILABLE` | `uncertain` | `NETWORK_ERROR` | Persist via `markUsageFailed()` (`nextRetryAt: null`, `reconciliationRequired: true`). **Do NOT automatically resubmit without reconciliation.** Preserve original `identifier`. |
| Timeout or Stripe `5xx` (`StripeAPIError`) | `504 BILLING_STRIPE_TIMEOUT` / `503 BILLING_STRIPE_UNAVAILABLE` | `uncertain` | `UNKNOWN_OUTCOME` | Persist via `markUsageFailed()` (`nextRetryAt: null`, `reconciliationRequired: true`). **Do NOT automatically resubmit without reconciliation.** Preserve original `identifier`. |
| Missing/invalid config or Stripe `401`/`403` | `503 BILLING_STRIPE_NOT_CONFIGURED` / `BILLING_METER_NOT_CONFIGURED` / `BILLING_STRIPE_TEST_MODE_REQUIRED` / `502 BILLING_STRIPE_AUTH_FAILED` | `permanent` | `INVALID_CONFIGURATION` | Persist via `markUsageFailed()` (`nextRetryAt: null`). **Must NOT be blindly retried.** Fix server configuration first. |
| Invalid input, Stripe `400`/`404`, or `StripeIdempotencyError` | `400 BILLING_VALIDATION_ERROR` / `502 BILLING_STRIPE_REQUEST_FAILED` | `permanent` | `INVALID_CONFIGURATION` / `PROVIDER_ERROR` | Persist via `markUsageFailed()` (`nextRetryAt: null`). **Must NOT be blindly retried.** Fix payload or customer mapping first. |

### B. Subscription Retrieval Contract (`retrieveSubscription`)

- **Signature:** `retrieveSubscription({ subscriptionId }, options)` or `createStripeClient(options).retrieveSubscription({ subscriptionId })`.
- **Validation:** Validates `subscriptionId` matches `^sub_[A-Za-z0-9_-]{3,128}$` before calling Stripe (`400 BILLING_VALIDATION_ERROR` / `INVALID_CONFIGURATION` if invalid).
- **Execution & Return Value:** Calls `getSdk().subscriptions.retrieve(safeSubscriptionId)` (reusing the single configured Stripe SDK pinned to `2024-12-18.acacia`), verifies a valid object with a non-empty string `id` (`503 BILLING_STRIPE_UNAVAILABLE` otherwise), and returns the full Stripe `Subscription` object preserving lifecycle fields (`id`, `object`, `customer`, `status`, `current_period_start`, `current_period_end`, `cancel_at_period_end`, `canceled_at`, `ended_at`, `trial_start`, `trial_end`, `billing_cycle_anchor`, `metadata`, `items`, etc.). Errors are mapped via `mapStripeOperationError()`.

### C. Webhook Route & Signature Verification ([stripeWebhookRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/stripeWebhookRoutes.js), [stripeWebhookController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/stripeWebhookController.js))

- **Mounted Route:** `POST /api/webhooks/stripe` is mounted in [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js) before `express.json()` using `express.raw({ type: "application/json", limit: "1mb" })`, bypassing tenant resolution and user auth and relying on Stripe signature verification.
- **Verification Helper:** `verifyStripeWebhookEvent(rawBody, signature, options)` (`options.tolerance` defaults to `300` seconds) requires `Buffer.isBuffer(rawBody)` (`400 BILLING_STRIPE_WEBHOOK_INVALID_BODY`), non-empty `signature` (`400 BILLING_STRIPE_WEBHOOK_SIGNATURE_MISSING`), and configured `STRIPE_WEBHOOK_SECRET` (`503 BILLING_STRIPE_WEBHOOK_NOT_CONFIGURED`). Calls `Stripe.webhooks.constructEvent(...)` and rejects invalid signatures with `400 BILLING_STRIPE_WEBHOOK_SIGNATURE_INVALID`.
- **Supported Event Types:** `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`. Claims via [webhookStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/webhookStore.service.js), resolves customer mapping strictly from persisted `TenantBilling`, retrieves authoritative subscription state via `retrieveSubscription()`, and finalizes atomically via `markWebhookSucceeded()` / `markWebhookFailed()`.

### D. Scheduler Configuration ([env.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/env.js))

- `BILLING_USAGE_SYNC_ENABLED` — opt-in boolean (`"true"`/`"false"`, defaults to `false`).
- `BILLING_USAGE_SYNC_INTERVAL_MS` — integer `5000..3600000` (default `60000`).
- `BILLING_USAGE_SYNC_BATCH_SIZE` — integer `1..500` (default `50`).

---

## 5. Usage Synchronization Persistence Contract ([usageSyncStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncStore.service.js)) & Member 4 Integration

Implemented by Member 2 on `tenantos_master` using MongoDB transactions (`TenantUsage`, `TenantBilling`, `UsageSyncLog`):

### Exported Constants & Functions

- **Constants:** `LEASE_DURATION_MS = 300000` (5 minutes; accepted range `60000..900000`), `MAX_ATTEMPTS = 5`.
- **`generateIdempotencyKey(usageRecordId)`:** Validates 24-hex ObjectId string and returns `usage_${id.toLowerCase()}_v1` (33 chars, matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`).
- **`getEligibleUsageRecords(connection, { limit = 100, now = new Date() } = {})`:** Validates `now` and integer `limit` (`1..500`); returns lean `TenantUsage` docs sorted `{ periodEnd: 1, _id: 1 }` where `periodEnd <= now` and either (`syncStatus: "pending"`, `finalizedAt: null`) or (`syncStatus: "failed"`, `failureType: "retryable"`, `nextRetryAt <= now`, `attemptCount < MAX_ATTEMPTS`).
- **`claimUsageRecord(connection, { usageRecordId, workerId, meterEventName, leaseDurationMs = LEASE_DURATION_MS })`:**
  - Atomically claims an eligible `TenantUsage` record within a transaction, checks `TenantBilling` (`stripeCustomerId` present and `subscriptionStatus` in `["active", "trialing"]`), locks `idempotencyKey`, `syncCustomerId`, `syncMeterEventName`, and computes `syncTimestamp = new Date(usage.periodEnd.getTime() - 1000)`, increments `attemptCount`, sets `syncStatus: "processing"` and `leaseExpiresAt`, and inserts a `processing` `UsageSyncLog`.
  - **Return structures:**
    - Claimed: `{ claimed: true, claimToken, leaseExpiresAt, attemptCount, idempotencyKey, usage, payload: { customerId, quantity, timestamp, identifier }, meterEventName }`
    - Not claimed: `{ claimed: false, reason: "NOT_ELIGIBLE" | "BILLING_NOT_READY" | "ATTEMPTS_EXHAUSTED" }`
    - Throws on immutability violations: `IDENTIFIER_CONFLICT`, `CUSTOMER_MAPPING_CHANGED`, `METER_CONFIGURATION_CHANGED`.
- **`markUsageSynced(connection, { usageRecordId, claimToken, stripeEventId })`:**
  - Validates matching active claim (`syncStatus: "processing"`, `claimToken`, `leaseExpiresAt > now`) and `stripeEventId === usage.idempotencyKey`. Marks `TenantUsage` `"synced"` with `syncedAt` and `UsageSyncLog` `"success"`, and clears claim fields.
  - **Return structure:** `{ updated: true, syncStatus: "synced", attemptCount, idempotencyKey, nextRetryAt: null, reconciliationRequired: false }` or `{ updated: false, reason: "STALE_OR_INVALID_CLAIM" }`.
- **`markUsageFailed(connection, { usageRecordId, claimToken, failureType, errorCode })`:**
  - Validates active claim and defaults missing classification to `failureType: "uncertain"`, `errorCode: "UNKNOWN_OUTCOME"`. Schedules exponential backoff (`nextRetryAt = now + 60000 * 2^(attemptCount - 1)`) only when `failureType === "retryable"` and `attemptCount < MAX_ATTEMPTS`. Marks `TenantUsage` & `UsageSyncLog` `"failed"` and clears claim fields.
  - **Return structure:** `{ updated: true, syncStatus: "failed", attemptCount, idempotencyKey, nextRetryAt, reconciliationRequired }` (`reconciliationRequired` is `true` iff `failureType === "uncertain"`), or `{ updated: false, reason: "STALE_OR_INVALID_CLAIM" }`.
- **`recoverExpiredClaims(connection, { limit = 100, usageRecordId } = {})`:**
  - Scans `syncStatus: "processing"` with `leaseExpiresAt <= now` (`limit` `1..500`, optional `usageRecordId`) and marks each as `failureType: "uncertain"`, `errorCode: "LEASE_EXPIRED"`, clearing claims with `nextRetryAt: null`.
  - **Return structure:** `{ inspected, recovered, reconciliationRequired }`.

### Worker Integration Pattern (For Member 4's Pending Worker)

```javascript
const {
    submitUsageMeterEvent,
    getStripeMeterEventName
} = require("../services/stripe.service");
const {
    getEligibleUsageRecords,
    claimUsageRecord,
    markUsageSynced,
    markUsageFailed,
    recoverExpiredClaims
} = require("../services/usageSyncStore.service");

// 0. Run recoverExpiredClaims(masterConnection) before/alongside worker polling
const meterEventName = getStripeMeterEventName();
const candidates = await getEligibleUsageRecords(masterConnection, { limit: 100 });

for (const record of candidates) {
    const claim = await claimUsageRecord(masterConnection, {
        usageRecordId: record._id,
        workerId: "usage-sync-worker-1",
        meterEventName
    });

    if (!claim.claimed) {
        continue; // NOT_ELIGIBLE | BILLING_NOT_READY | ATTEMPTS_EXHAUSTED
    }

    try {
        // claim.payload already contains trusted { customerId, quantity, timestamp: periodEnd - 1s, identifier }
        const result = await submitUsageMeterEvent(claim.payload);

        await markUsageSynced(masterConnection, {
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            stripeEventId: result.identifier
        });
    } catch (err) {
        // Retryable (429 RATE_LIMIT) schedules exponential backoff;
        // uncertain (NETWORK_ERROR / UNKNOWN_OUTCOME) sets reconciliationRequired=true, nextRetryAt=null;
        // permanent (INVALID_CONFIGURATION / PROVIDER_ERROR) stops automatic retries.
        await markUsageFailed(masterConnection, {
            usageRecordId: record._id,
            claimToken: claim.claimToken,
            failureType: err.failureType || "uncertain",
            errorCode: err.syncErrorCode || "UNKNOWN_OUTCOME"
        });
    }
}
```

### Implemented Worker & Webhook Architecture ([week-4-worker-webhook-integration.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-worker-webhook-integration.md))

[usageSyncWorker.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncWorker.service.js) orchestrates lease recovery (`recoverExpiredClaims`, `recoverExpiredWebhookClaims`), eligible batch retrieval (`getEligibleUsageRecords`), atomic claiming (`claimUsageRecord`), untouched payload submission (`submitUsageMeterEvent(claim.payload)`), database finalization (`markUsageSynced`, `markUsageFailed`), post-acceptance failure protection, and `reconcileVerifiedAcceptedUsage()` (bridging independently verified Stripe acceptance evidence to `reconcileAcceptedUsage()`).

### Remaining Deployment / External Prerequisites

1. Deploy master billing & webhook unique/queue indexes on MongoDB Atlas via [ensureBillingIndexes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/scripts/ensureBillingIndexes.js) and [ensureWebhookIndexes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/scripts/ensureWebhookIndexes.js).
2. Establish operator reconciliation runbooks for `uncertain` (`NETWORK_ERROR`, `UNKNOWN_OUTCOME`, `LEASE_EXPIRED`, `DATABASE_ERROR`) usage records and permanent/exhausted webhook deliveries.
3. Verify end-to-end against live MongoDB Atlas (`RUN_LIVE_BILLING_TESTS=1`) and live Stripe test-mode webhooks/meters before enabling `BILLING_USAGE_SYNC_ENABLED=true`.

---

## 6. Test Commands & Verification Boundary

- **Usage sync worker tests (mocked DB & Stripe):** `cd server; npm run test:usage-sync-worker`
- **Stripe webhook controller & raw-body route tests (mocked DB & Stripe):** `cd server; npm run test:webhook-controller`
- **Stripe SDK, meter event, subscription retrieval & webhook signature unit tests:** `cd server; npm run test:stripe`
- **Billing routes, store & aggregation tests:** `cd server; npm run test:billing`
- **Usage tracking middleware & recording tests:** `cd server; npm run test:usage`
- **Billing Mongoose schema validation tests (`TenantUsage`, `TenantBilling`, `UsageSyncLog`):**
  `cd server; node --test src/tests/billing/database/billingSchemas.test.js src/tests/billing/database/tenantUsage.test.js`
- **Live transactional usage synchronization lifecycle test (`test:billing-live`):**
  - Covers `usageSyncWorker.live.test.js`, `usageSyncStore.live.test.js`, `webhookStore.live.test.js`, and `usageReconciliation.live.test.js` (requires `RUN_LIVE_BILLING_TESTS=1` and a replica-set `MASTER_DATABASE_URI` targeting `tenantos_master`; automatically skipped unless `RUN_LIVE_BILLING_TESTS === "1"`).
  - Bash: `cd server && RUN_LIVE_BILLING_TESTS=1 npm run test:billing-live`
  - PowerShell: `cd server; $env:RUN_LIVE_BILLING_TESTS="1"; npm run test:billing-live`
- **Complete backend regression suite:** `cd server; npm test`

> **Verification Boundary:** Unit, service, schema, and route tests (`test:stripe`, `test:billing`, `test:usage`, schema validation tests, and `npm test`) run against mocked Stripe SDK / `fetch` responses or offline Mongoose model validation without connecting to live Stripe APIs or MongoDB Atlas. `usageSyncStore.live.test.js` exercises real MongoDB transactions against `tenantos_master` only when `RUN_LIVE_BILLING_TESTS=1` is set and does not submit live Stripe meter events.
