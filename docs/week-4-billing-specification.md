# TenantOS Week 4 — API Usage Billing Specification & Backend Architecture Audit

| Field | Details |
|---|---|
| **Document Owner** | Member 1 — Backend Integration, Security & Billing Middleware |
| **Phase** | Week 4, Phase 1 — Billing Requirements & Architecture Audit |
| **Date** | 25 December 2026 |
| **Branch Reviewed** | `feature/tenant-resolution` |
| **Primary Usage Metric** | `api_requests` |
| **Status** | Audit Complete — Design & Contract Decisions Ready for Team Review |

> **Scope Notice:** This is a Phase 1 architecture audit and specification only. No application source files, schemas, routes, or usage middleware were created or modified in this phase.

---

## 1. Existing Backend Architecture Audit

Inspection of the current Express backend confirms a strict database-per-tenant architecture split across one master registry database and isolated per-tenant databases:

1. **Application Entry & Global Middleware ([server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js)):**
   - Registers `helmet()`, explicit-origin `cors(...)` (handling `OPTIONS` preflight directly and permitting `GET, POST, PUT, PATCH, DELETE, OPTIONS` with headers `Content-Type, Authorization, X-Tenant-Host`), and `express.json()`.
   - Mounts all REST routes under `/api` via [routes/index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js), followed by [notFound.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/notFound.js) (`404 ROUTE_NOT_FOUND`) and centralized [errorHandler.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/errorHandler.js).
   - **Important Future Webhook Observation:** Because `app.use(express.json())` is registered globally before `app.use("/api", apiRoutes)`, future Stripe webhook routes (`POST /api/webhooks/stripe`) requiring unparsed raw request bytes for signature verification must capture `req.rawBody` via `express.json({ verify })` or mount with `express.raw({ type: "application/json" })` prior to JSON body parsing.

2. **Master Database (`tenantos_master`) vs Tenant Databases:**
   - [database.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/database.js) connects the default Mongoose instance (`mongoose.connection`) strictly to `dbName: "tenantos_master"`, which currently registers [Tenant.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/Tenant.js) (`tenants` collection).
   - [tenantConnectionManager.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/tenantConnectionManager.js) *(Member 2 ownership — unchanged)* validates each tenant against the master `Tenant` registry, prevents `tenantos_master` fallback, caches pooled Mongoose connections keyed by `tenantId`, and rejects unready/mismatched connections.
   - [tenantContext.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/tenantContext.js) and [tenantModels.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/tenantModels.js) enforce `req.tenantConnection` isolation for tenant business models (`User`, `Role`, `Invitation`, `FeatureFlag`, `AuditLog`).

3. **Existing Billing & Feature Readiness:**
   - [permissions.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/permissions.js) already defines canonical billing permissions `billing.view` and `billing.manage`.
   - [features.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/features.js) already defines `usage_analytics` (`defaultEnabled: false`) and `metered_billing` (`defaultEnabled: false`), and `PERMISSION_FEATURE_MAP` binds both `billing.view` and `billing.manage` to `metered_billing`.
   - [Project_api&security.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/Project_api&security.md) documents future Week 4 routes (`GET /api/usage`, `POST /api/billing/checkout`, `POST /api/webhooks/stripe`), which are **not yet implemented or mounted** in `server/src/routes/`.
   - **Unmounted Legacy Route Files:** `server/src/routes/role.routes.js`, `invitation.routes.js`, and `user.routes.js` remain unmounted on disk (tested only by unit controller tests) and are excluded from [routes/index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js).

---

## 2. Middleware Execution Order & Usage Tracking Insertion Point

### 2.1 Actual Request Pipeline (Mounted Protected Routes)

Every RBAC-protected tenant business route in `server/src/routes/` executes this verified order:

```text
Incoming HTTP Request
  1. helmet()                         — Security headers (server.js)
  2. cors(...)                        — Origin allowlist; answers OPTIONS preflight immediately
  3. express.json()                   — JSON body parsing
  4. tenantResolver                   — Extracts host/X-Tenant-Host, queries master DB, verifies active,
                                        attaches frozen req.tenant (tenantResolver.js)
  5. authMiddleware                   — Verifies Bearer JWT (HS256, iss: "tenantos", exp), checks
                                        req.user.tenantId === req.tenant.tenantId, attaches frozen req.user
  6. tenantDatabase                   — Acquires validated connection from tenantConnectionManager,
                                        attaches req.tenantConnection (tenantDatabase.js)
  7. requirePermission(key)           — Queries tenant DB User/Role/FeatureFlag dynamically, enforces
                                        default-deny + feature flags, attaches frozen req.authorization
  8. [PROPOSED USAGE TRACKING POINT]  — Attaches once-per-request res.once("finish", ...) hook
  9. Controller / Service             — Executes tenant business logic and writes HTTP response
 10. notFound                         — Unmatched routes -> 404 ROUTE_NOT_FOUND
 11. errorHandler                     — Centralized safe JSON error mapping + sensitive text redaction
```

> **Note on Auth Routes ([auth.routes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/auth.routes.js)):**
> - `POST /api/auth/login`: `tenantResolver -> loginRateLimiter -> tenantDatabase -> login`
> - `GET /api/auth/me`: `tenantResolver -> authMiddleware -> tenantDatabase -> getCurrentUser` (does not use `requirePermission`)
> - `POST /api/invitations/accept`: `tenantResolver -> acceptRateLimiter -> tenantDatabase -> acceptInvitation` (public onboarding)

### 2.2 Safest Insertion Point for Usage Tracking

The safest point to register usage recording is **immediately after `requirePermission(...)` (Step 8) and before the controller**, using an idempotent `res.once("finish", ...)` listener attached only on explicitly opted-in billable routes:

1. **Guarantees Tenant & Auth Validity Before Tracking:** Requests rejected by `tenantResolver` (`400`/`403`/`404`), `authMiddleware` (`401`/`403 TENANT_MISMATCH`), `tenantDatabase` (`503`), or `requirePermission` (`403 FORBIDDEN`/`FEATURE_DISABLED`) never reach Step 8.
2. **Evaluates Final HTTP Outcome:** Deferring persistence until `res.once("finish", ...)` allows inspecting the actual finalized `res.statusCode` before deciding whether the request counts under the Counting Policy (Section 5).
3. **Prevents Accidental Counting on Excluded Infrastructure/404 Paths:** Global mounting on `app.use("/api", ...)` is discouraged because `/api/health`, `/api/tenant/resolve`, unmounted 404 paths, and failed auth middleware would all traverse global pre-router hooks. Route-level middleware (or an explicit post-auth billable wrapper) enforces strict allowlist control plus a per-request sentinel flag (`Symbol.for("tenantos.usageTracked")`) to block duplicate counting if middleware is mounted twice.

---

## 3. Exact Billable Route Allowlist (Mounted Routes Audit)

Every currently mounted endpoint in [routes/index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js) has been audited below:

| Method | Full Mounted Path | Router / Controller | Auth Required | Required Permission (`requirePermission`) | Classification | Rationale |
|---|---|---|---|---|---|---|
| `GET` | `/api/health` | `routes/index.js` (inline) | Public | None | **EXCLUDED** | Liveness/health probe; no tenant context. |
| `GET` | `/api/tenant/resolve` | `tenant.routes.js` -> `tenant.controller.js#resolveTenant` | Public | None | **EXCLUDED** | Pre-auth tenant lookup & branding bootstrap. |
| `POST` | `/api/auth/login` | `auth.routes.js` -> `auth.controller.js#login` | Public (`tenantDatabase`) | None | **EXCLUDED** *(Confirm)* | Authentication handshake; should not bill login attempts/failures. |
| `GET` | `/api/auth/me` | `auth.routes.js` -> `auth.controller.js#getCurrentUser` | Bearer JWT (`tenantDatabase`) | None | **EXCLUDED (Recommended — Open Decision)** | Session hydration & frontend `refreshPermissions()` check; see Section 10. |
| `GET` | `/api/roles` | `roleRoutes.js` -> `roleController.js#getRoles` | Bearer JWT | `roles.view` | **BILLABLE** | Tenant-scoped authenticated RBAC business read. |
| `GET` | `/api/roles/:id` | `roleRoutes.js` -> `roleController.js#getRole` | Bearer JWT | `roles.view` | **BILLABLE** | Tenant-scoped authenticated RBAC business read. |
| `POST` | `/api/roles` | `roleRoutes.js` -> `roleController.js#createRole` | Bearer JWT | `roles.create` (`custom_roles`) | **BILLABLE** | Tenant-scoped RBAC mutation. |
| `PATCH` | `/api/roles/:id` | `roleRoutes.js` -> `roleController.js#updateRole` | Bearer JWT | `roles.update` (`custom_roles`) | **BILLABLE** | Tenant-scoped RBAC mutation. |
| `DELETE` | `/api/roles/:id` | `roleRoutes.js` -> `roleController.js#deleteRole` | Bearer JWT | `roles.delete` (`custom_roles`) | **BILLABLE** | Tenant-scoped RBAC mutation. |
| `GET` | `/api/permissions` | `permissionRoutes.js` -> `permissionController.js#getPermissions` | Bearer JWT | `roles.view` | **BILLABLE** *(Confirm)* | Authenticated RBAC read behind `requirePermission("roles.view")`; confirm if static catalogue reads stay billable. |
| `GET` | `/api/users` | `userRoleRoutes.js` -> `userRoleController.js#getUsers` | Bearer JWT | `users.view` | **BILLABLE** | Tenant directory query against tenant `User` & `Role` collections. |
| `GET` | `/api/users/:id/role` | `userRoleRoutes.js` -> `userRoleController.js#getUserRole` | Bearer JWT | `users.view` | **BILLABLE** | Tenant user role lookup. |
| `PATCH` | `/api/users/:id/role` | `userRoleRoutes.js` -> `userRoleController.js#assignUserRole` | Bearer JWT | `roles.assign` | **BILLABLE** | Tenant user role assignment mutation. |
| `GET` | `/api/invitations` | `invitationRoutes.js` -> `invitationController.js#getInvitations` | Bearer JWT | `users.view` | **BILLABLE** | Tenant invitation listing. |
| `POST` | `/api/invitations` | `invitationRoutes.js` -> `invitationController.js#createInvitation` | Bearer JWT | `users.invite` (`user_invitations`) | **BILLABLE** | Tenant invitation creation mutation. |
| `POST` | `/api/invitations/accept` | `invitationRoutes.js` -> `invitationController.js#acceptInvitation` | Public (`tenantDatabase`) | None | **EXCLUDED** *(Confirm)* | Public token-based user onboarding before login. |
| `DELETE` | `/api/invitations/:id` | `invitationRoutes.js` -> `invitationController.js#revokeInvitation` | Bearer JWT | `users.invite` (`user_invitations`) | **BILLABLE** | Tenant invitation revocation mutation. |
| `GET` | `/api/features` | `featureRoutes.js` -> `featureController.js#getFeatures` | Bearer JWT | `features.view` | **BILLABLE** | Tenant feature configuration read. |
| `PATCH` | `/api/features/:key` | `featureRoutes.js` -> `featureController.js#updateFeature` | Bearer JWT | `features.manage` | **BILLABLE** | Tenant feature configuration mutation. |

### Future Week 4 Endpoints (Planned — Not Yet Mounted)
- **Expected Billable Business APIs:** Future workspace business modules (e.g., `/api/projects/*`, `/api/settings/*`) placed behind `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission(...)`.
- **Expected Excluded Billing/Platform APIs:**
  - `POST /api/webhooks/stripe` — External Stripe signature-verified webhook; not a tenant-user request.
  - `GET /api/usage`, `GET /api/billing/*`, `POST /api/billing/checkout` — *(Recommended EXCLUDED so tenants viewing their own usage/invoices do not incur usage charges; confirm in Section 10.)*

---

## 4. Excluded Requests Matrix

The following request classes **must never increment `api_requests`**:

| Category | Mechanism / Reason for Exclusion |
|---|---|
| **Health checks (`GET /api/health`)** | Infrastructure readiness probe; carries no tenant identity. |
| **Tenant resolution (`GET /api/tenant/resolve`)** | Public pre-login host/branding discovery endpoint. |
| **`OPTIONS` preflight requests** | Handled and terminated in global `cors()` middleware before route middleware runs. |
| **Authentication failures (`401`, `429`, `403 TENANT_MISMATCH`)** | Rejected in `authMiddleware` / `rateLimiter` prior to RBAC and usage middleware; invalid tokens must not bill target tenants. |
| **Tenant resolution / status errors (`400`, `403 TENANT_INACTIVE`, `404 TENANT_NOT_FOUND`)** | Terminated in `tenantResolver` before usage middleware runs. |
| **Authorization & feature-flag failures (`403 FORBIDDEN`, `403 FEATURE_DISABLED`)** | Terminated inside `requirePermission` before usage middleware runs. |
| **Public onboarding / auth handshake (`POST /api/auth/login`, `POST /api/invitations/accept`)** | Unauthenticated pre-session workflows (pending final confirmation on `GET /api/auth/me`). |
| **Stripe webhooks (`POST /api/webhooks/stripe`, future)** | Provider-originated event callbacks authenticated by Stripe webhook secret, not tenant JWT. |
| **Internal cron / sync jobs & system-to-system calls** | Executed out-of-band on backend schedules (e.g., syncing `TenantUsage` to Stripe) without customer API requests. |
| **Unmatched API routes (`notFound.js` -> `404 ROUTE_NOT_FOUND`)** | Invalid URLs never reach route-level billable middleware. |

---

## 5. Counting Policy (`api_requests`)

Recommended status-based policy evaluated on `res.once("finish", ...)` after `requirePermission` passes:

| Outcome / Status Class | Recommended Policy | Status | Rationale |
|---|---|---|---|
| **Successful business responses (`200`, `201`, `204`, other `2xx`)** | **COUNT (`+1`)** | Recommended Baseline | Tenant request passed tenant validation, JWT auth, RBAC, and succeeded. |
| **Auth failures (`401`, `403 TENANT_MISMATCH`) & RBAC/Feature denials (`403`)** | **DO NOT COUNT** | Confirmed by Middleware Order | Blocked before tracking middleware; prevents unauthenticated request flooding from inflating tenant bills. |
| **Validation errors (`400 VALIDATION_ERROR`, `INVALID_PERMISSION`, `INVALID_*_REFERENCE`)** | **DO NOT COUNT** | **Requires Team Confirmation** | Client payload syntax/type rejection; no workspace mutation succeeded. *(Alternative option: count all authenticated post-RBAC calls excluding `5xx` to deter malformed bot traffic — decide before Phase 2.)* |
| **Resource-level `404` (`ROLE_NOT_FOUND`, `TARGET_USER_NOT_FOUND`, `INVITATION_NOT_FOUND`)** | **DO NOT COUNT** | **Requires Team Confirmation** | Target entity did not exist; aligns with "charge only completed `2xx` operations". |
| **Domain conflicts (`409 ROLE_ALREADY_EXISTS`, `LAST_ADMIN_PROTECTED`, `INVITATION_ALREADY_ACCEPTED`)** | **DO NOT COUNT** | **Requires Team Confirmation** | Rejected business precondition; no state change persisted. |
| **Server & DB failures (`500`, `502`, `503 TENANT_DATABASE_UNAVAILABLE`, `TENANT_DATABASE_TIMEOUT`)** | **DO NOT COUNT** | Recommended Baseline | Tenants must never be billed when the platform or MongoDB fails. |
| **Aborted / incomplete client disconnects (`req.aborted` / `!res.writableFinished`)** | **DO NOT COUNT** | Recommended Baseline | Count only completed responses where `res.statusCode` reflects a finished `2xx` response. |

---

## 6. Daily UTC Aggregation Contract

Aligned with Member 2's preliminary contract in [week-4-database-architecture.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-database-architecture.md):

1. **Metric Name:** `api_requests` (positive safe integer `quantity`).
2. **UTC Half-Open Window `[periodStart, periodEnd)`:**
   - Given UTC event timestamp `now = new Date()`:
     - `periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0))` *(inclusive)*
     - `periodEnd = new Date(periodStart.getTime() + 86_400_000)` *(exclusive — `00:00:00.000Z` of the next UTC day)*
   - Half-open `[periodStart, periodEnd)` eliminates double counting or missed milliseconds at `23:59:59.999Z` -> `00:00:00.000Z` day boundaries.
3. **Aggregation Strategy:**
   - **Pre-aggregated daily batches (`TenantUsage` in `tenantos_master`)** using atomic MongoDB `$inc: { quantity: 1 }` rather than storing 1 raw document per HTTP request.
   - **Batch Lifecycle Safety (Requires Joint Confirmation with Member 2 & Member 4):**
     - A `"processing"` or `"synced"` batch must remain immutable (`docs/week-4-database-architecture.md` §4.1).
     - Therefore, live traffic increments **only** an un-claimed open bucket (`syncStatus: "pending"`), OR if the current day's bucket has already been claimed/synced (e.g., an intra-day manual sync), either:
       - **(Option A — Recommended for MVP):** Only closed past UTC days (`periodEnd <= currentUtcDayStart`) are eligible for claim/sync, keeping the active UTC day bucket strictly `syncStatus: "pending"` throughout the day, OR
       - **(Option B):** Late/post-sync increments write to a distinct un-synced delta batch sequence so claimed/synced documents are never mutated.

---

## 7. Tenant Identification & Isolation Rules

1. **Single Authoritative Tenant Identifier:** Usage attribution must read **only** `req.tenant.tenantId`, which [tenantResolver.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantResolver.js) resolves from the validated hostname against `tenants` in `tenantos_master` and freezes with `Object.freeze(tenant)`.
2. **Forbidden Attribution Sources:** Usage tracking must **never** read or trust:
   - `req.body.tenantId` / `req.body.databaseName`
   - `req.query.tenantId` / `req.params.tenantId`
   - `req.get("X-Tenant-Id")` or any custom client tenant header
   - Unverified JWT `role` claims (though `authMiddleware` has already verified `req.user.tenantId === req.tenant.tenantId` and frozen `req.user`)
3. **Master Storage Boundary:** Usage and billing collections (`tenant_usage`, `tenant_billing`, `usage_sync_logs`) reside in `tenantos_master` (`mongoose.connection`), completely separate from tenant business DBs (`tenantos_acme`, `tenantos_globex`).
4. **No Cross-Tenant Leakage:** Usage queries and billing summaries returned to a tenant dashboard must always scope filters strictly to `{ tenantId: req.tenant.tenantId }`.

---

## 8. Member 2 Database Dependencies

From [week-4-database-architecture.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-database-architecture.md), Week 4 Phase 2 depends on Member 2 finalizing and exposing on `tenantos_master` (`mongoose.connection`):

1. **`TenantUsage` (`tenant_usage`):**
   - `tenantId` (String, required, registry-validated), `metric` (`"api_requests"`), `quantity` (positive safe integer), `periodStart` / `periodEnd` (Date, `periodStart < periodEnd`), `syncStatus` (`"pending" | "processing" | "synced" | "failed"`), `stripeEventId`, `syncedAt`, timestamps.
   - Compound index supporting `(tenantId, metric, periodStart, periodEnd)` and pending sync lookup `(syncStatus, periodStart)`.
   - Must confirm whether `(tenantId, metric, periodStart, periodEnd)` unique index permits delta batches on intra-day sync or enforces one closed daily batch synced after `periodEnd`.
2. **`TenantBilling` (`tenant_billing`):**
   - `tenantId` (unique String), `stripeCustomerId` (unique when set), `stripeSubscriptionId` (optional unique when set), `stripePriceId`, `planName`, `subscriptionStatus`, `billingPeriodStart`, `billingPeriodEnd`, timestamps.
   - Confirm Stripe Meter API / Subscription Item identifiers needed for usage reporting (Stripe test mode Billing Meter Event vs legacy Subscription Item UsageRecord).
3. **`UsageSyncLog` (`usage_sync_logs`):**
   - `tenantId`, `usageRecordId`, `metric`, `quantity`, `periodStart`, `periodEnd`, `status` (`"processing" | "success" | "failed"`), `attemptCount`, `stripeEventId`, `errorMessage` (sanitized), `attemptedAt`, `completedAt`, partial unique index preventing >1 `"success"` log per `usageRecordId`.

---

## 9. Member 4 Synchronization Dependencies

Coordination required with Member 4 before billing synchronization / Stripe submission is built:

1. **Atomic Batch Claim Contract:** Sync workers must claim eligible closed `TenantUsage` records atomically (`findOneAndUpdate` transitioning `pending` -> `processing` with a worker `claimToken` / lease expiry) and release/recover stale claims safely on crash.
2. **Stable Stripe Idempotency Key:** Derive deterministic idempotency keys from stable immutable batch identity (e.g., `usageRecord._id` + `periodStart.toISOString()` + `metric`) and preserve them across retries so Stripe deduplicates retried network calls.
3. **Closed-Day Eligibility vs Retry/Backoff Policy:** Confirm whether sync only claims `periodEnd <= now` (`00:00:00.000Z` UTC closed days), max retry attempts, backoff schedule, and whether failed-sync records still count toward customer owed billing totals (`docs/week-4-database-architecture.md` §6).
4. **Stripe Webhook & Raw Body Contract:** Coordinate raw body capture in `server.js` for future `POST /api/webhooks/stripe` signature verification and idempotent event handling.

---

## 10. Open Decisions Requiring Team Confirmation

| # | Decision Topic | Proposed Default (Member 1) | Decision Owners |
|---|---|---|---|
| **D1** | **Non-`2xx` Status Policy:** Should `400`/`404`/`409` on authenticated billable routes be excluded or counted? | Exclude all non-`2xx` (`4xx`/`5xx`); count **only** completed `2xx` responses. | Member 1, Member 2 |
| **D2** | **`GET /api/auth/me` Classification:** Exclude session hydration/refresh checks or bill them? | **Exclude** `GET /api/auth/me` (triggered automatically by React `AuthProvider` on page load & after mutations). | Member 1, Member 3, Member 4 |
| **D3** | **`GET /api/permissions` & `POST /api/auth/login` / `POST /api/invitations/accept`:** | Exclude `login` and `invitations/accept`; bill RBAC APIs (`/roles`, `/users`, `/invitations`, `/features`, `/permissions`). Confirm if `/permissions` should remain billable. | Member 1, Member 3 |
| **D4** | **Future Billing Self-Service Routes (`/api/usage`, `/api/billing/*`):** | Exclude billing/usage read endpoints from generating additional `api_requests` charges. | Member 1, Member 3 |
| **D5** | **Batch Closing Window (Closed UTC Day vs Intra-Day):** | Sync only closed UTC days (`periodEnd <= currentUtcDayStart`) so open `"pending"` daily buckets can safely `$inc` without mutating claimed/synced docs. | Member 1, Member 2, Member 4 |
| **D6** | **Stripe API Mode (Stripe Billing Meters vs Legacy Subscription Item Usage Records):** | Confirm exact Stripe test-mode API version (`stripe.billing.meterEvents.create` requires `event_name` + `stripeCustomerId` vs subscription item ID) so `TenantBilling` stores matching IDs. | Member 1, Member 2, Member 4 |
| **D7** | **Persistence Failure Handling on Tracking Write:** | Fail open with sanitized error logging (`redactSensitiveText`) so a transient master-DB metrics write failure never turns an already-succeeded `2xx` user mutation into a `500`, OR queue/retry in-memory briefly within bounds. | Member 1, Member 2 |
| **D8** | **Feature Flag Coupling (`usage_analytics` / `metered_billing`):** | Determine whether `api_requests` tracking runs continuously for all active tenants (for dashboard/audit) while Stripe checkout/billing APIs require `metered_billing`, and usage dashboard reads require `usage_analytics` / `billing.view`. | Member 1, Member 2, Member 3 |

---

## 11. Phase 2 Implementation Recommendations

When Phase 1 is approved, implement cleanly with minimal impact on Week 1–3 code:

1. **Create Usage Tracking Service (`server/src/services/usageTracking.service.js`):**
   - Expose pure UTC window calculation (`getUtcDayWindow(date = new Date())` returning `[periodStart, periodEnd)`) and tenant-validated atomic increment helper (`recordApiUsage({ tenantId, metric = "api_requests", quantity = 1, timestamp })`).
   - Validate `tenantId` from trusted server context; never instantiate global duplicate Mongoose connections (reuse `mongoose.connection` / Member 2's `TenantUsage` model on `tenantos_master`).
2. **Create Usage Tracking Middleware (`server/src/middleware/trackBillableUsage.js`):**
   - Verify `req.tenant?.tenantId` (active tenant), `req.user?.userId`, `req.user?.tenantId === req.tenant.tenantId`, and `req.authorization` (when attached on RBAC routes).
   - Guard against duplicate registration per request via a non-enumerable sentinel property (`req[USAGE_HOOK_ATTACHED] = true`).
   - Attach `res.once("finish", ...)` evaluating `res.writableFinished && res.statusCode >= 200 && res.statusCode < 300`, firing usage increment asynchronously with error redaction so response latency is unaffected and DB credentials/URIs never leak.
3. **Mount Explicitly on Allowlisted Routers Only:**
   - Place `trackBillableUsage` after `requirePermission(...)` on [roleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/roleRoutes.js), [userRoleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/userRoleRoutes.js), [invitationRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/invitationRoutes.js) (excluding `POST /accept`), [featureRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/featureRoutes.js), and [permissionRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/permissionRoutes.js) — **never** globally before `/api/health`, `/api/tenant/resolve`, or `cors()`.
4. **Preserve Unchanged Modules:** Do not alter [tenantConnectionManager.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/tenantConnectionManager.js) or [token.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/token.js).

---

## 12. Week 4 Testing Strategy & Matrix

Automated unit, Express HTTP integration, and failure-mode tests required alongside Phase 2 implementation:

| Test ID | Test Case | Expected Result |
|---|---|---|
| **USG-001** | **Acme vs Globex Usage Isolation** | Request on `acme.localhost` increments only `tenant_acme`; `globex.localhost` increments only `tenant_globex`; zero cross-tenant bleed even with spoofed body/query/header `tenantId` (`tenant_globex`). |
| **USG-002** | **Unauthenticated (`401`) & Tenant Mismatch (`403`) Exclusion** | Missing, invalid, expired, or cross-tenant JWT fails in `authMiddleware`; `0` usage records incremented. |
| **USG-003** | **RBAC & Feature-Disabled (`403`) Exclusion** | Authenticated Viewer calling `POST /api/roles` (`403 FORBIDDEN`) or Admin when `custom_roles` is disabled (`403 FEATURE_DISABLED`) triggers `0` usage increments. |
| **USG-004** | **`OPTIONS` Preflight Exclusion** | `OPTIONS` request to `/api/roles` returns CORS `204` without invoking `tenantResolver`, `tenantDatabase`, or usage tracking (`0` increments). |
| **USG-005** | **Health & Tenant Resolution Exclusion** | `GET /api/health` and `GET /api/tenant/resolve` (`200`) produce `0` usage increments. |
| **USG-006** | **Public Auth & Onboarding Exclusion** | `POST /api/auth/login`, `POST /api/invitations/accept`, and (if D2 confirmed) `GET /api/auth/me` produce `0` usage increments. |
| **USG-007** | **Duplicate Middleware Guard** | Attaching `trackBillableUsage` twice in a test route chain still records **exactly 1** usage increment per request. |
| **USG-008** | **UTC Day Boundary `[periodStart, periodEnd)`** | Timestamps at `2026-12-25T23:59:59.999Z` map to `[2026-12-25T00:00:00.000Z, 2026-12-26T00:00:00.000Z)`, while `2026-12-26T00:00:00.000Z` maps strictly to the next UTC day bucket with zero overlap. |
| **USG-009** | **Non-`2xx` Outcomes (`400`, `404`, `409`, `500`, `503`)** | Malformed payload (`400`), missing role (`404`), conflict (`409`), or DB failure (`503`) produces `0` increments under baseline D1 policy. |
| **USG-010** | **Tracking Persistence Failure Resilience** | Simulated `TenantUsage` write error logs sanitized output (`redactSensitiveText`, zero Mongo URIs/secrets) without crashing the process or corrupting the already-sent `200`/`201` client response. |

---

## 13. Summary of Inspected Backend Files

- **Entry & Config:** [server.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/server.js), [database.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/database.js), [tenantConnectionManager.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/config/tenantConnectionManager.js), [package.json](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/package.json)
- **Mounted Routes:** [index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js), [tenant.routes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/tenant.routes.js), [auth.routes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/auth.routes.js), [roleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/roleRoutes.js), [invitationRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/invitationRoutes.js), [userRoleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/userRoleRoutes.js), [featureRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/featureRoutes.js), [permissionRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/permissionRoutes.js)
- **Middleware & Security Utilities:** [tenantResolver.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantResolver.js), [tenantDatabase.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/tenantDatabase.js), [authMiddleware.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/authMiddleware.js), [requirePermission.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/requirePermission.js), [rateLimiter.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/rateLimiter.js), [notFound.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/notFound.js), [errorHandler.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/middleware/errorHandler.js), [tenantContext.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/tenantContext.js), [tenantModels.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/utils/tenantModels.js)
- **Models, Constants & Services:** [Tenant.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/models/Tenant.js), [tenant.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/tenant.service.js), [permission.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/permission.service.js), [permissions.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/permissions.js), [features.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/features.js), [featureFlags.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/featureFlags.js), [tenant.controller.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/tenant.controller.js)
- **Reference Docs:** [week-4-database-architecture.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/week-4-database-architecture.md), [Project_api&security.md](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/docs/Project_api&security.md)
