# TenantOS — API Usage Tracking Architecture & Operational Guide

**Phase:** Week 4, Phase 2 — Backend API Usage Tracking  
**Primary Metric:** `api_requests` ([billing.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/billing.js))  
**Source Modules:**
- [usageTracking.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/usageTracking.service.js)
- [trackBillableUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/trackBillableUsage.js)
- Reuses Member 2 contracts: [TenantUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/TenantUsage.js), [billingModels.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/billingModels.js), [billing.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/billing.js)

---

## 1. Metric & Tenant Identity Source

- **Metric:** `api_requests` (only keys defined in `VALID_USAGE_METRICS` are accepted).
- **Authoritative Tenant Identity:** Derived **exclusively** from `req.tenant.tenantId`, which is resolved from the incoming hostname against the `tenants` master registry and frozen by [tenantResolver.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantResolver.js).
- **Cross-Verification:** [trackBillableUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/trackBillableUsage.js) verifies:
  1. `req.tenant.tenantId` is present and `req.tenant.status === "active"`.
  2. `req.user.userId` and `req.user.tenantId` are present and `req.user.tenantId === req.tenant.tenantId`.
  3. `req.authorization` is present on RBAC-protected routes.
- **Anti-Spoofing:** Client-supplied `tenantId` (`req.body`, `req.query`, `X-Tenant-Id`), `databaseName` (`X-Database-Name`), and client `quantity` values are completely ignored for usage attribution; each completed billable request always records `quantity = 1`.

---

## 2. Master Database Storage & Daily UTC Windows

- **Centralized Storage Exception:** Unlike tenant business/RBAC data (which strictly lives on per-tenant connections `tenantos_acme`, `tenantos_globex`), aggregated usage batches are stored centrally in `tenantos_master` (`tenant_usage` collection) via Member 2's `getTenantUsageModel(mongoose.connection)` in [billingModels.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/billingModels.js). Non-master or disconnected connections are rejected (`503 BILLING_DATABASE_UNAVAILABLE`).
- **UTC Half-Open Window `[periodStart, periodEnd)`:**
  - `getUtcDayWindow(timestamp)` computes:
    - `periodStart`: UTC midnight (`00:00:00.000Z`, inclusive)
    - `periodEnd`: `periodStart + 86,400,000 ms` (next UTC midnight `00:00:00.000Z`, exclusive)
  - Batch identity is uniquely defined by `(tenantId, metric, periodStart, periodEnd)`.

---

## 3. Atomic `$inc`, Pending-Only Rule & `E11000` Concurrency Handling

1. **Input Validation (Service Layer):** `recordApiUsage()` validates `tenantId` (`/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/`), `metric` (`VALID_USAGE_METRICS`), positive safe integer `quantity`, and `timestamp` in JavaScript before issuing any Mongoose update (never relying solely on Mongoose `$inc` update validators).
2. **Atomic Upsert (`syncStatus: "pending"`):**
   - Executes `TenantUsage.findOneAndUpdate(pendingFilter, { $inc: { quantity }, $setOnInsert: { tenantId, metric, periodStart, periodEnd, syncStatus: "pending", syncedAt: null } }, { upsert: true, new: true, setDefaultsOnInsert: true })`.
   - `pendingFilter` explicitly includes `syncStatus: "pending"` so `processing`, `synced`, and `failed` records are **never** mutated.
3. **Bounded `E11000` Retry & Reopened-Pending Recovery:**
   - Concurrent first-request inserts or finalized-batch collisions under `unique_tenant_usage_window` can raise MongoDB duplicate key error `E11000`.
   - `isRelevantDuplicateKeyError()` catches only matching duplicate-key errors (excluding unrelated indexes such as `unique_stripe_usage_event` and non-duplicate DB failures).
   - Performs a bounded retry with `upsert: false` keeping `syncStatus: "pending"` in the filter.
   - If that retry matches `0` documents, it inspects `findOne(baseFilter)`:
     - If the batch transiently reopened to `"pending"` (e.g., a processing lock released), it executes **one** final bounded conditional `$inc` increment against `"pending"`. A `"pending"` batch is **never** misclassified as finalized.
     - Only non-`pending` batches (`processing`, `synced`, `failed`) or empty results return the explicit `closed_batch` outcome.
4. **Closed/Finalized Batch Behavior:**
   - When the existing batch is finalized (`processing`, `synced`, or `failed`), the service returns:
     - `{ recorded: false, outcome: "closed_batch", code: "USAGE_BATCH_CLOSED", syncStatus, batchId, requestedQuantity, periodStart, periodEnd }`
   - It **never** creates a second daily record for that window, **never** mutates finalized batches, and surfaces the condition via a sanitized structured warning log in `trackBillableUsage`.

---

## 4. Middleware Order, Allowlist & Exclusions

### Middleware Pipeline
```text
helmet -> cors (OPTIONS) -> express.json -> tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission -> trackBillableUsage -> controller
```
- Mounted explicitly per route on allowlisted routers—never globally on `/api`.
- Uses `req[USAGE_TRACKING_SYMBOL]` to prevent double counting if middleware is attached twice to one request.

### Allowlisted Billable Endpoints
| Router | Mounted Endpoints | Required Permission |
|---|---|---|
| [roleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/roleRoutes.js) | `GET /api/roles`, `GET /api/roles/:id`, `POST /api/roles`, `PATCH /api/roles/:id`, `DELETE /api/roles/:id` | `roles.view`, `roles.create`, `roles.update`, `roles.delete` |
| [permissionRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/permissionRoutes.js) | `GET /api/permissions` *(Pending D3 confirmation)* | `roles.view` |
| [userRoleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/userRoleRoutes.js) | `GET /api/users`, `GET /api/users/:id/role`, `PATCH /api/users/:id/role` | `users.view`, `roles.assign` |
| [invitationRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/invitationRoutes.js) | `GET /api/invitations`, `POST /api/invitations`, `DELETE /api/invitations/:id` | `users.view`, `users.invite` |
| [featureRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/featureRoutes.js) | `GET /api/features`, `PATCH /api/features/:key` | `features.view`, `features.manage` |

### Excluded Endpoints & Request Classes (Never Counted)
- `GET /api/health`
- `GET /api/tenant/resolve`
- `OPTIONS` CORS preflight requests
- `POST /api/auth/login` and `GET /api/auth/me`
- `POST /api/invitations/accept`
- Future Stripe webhook endpoints (`POST /api/webhooks/stripe`), billing/usage endpoints (`/api/usage`, `/api/billing/*`), and internal cron/sync processes
- Unmatched routes (`404 ROUTE_NOT_FOUND`)
- Authentication (`401`), tenant mismatch (`403 TENANT_MISMATCH`), RBAC (`403 FORBIDDEN`), and feature-disabled (`403 FEATURE_DISABLED`) rejections

---

## 5. Counting Policy, Persistence Reliability & Pending Team Decisions

1. **Response Counting Policy *(Pending Team Confirmation — D1)*:**
   - The pure policy helper `defaultShouldCountResponse(req, res)` in [trackBillableUsage.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/trackBillableUsage.js) currently counts **completed `2xx` responses only** (`res.writableFinished`, `!res.destroyed`, `!res.socket?.destroyed`, `!req.aborted`, `!(req.destroyed && req.complete !== true)`, and `res.statusCode` in `[200, 300)`), excluding `400`/`404`/`409`/`5xx` and prematurely destroyed/aborted requests while preserving normal `POST`/`PATCH` streams consumed by `express.json()`.
   - Policy status: **proposed baseline, not yet finalized by Shyam/Ankit**. Isolated in `defaultShouldCountResponse` so status rules can change without modifying `usageTracking.service.js`.
2. **Allowlist Decision *(Pending Team Confirmation — D3)*:**
   - Confirm whether `GET /api/permissions` should remain on the billable allowlist alongside `/api/roles`.
3. **Persistence Reliability Limitation & Graceful Shutdown Drain:**
   - `trackBillableUsage` persists usage inside `res.once("finish", ...)` **after** the HTTP response has flushed to the client, tracking active in-flight write promises in a bounded active-only `Set` (`inFlightUsageWrites`).
   - [gracefulShutdown.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/gracefulShutdown.js) calls `drainPendingUsageWrites({ timeoutMs: 5000 })` after `server.close()` drains HTTP connections and **before** `mongoose.disconnect()`, preventing clean shutdowns from cutting off in-flight writes.
   - **Durability Caveat:** No unbounded memory queue is maintained, and `SIGINT`/`SIGTERM` draining does not protect against hard process crashes or master-DB outages after HTTP response flush—so **at-most-once best-effort persistence** applies (not exactly-once durable delivery). Production invoicing requires evaluating a durable write-ahead outbox/journal.
4. **Index Deployment Status (Member 2 — Shyam):**
   - `TenantUsage.js` declares `unique_tenant_usage_window` and query indexes with `autoIndex: false` and `autoCreate: false`. Live MongoDB Atlas index deployment and verification remain pending controlled execution by Shyam; unit/integration tests in offline mode use mocked/in-memory stores and do not verify live Atlas indexes.
5. **Late-Arrival & Batch Finalization Policy *(Pending Shyam & Ankit Confirmation)*:**
   - Current behavior detects finalized batches (`processing`, `synced`, `failed`), returns `USAGE_BATCH_CLOSED`, emits a warning log, and refuses to mutate finalized records or create duplicates for the same UTC day.
   - Whether late-arriving usage triggers delta batches or requires closing only strictly past UTC days (`periodEnd <= currentUtcDayStart`) must be finalized jointly with Member 2 (Shyam) and Member 4 (Ankit) before Stripe sync is enabled.

---

## 6. Test Commands & Verified Results (26 December 2026)

| Check | Command | Passed | Failed | Skipped | Mode |
|---|---|---:|---:|---:|---|
| Billing usage service & middleware | `cd server && npm run test:usage` | 16 | 0 | 0 | Mocked master & tenant DB / HTTP (2 suites) |
| Member 2 `TenantUsage` schema suite | `cd server && node --test src/tests/billing/database/tenantUsage.test.js` | 26 | 0 | 0 | Mongoose schema validation |
| Backend full suite | `cd server && npm test` | 265 | 0 | 0 | Mocked DB / schema (62 suites) |
| RBAC suite | `cd server && npm run test:rbac` | 126 | 0 | 0 | Mocked DB / schema |
| Tenant isolation suite | `cd server && npm run test:isolation` | 11 | 0 | 0 | Mocked DB / HTTP (7 suites) |
| Auth middleware unit suite | `cd server && npm run test:auth` | 6 | 0 | 0 | Unit |
| Auth tenant integration | `cd server && npm run test:auth-integration` | 11 | 0 | 0 | Mocked DB / HTTP (5 suites) |

- **Offline / Environment Limitations:** Live MongoDB Atlas index deployment and real Atlas multi-document transaction persistence were **not executed** in this offline environment (`querySrv ETIMEOUT` on Atlas SRV DNS).
