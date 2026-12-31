# TenantOS — Week 4 Backend Final Audit & Completion Report

**Date:** 31 December 2026  
**Repository:** `Khushi5155/TenantOs-12` (`server/`)  
**Branch:** `feature/tenant-resolution` (base HEAD `a9736f1` + final audit fixes)  
**Scope:** Complete Week 1–4 Backend Audit, Security Hardening, Live Worker Test Repair, Dependency Patching & Verification

---

## 1. Implemented Backend Features (Weeks 1–4)

- **Week 1–2 Core Multi-Tenancy & Auth:** Master MongoDB (`tenantos_master`) tenant registry ([Tenant.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/Tenant.js)), strict subdomain resolution ([tenantResolver.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantResolver.js)), database-per-tenant connection caching & isolation ([tenantConnectionManager.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/tenantConnectionManager.js), [tenantDatabase.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantDatabase.js)), HS256 JWT issuance/verification ([token.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/token.js), [authMiddleware.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/authMiddleware.js)), and centralized error redaction ([errorHandler.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/errorHandler.js), [redact.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/redact.js)).
- **Week 3 Dynamic RBAC & Audit Logging:** Centralized permission & feature catalogues, tenant-scoped `Role`, `Invitation`, `FeatureFlag`, `AuditLog`, and `User` models, dynamic database-backed `requirePermission()` middleware, transactional role/invitation/user operations (`tenantTransaction.js`), and immutable audit logging.
- **Week 4 Billing, Usage Tracking, Stripe SDK, Webhooks & Sync Worker:**
  - Central master-DB `api_requests` tracking ([usageTracking.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageTracking.service.js), [trackBillableUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/trackBillableUsage.js)).
  - Usage aggregation & calendar/anchor billing cycles ([billingUsage.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/billingUsage.service.js)).
  - Tenant customer/subscription store & billing services ([tenantBillingStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/tenantBillingStore.service.js), [billing.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/billing.service.js), [billingRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/billingRoutes.js)).
  - Single centralized `stripe@23.4.0` SDK integration ([stripe.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/stripe.service.js)).
  - Transactional usage synchronization, webhook deduplication, and verified acceptance reconciliation stores ([usageSyncStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncStore.service.js), [webhookStore.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/webhookStore.service.js), [usageReconciliation.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageReconciliation.service.js)).
  - Concurrency-safe usage sync worker ([usageSyncWorker.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageSyncWorker.service.js)), raw-body Stripe webhook route/controller ([stripeWebhookRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/stripeWebhookRoutes.js), [stripeWebhookController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/stripeWebhookController.js)), opt-in scheduler startup ([server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js)), and ordered draining ([gracefulShutdown.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/gracefulShutdown.js)).

---

## 2. Mounted API Endpoints & Permissions

| Method | Path | Middleware Chain / Auth | Required Permission | Billable (`api_requests`) |
|---|---|---|---|---|
| `GET` | `/api/health` | Public | — | Excluded |
| `GET` | `/api/tenant/resolve` | `tenantResolver` | — | Excluded |
| `POST` | `/api/auth/login` | `tenantResolver -> loginRateLimiter -> tenantDatabase` | Public (credentials) | Excluded |
| `GET` | `/api/auth/me` | `tenantResolver -> authMiddleware -> tenantDatabase` | Authenticated user | Excluded |
| `POST` | `/api/invitations/accept` | `tenantResolver -> acceptRateLimiter -> tenantDatabase` | Public (invite token) | Excluded |
| `GET` / `POST` / `DELETE` | `/api/invitations`, `/api/invitations/:id` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission -> trackBillableUsage` | `users.view` / `users.invite` | Yes (`2xx` only) |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/roles`, `/api/roles/:id` | Same protected chain | `roles.view` / `roles.create` / `roles.update` / `roles.delete` | Yes (`2xx` only) |
| `GET` / `PATCH` | `/api/users`, `/api/users/:id/role` | Same protected chain | `users.view` / `roles.assign` | Yes (`2xx` only) |
| `GET` / `PATCH` | `/api/features`, `/api/features/:key` | Same protected chain | `features.view` / `features.manage` | Yes (`2xx` only) |
| `GET` | `/api/permissions` | Same protected chain | `roles.view` | Yes (`2xx` only) |
| `GET` | `/api/billing/usage`, `/api/billing/usage/history`, `/api/billing/subscription` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("billing.view")` | `billing.view` | Excluded |
| `POST` | `/api/billing/checkout-session`, `/api/billing/portal-session` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("billing.manage")` | `billing.manage` | Excluded |
| `POST` | `/api/webhooks/stripe` | Pre-JSON `express.raw` -> Stripe webhook signature (`STRIPE_WEBHOOK_SECRET`) | Cryptographic Stripe signature | Excluded |

---

## 3. Tenant Isolation Design

- Every tenant-facing endpoint resolves `req.tenant` from `tenantos_master` via validated hostname/subdomain rules (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, max 63 chars, rejecting reserved hosts and rejecting `TENANT_HOST_SOURCE=header` in `production`), freezes `req.tenant` and `req.tenant.branding`, and binds `req.tenantConnection` strictly to the tenant database via `tenantDatabase` (explicitly rejecting `tenantos_master` and unready/mismatched connections).
- `authMiddleware` clears any pre-populated `req.user`, verifies HS256 JWT `issuer: "tenantos"`, `sub`, and `tenantId`, rejects `req.tenant.tenantId !== decoded.tenantId` with `403 TENANT_MISMATCH`, and freezes `req.user`.
- `billing.validator.js` rejects client override fields (`tenantId`, `databaseName`, `priceId`, `stripePriceId`, `customerId`, `stripeCustomerId`, `subscriptionId`, `stripeSubscriptionId`, redirect URLs, `mode`).
- Central billing collections in `tenantos_master` are explicitly guarded by `assertMasterDatabaseConnection()` (`readyState === 1` and `name === "tenantos_master"`).
- Stripe webhooks never derive or create a tenant from payload metadata alone; tenant identity resolves exclusively from persisted `TenantBilling.stripeCustomerId` and is cross-checked against retrieved Stripe `subscription.customer` and `metadata.tenantId`.

---

## 4. Database & Index Contracts

- **Tenant Databases (`tenantos_acme`, `tenantos_globex`, etc.):** Registered exclusively on `req.tenantConnection` (`User`, `Role`, `Invitation`, `FeatureFlag`, `AuditLog`). Never registered on the default Mongoose connection.
- **Master Database (`tenantos_master`) Billing Collections:**
  - `tenant_billing` ([TenantBilling.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/TenantBilling.js)): unique `tenantId`, partial unique `stripeCustomerId`, partial unique `stripeSubscriptionId`.
  - `tenant_usage` ([TenantUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/TenantUsage.js)): daily UTC midnight `[periodStart, periodEnd)` buckets, unique `(tenantId, metric, periodStart, periodEnd)`, partial unique `stripeEventId`, `usage_sync_queue`, lock/claim/attempt/idempotency fields (`idempotencyKey` regex `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`).
  - `usage_sync_logs` ([UsageSyncLog.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/UsageSyncLog.js)): unique `(usageRecordId, attemptCount)`, partial unique `(usageRecordId)` for `status: "success"`.
  - `stripe_webhook_events` ([StripeWebhookEvent.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/StripeWebhookEvent.js)): unique `eventId`, `webhook_expired_claims`, `webhook_retry_queue`.
- **Index Deployment Scripts (External Atlas Execution Required):** [ensureBillingIndexes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/scripts/ensureBillingIndexes.js) and [ensureWebhookIndexes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/scripts/ensureWebhookIndexes.js).

---

## 5. Stripe Integration Summary

- Single `stripe@23.4.0` SDK client in [stripe.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/stripe.service.js) with pinned `DEFAULT_STRIPE_API_VERSION = "2024-12-18.acacia"`, `STRIPE_TIMEOUT_MS` (`10000` default), `STRIPE_MAX_NETWORK_RETRIES` (`2` default), and non-production `sk_test_` / `rk_test_` key enforcement.
- Exports `createStripeClient()` (`createCustomer`, `createCheckoutSession`, `createBillingPortalSession`, `retrieveSubscription`, `submitUsageMeterEvent`), standalone `submitUsageMeterEvent()`, `retrieveSubscription()`, `verifyStripeWebhookEvent()`, `getStripeSecretKey()`, and `getStripeMeterEventName()`.
- Meter events pass caller-supplied `identifier` identically as Stripe `identifier` and HTTP `idempotencyKey`, positive integer `quantity` as `payload.value = String(quantity)`, and explicit `timestamp` (`periodEnd - 1s`) as integer UTC Unix seconds.
- **Meter Event Name Verification Notice:** [server/.env.example](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/.env.example) sets `STRIPE_METER_EVENT_NAME=tenantos_api_requests`, whereas an earlier developer smoke report ([docs/week-4-usage-sync-report.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-usage-sync-report.md)) recorded a manual test with `api_requests`. Confirm the active meter `event_name` in Stripe Dashboard before live sync execution.

---

## 6. Webhook Handling

- Mounted at `POST /api/webhooks/stripe` before `express.json()` in [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js) with `express.raw({ type: "application/json", limit: "1mb" })`.
- Cryptographically verifies the untouched `Buffer` payload via `verifyStripeWebhookEvent(req.body, req.headers["stripe-signature"])`. Unsubscribed valid signed events return `200 { processed: false, reason: "EVENT_TYPE_IGNORED" }`.
- Supports the 6 agreed event types (`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`).
- Claims atomically via `claimWebhookEvent()`, resolves tenant via `findTenantBillingByStripeCustomerId()` before calling `retrieveSubscription()`, rejects customer/tenant mismatches (`MAPPING_CONFLICT`), enforces optimistic `expectedUpdatedAt` checks via `markWebhookSucceeded()` (with bounded stale-snapshot retry), and persists classified failures via `markWebhookFailed()` without logging raw payloads or secrets.

---

## 7. Usage Worker Behavior

- Configured in [env.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/env.js): `BILLING_USAGE_SYNC_ENABLED` (**`false` by default**), `BILLING_USAGE_SYNC_INTERVAL_MS` (`5000..3600000`, default `60000`), `BILLING_USAGE_SYNC_BATCH_SIZE` (`1..500`, default `50`).
- When enabled in `startServer()`, `server.js` validates `getStripeSecretKey(env)` and `getStripeMeterEventName(env)` before connecting and starting the worker.
- Each cycle (`runNow()`) guards against overlapping in-process executions (`WORKER_ALREADY_RUNNING`), recovers expired usage & webhook leases, claims eligible records atomically, validates the frozen payload and active lease, calls `submitUsageMeterEvent(claim.payload)` directly, and finalizes via `markUsageSynced()` or `markUsageFailed()`.
- **Uncertain & Post-Acceptance Safety:** Timeout/network/5xx errors classify as `uncertain` (`nextRetryAt: null`) and never auto-resubmit. Database finalization failure after Stripe acceptance records a bounded `DATABASE_ERROR` / `uncertain` fallback and sanitized diagnostic entry without re-submitting to Stripe; `reconcileVerifiedAcceptedUsage()` enforces independent 5-field match evidence before invoking `reconcileAcceptedUsage()`.
- On `SIGINT`/`SIGTERM`, `gracefulShutdown.js` closes the HTTP server and stops/drains active worker batches concurrently (`Promise.all`), then drains pending HTTP usage writes, closes all tenant DB connections, and disconnects `tenantos_master`.

---

## 8. Security & Dependency Checks

- **Tracked Secret Scan:** Scanned all Git-tracked files (`git ls-files`). Only `server/.env.example` matches `*.env*`; `.env` and `.env.*` are excluded via root and server `.gitignore`. Only documentation placeholder `docs/database-setup.md:35` and synthetic redaction test string `server/src/tests/billing/usageSyncWorker.service.test.js:302` matched credential patterns. Zero real secrets exist in tracked files.
- **Dependency Audit & Patch:** Initial `npm audit` identified a runtime moderate vulnerability in `mongoose >=9.0.0-0 <9.13.5` (`GHSA-5cx5-32j5-vrmm`) plus dev-only `minimatch` advisories under `nodemon`. Patched `mongoose` from `^9.13.2` to `^9.13.5` (`npm install mongoose@9.13.5`) and applied `npm audit fix` to patch devDependency `nodemon` (`3.1.14` -> `3.1.15`, updating transitive `minimatch` `10.2.6` -> `11.0.31`) without major version upgrades. Post-fix `npm audit` and `npm audit --omit=dev` both report **`found 0 vulnerabilities`**.
- **Syntax & Lockfile Integrity:** All **161** JS files under `server/src/` passed `node --check` (`0` errors); `server/package.json` and `server/package-lock.json` parsed cleanly; `npm ci --ignore-scripts --dry-run` exited `0`; `git diff --check` exited `0`.
- **Defects Repaired:** Fixed corrupted merge leftovers in [usageSyncWorker.live.test.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/tests/billing/usageSyncWorker.live.test.js) (removed duplicate declarations, duplicate `syncStatus` key, incompatible `runOnce()` calls, and duplicate `mongoose.disconnect()` in `finally`, plus added production-environment guard) and added `test:billing-live` to [package.json](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/package.json).

---

## 9. Test Commands & Actual Results

### A. Automated Mocked & Offline Schema Tests (Executed in This Audit Session After Final Edits)

| Scope | Command | Result |
|---|---|---|
| Complete backend suite (mocked DB & Stripe) | `cd server; npm test` | **328 passed, 0 failed, 0 skipped** (`68` suites, `13265.9318ms`) |
| Billing Mongoose schemas (`TenantUsage`, `TenantBilling`, `UsageSyncLog`) | `cd server; node --test src/tests/billing/database/billingSchemas.test.js src/tests/billing/database/tenantUsage.test.js` | **51 passed, 0 failed, 0 skipped** |
| Live suite gating verification (`RUN_LIVE_BILLING_TESTS` unset) | `cd server; npm run test:billing-live` | **0 passed, 0 failed, 4 skipped** (`# SKIP` across all 4 live files) |

Pre-patch targeted runs in earlier audit steps also passed (`0` failures) before the `mongoose@9.13.5` and `nodemon@3.1.15` lockfile patches (`test:usage` 16/16, `test:billing` 21/21, `test:stripe` 31/31, `test:usage-sync-worker` 6/6, `test:webhook-controller` 5/5, `test:rbac` 126/126, `test:isolation` 11/11, `test:auth` 6/6, `test:auth-integration` 11/11, `test:security-fixes` 12/12). Post-patch `cd server; npm test` re-ran all configured regression suites (`328 passed, 0 failed, 0 skipped`).

### B. MongoDB Live Integration Tests (Not Executed in This Session)

- Command: `cd server; $env:RUN_LIVE_BILLING_TESTS="1"; npm run test:billing-live`
- Covers `usageSyncWorker.live.test.js`, `usageSyncStore.live.test.js`, `webhookStore.live.test.js`, and `usageReconciliation.live.test.js` against `tenantos_master` (mocking Stripe HTTP calls).
- **Status in this audit:** Intentionally skipped (`RUN_LIVE_BILLING_TESTS !== "1"`). Prior execution evidence reported by teammates in [docs/week-4-usage-sync-report.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-usage-sync-report.md) was not re-verified against live Atlas here.

### C. Actual Stripe Test-Mode Evidence (Not Executed in This Session)

- Live Stripe API requests (Checkout, Billing Portal, Meter Events, live webhook deliveries) were **not** executed during this audit. Prior manual smoke-test notes exist in [docs/week-4-usage-sync-report.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-usage-sync-report.md) (noting meter event name `api_requests`).

### D. Tests Not Executed

- Live MongoDB Atlas suite with `RUN_LIVE_BILLING_TESTS=1`.
- End-to-end live Stripe test-mode worker and webhook runtime verification.
- Client/frontend (`client/`) test and build suites (out of backend scope).

---

## 10. Secret Scan Findings

- **Tracked files scanned:** All Git-tracked files (`git ls-files`).
- **Findings:** Zero real credentials, API keys, webhook secrets, JWT secrets, or private keys exist in tracked files. Both `.gitignore` files properly ignore `.env` and `.env.*` while retaining `server/.env.example`.

---

## 11. Known Limitations & Pending External Configuration

1. Confirm live Stripe Dashboard meter `event_name` (`tenantos_api_requests` in [server/.env.example](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/.env.example) vs `api_requests` in [docs/week-4-usage-sync-report.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-usage-sync-report.md)) plus active metered recurring Price IDs (`STRIPE_PRICE_*`), redirect URLs (`STRIPE_SUCCESS_URL`, `STRIPE_CANCEL_URL`, `STRIPE_PORTAL_RETURN_URL`), Customer Portal configuration, and `STRIPE_WEBHOOK_SECRET`.
2. Deploy billing and webhook unique/queue indexes onto the confirmed target `tenantos_master` cluster (`ensureBillingIndexes.js` -> 13 indexes across `tenant_usage`, `tenant_billing`, `usage_sync_logs`; `ensureWebhookIndexes.js` -> 3 indexes on `stripe_webhook_events`) via preflight first, then `--apply`.
3. Execute `RUN_LIVE_BILLING_TESTS=1 npm run test:billing-live` against an isolated non-production replica-set `tenantos_master` cluster and perform live Stripe test-mode webhook/meter verification before setting `BILLING_USAGE_SYNC_ENABLED=true`.

---

## 12. Final Completion Status

The TenantOS Week 1–4 backend is **code-complete, security-audited (`0` npm audit vulnerabilities), dependency-patched (`mongoose@^9.13.5`, `nodemon@3.1.15`), syntax-verified (`161/161` JS files), and verified across all `328` automated backend tests and `51` schema validation checks** with zero failures. External live Atlas and live Stripe test-mode verification remain pending operational environment confirmation.
