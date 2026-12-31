# TenantOS — Week 4 Worker & Stripe Webhook Integration Guide

## 1. Overview & Implemented Components

This document describes the integrated Week 4 billing worker, failure/reconciliation bridge, Stripe webhook endpoint, and graceful shutdown lifecycle in `TenantOs-12`.

- **Worker & Reconciliation Service:** [usageSyncWorker.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncWorker.service.js)
- **Stripe Webhook Route (Raw Body):** [stripeWebhookRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/stripeWebhookRoutes.js)
- **Stripe Webhook Controller:** [stripeWebhookController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/stripeWebhookController.js)
- **Central Stripe SDK Client:** [stripe.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/stripe.service.js) (`stripe@23.4.0`, API `2024-12-18.acacia`)
- **Member 2 Master Persistence Layer:** [usageSyncStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncStore.service.js), [webhookStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/webhookStore.service.js), [usageReconciliation.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageReconciliation.service.js)
- **Config, App Mounting & Shutdown:** [env.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/env.js), [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js), [gracefulShutdown.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/gracefulShutdown.js)

---

## 2. Usage Synchronization Worker Flow

`createUsageSyncWorker()` enforces single-run in-process concurrency protection (`inFlightRun` returns `{ skipped: true, reason: "WORKER_ALREADY_RUNNING" }` on overlapping calls and `{ skipped: true, reason: "WORKER_STOPPING" }` once shutdown begins) and validates `tenantos_master` via `assertMasterDatabaseConnection()`.

Each cycle executes in order:

1. **Expired Lease Recovery:**
   - Calls `usageSyncStore.recoverExpiredClaims(connection, { limit: batchSize })` -> transitions expired `processing` usage claims into `failed` / `uncertain` (`LEASE_EXPIRED`).
   - Calls `webhookStore.recoverExpiredWebhookClaims(connection, { limit: batchSize })` -> transitions expired `processing` webhook claims into `failed` (`LEASE_EXPIRED`) so eligible redeliveries/retries can proceed.
2. **Batch Selection & Atomic Claiming:**
   - Resolves `getStripeMeterEventName(envSource)` (requires explicit `STRIPE_METER_EVENT_NAME`, e.g. `tenantos_api_requests`).
   - Calls `usageSyncStore.getEligibleUsageRecords(connection, { limit: batchSize, now })`.
   - For each record (stopping early before new claims if shutdown begins), calls `usageSyncStore.claimUsageRecord(connection, { usageRecordId, workerId, meterEventName, leaseDurationMs })`.
   - Validates `claim.meterEventName === meterEventName`, intact frozen `claim.payload` (`{ customerId, quantity, timestamp, identifier }`), and active lease remaining (`leaseExpiresAt > now`). Never reconstructs the submission payload or regenerates `identifier`.
3. **Stripe Meter Submission & Finalization:**
   - Calls `stripeService.submitUsageMeterEvent(claim.payload)`.
   - **On Stripe Acceptance:** Confirms returned `identifier === claim.payload.identifier` and calls `usageSyncStore.markUsageSynced(connection, { usageRecordId, claimToken: claim.claimToken, stripeEventId })`.
   - **On Database Finalization Failure After Stripe Acceptance:** Never auto-resubmits to Stripe; attempts one bounded `markUsageFailed(..., { failureType: "uncertain", errorCode: "DATABASE_ERROR" })` fallback and records sanitized `finalizationFailures` diagnostics requiring verified reconciliation.
   - **On Rate Limit (`429 RATE_LIMIT`):** Calls `markUsageFailed(..., { failureType: "retryable", errorCode: "RATE_LIMIT" })`, scheduling backoff (`1/2/4/8` minutes, max `5` attempts) with the identical `identifier`.
   - **On Permanent Error (`INVALID_CONFIGURATION`, `PROVIDER_ERROR`):** Calls `markUsageFailed(..., { failureType: "permanent", errorCode })` (`nextRetryAt: null`).
   - **On Uncertain Outcome (Timeout, `NETWORK_ERROR`, `UNKNOWN_OUTCOME`):** Calls `markUsageFailed(..., { failureType: "uncertain", errorCode })` (`nextRetryAt: null`, `reconciliationRequired: true`). Never triggers an automatic retry.
4. **Verified Reconciliation Helper:**
   - `reconcileVerifiedAcceptedUsage(evidence, options)` is an internal administrative entry point (never mounted on public HTTP routes). It requires `evidence.verifiedWithStripe === true` and verifies all five frozen batch fields (`customerId`, `meterEventName`, `quantity`, `timestamp`, `identifier`) against the `TenantUsage` record before invoking `usageReconciliation.reconcileAcceptedUsage()`.

---

## 3. Stripe Webhook Flow (`POST /api/webhooks/stripe`)

Mounted in [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js) **before** `app.use(express.json())` and `/api` routes:

1. **Raw Body Capture & Signature Verification:** `express.raw({ type: "application/json", limit: "1mb" })` preserves the exact payload `Buffer`. `verifyStripeWebhookEvent(req.body, req.headers["stripe-signature"])` verifies the cryptographic signature with `STRIPE_WEBHOOK_SECRET`. Public route does not rely on `X-Tenant-Host` or JWT auth.
2. **Supported Event Filtering:** Unsubscribed valid signed events return `200 { processed: false, reason: "EVENT_TYPE_IGNORED" }`. Supported events:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid`
   - `invoice.payment_failed`
3. **Atomic Deduplication & Lease Claiming:** `webhookStore.claimWebhookEvent()` deduplicates `eventId` and enforces `unique_stripe_webhook_event` index presence (`INDEX_REQUIRED` -> `503`, `EVENT_CONFLICT` -> `409`, `ALREADY_PROCESSED` -> `200`, `BUSY_OR_NOT_DUE` -> `503`, `TERMINAL_FAILURE`/`ATTEMPTS_EXHAUSTED` -> `422`).
4. **Trusted Customer Resolution & Authoritative Subscription Sync:**
   - Calls `webhookStore.findTenantBillingByStripeCustomerId()` BEFORE contacting Stripe; never creates a `TenantBilling` row from webhook payloads. Unknown mappings fail cleanly (`MAPPING_CONFLICT`, `retryable: false`, HTTP `422`).
   - Calls `stripeClient.retrieveSubscription({ subscriptionId })` to fetch authoritative subscription lifecycle fields, verifying `subscription.customer === billingRecord.stripeCustomerId` and any non-empty `metadata.tenantId === billingRecord.tenantId`.
   - Normalizes `stripeSubscriptionId`, `subscriptionStatus`, `billingPeriodStart`, `billingPeriodEnd`, `stripePriceId`, `planName` (`findPlanByPriceId`), `billingInterval`, `billingIntervalCount`, and `billingCycleAnchorDay`.
   - Persists atomically via `webhookStore.markWebhookSucceeded()` with optimistic `expectedUpdatedAt` concurrency check (re-reading and re-retrieving up to `2` attempts on `STALE_BILLING_SNAPSHOT`).
   - Persists classified failures (`PROCESSING_FAILED`, `MAPPING_CONFLICT`, `INVALID_EVENT`) via `webhookStore.markWebhookFailed()` without logging raw bodies, secrets, or sensitive customer data.

---

## 4. Scheduler Configuration & Graceful Shutdown

Configured in [env.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/env.js) (and documented in [server/.env.example](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/.env.example)):

- `BILLING_USAGE_SYNC_ENABLED`: boolean (`"true"` / `"false"`), **disabled (`false`) by default**.
- `BILLING_USAGE_SYNC_INTERVAL_MS`: validated integer `5000..3600000` (default `60000`).
- `BILLING_USAGE_SYNC_BATCH_SIZE`: validated integer `1..500` (default `50`).

On `SIGINT`/`SIGTERM`, [gracefulShutdown.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/gracefulShutdown.js):

1. Closes the HTTP server (`server.close`) and halts/drains any in-flight `usageSyncWorker` batch concurrently (`Promise.all`).
2. Drains pending HTTP request usage writes (`drainPendingUsageWrites()`).
3. Closes all tenant database connections (`closeAllTenantConnections()`).
4. Disconnects the master database (`mongoose.disconnect()`).

---

## 5. Verification Commands

- `cd server; npm run test:usage-sync-worker`
- `cd server; npm run test:webhook-controller`
- `cd server; npm run test:stripe`
- `cd server; npm run test:billing`
- `cd server; npm run test:usage`
- `cd server; npm test`
- Live MongoDB transaction tests (only when `RUN_LIVE_BILLING_TESTS=1` and a transaction-capable `tenantos_master` DB is configured):
  `cd server; $env:RUN_LIVE_BILLING_TESTS="1"; npm run test:billing-live`
