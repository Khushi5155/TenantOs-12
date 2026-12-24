# TenantOS — Week 4 Database Architecture

| Item | Details |
|---|---|
| Developer | Shyam Jadav |
| Responsibility | Member 2 — Database Developer |
| Organization | Infotact Solutions |
| Assignment period | 26 December 2026 – 1 January 2027 |
| Initial review | 24 December 2026 |
| Reviewed repository revision | `5121b58` |
| Status | Initial design proposal — team contract confirmation pending |

## 1. Objective

Establish the database foundation for metered API billing, usage aggregation, Stripe account mappings and reliable usage synchronization while preserving the existing database-per-tenant architecture.

## 2. Existing architecture review

- `server/src/config/database.js` exports `connectMasterDatabase`, which uses `MASTER_DATABASE_URI`, explicitly selects `tenantos_master`, and returns `mongoose.connection`. Connection and server-selection timeouts are both 10,000 ms.
- `server/src/models/Tenant.js` registers the `Tenant` model in the `tenants` collection. The registry has a required unique String `tenantId`, unique subdomain and databaseName, active/inactive status, branding and timestamps.
- Existing RBAC models are `Role.js`, `Invitation.js`, `FeatureFlag.js`, `AuditLog.js` and `User.js`. Existing tenant model registration utilities remain in place.
- The reviewed model and service directory listings do not contain dedicated billing or usage models/services. No live collection inventory has been performed as part of this initial review.
- The feature branch was fast-forwarded to the reviewed main revision and pushed successfully. No existing schema or database configuration was modified during this review.

## 3. Proposed architecture

```text
TenantOS backend
  |-- tenantos_master
  |     |-- tenants (existing registry)
  |     |-- tenant_usage (proposed)
  |     |-- tenant_billing (proposed)
  |     `-- usage_sync_logs (proposed)
  |-- tenantos_acme   (existing tenant business/RBAC data)
  `-- tenantos_globex (existing tenant business/RBAC data)
```

Centralized platform billing enables cross-tenant scheduled synchronization without opening every tenant database. Business and RBAC data remain isolated in their existing tenant databases. All new billing models must be registered on the verified existing master connection, not a tenant connection. The proposed tenant reference is the registry's unique String `tenantId`, rather than an ObjectId reference to `Tenant._id`. Service-level registry checks must reject unknown tenants. Tenant-facing queries must use an authenticated, trusted tenant identifier, never an arbitrary client-supplied tenant ID.

## 4. Proposed collections

The following fields are initial proposals from the assignment; exact contracts require team agreement before implementation.

### 4.1 TenantUsage — `tenant_usage`

| Field | Proposed type / constraint |
|---|---|
| tenantId | Required String; verified against tenant registry |
| metric | Required String; proposed `api_requests` |
| quantity | Positive safe integer |
| periodStart, periodEnd | Required Date; start strictly before end |
| syncStatus | Enum: pending, processing, synced, failed |
| stripeEventId | Optional String; unique where applicable |
| syncedAt | Date only following successful synchronization |
| createdAt, updatedAt | Mongoose timestamps |

Prefer aggregated batches, subject to agreement on the batch interval and closing policy. Use UTC half-open intervals `[start, end)` to avoid double counting adjacent periods. Do not modify a claimed or synced batch's quantity; define a separate late-arrival policy before implementation. A stable batch identity must remain unchanged across retries.

### 4.2 TenantBilling — `tenant_billing`

| Field | Proposed type / constraint |
|---|---|
| tenantId | Required unique String |
| stripeCustomerId | Unique String; requiredness to be agreed for provisioning |
| stripeSubscriptionId | Optional unique String |
| stripePriceId | String |
| planName | String |
| subscriptionStatus | Approved Stripe status enum, to be confirmed |
| billingPeriodStart, billingPeriodEnd | Date pair with valid ordering when populated |
| createdAt, updatedAt | Mongoose timestamps |

One mapping per tenant for the initial architecture. Do not store card details, CVCs or credentials. Confirm meter references and provisioning lifecycle with Member 1.

### 4.3 UsageSyncLog — `usage_sync_logs`

| Field | Proposed type / constraint |
|---|---|
| tenantId | Required String |
| usageRecordId | Required ObjectId referencing a master usage record |
| metric, quantity | Snapshot of submitted usage |
| periodStart, periodEnd | Snapshot of usage interval |
| status | processing, success, failed |
| attemptCount | Positive integer |
| stripeEventId | Optional String |
| errorMessage | Sanitized error summary |
| attemptedAt, completedAt | Attempt and completion timestamps |

Verify that the referenced usage record belongs to the same tenant. Preserve attempt history without storing sensitive provider payloads. Prevent more than one successful log for a batch.

## 5. Proposed indexes

| Collection | Index | Purpose |
|---|---|---|
| tenant_usage | tenantId, metric, periodStart descending | Tenant history |
| tenant_usage | syncStatus, periodStart ascending | Pending work selection |
| tenant_usage | tenantId, periodStart, periodEnd | Period queries |
| tenant_usage | tenantId, metric, periodStart, periodEnd (unique, conditional on batch contract) | Duplicate batch prevention |
| tenant_billing | tenantId (unique) | Single mapping per tenant |
| tenant_billing | stripeCustomerId (unique for populated values) | Prevent shared customer mappings |
| tenant_billing | stripeSubscriptionId (unique for populated values) | Prevent shared subscription mappings |
| usage_sync_logs | tenantId, attemptedAt descending | Tenant attempt history |
| usage_sync_logs | usageRecordId, attemptedAt descending | Batch attempt history |
| usage_sync_logs | usageRecordId (unique partial index for success status) | Duplicate success prevention |

Index declarations are proposals, not deployed indexes. Inspect existing data before creating unique indexes. Validate optional Stripe IDs as nonempty strings; use partial unique indexes to exclude absent values. Do not drop indexes or delete records without review.

## 6. Usage aggregation and synchronization plan

- Match the trusted tenantId, approved metric and agreed period boundaries, then sum valid quantities. Return zero for empty results. Confirm the treatment of synchronization failures separately from invalid usage: the assignment requests exclusion of failed records, but valid usage with a failed Stripe submission may still be owed. Resolve this distinction with Member 1 before implementation.
- Daily usage history will group by UTC day if the approved batch granularity supports accurate daily totals. Do not infer daily totals from monthly aggregates.
- Claim eligible closed batches atomically using a conditional status update. Define a claim token/lease, stale-claim recovery and retry policy with Member 4; completion must verify claim ownership.
- Reuse a stable provider idempotency identity for retries. Local unique indexes alone cannot guarantee exactly-once external submission. Confirm provider deduplication and reconciliation behavior with Member 1 and Member 4.
- Mark synced only after confirmed provider acceptance; coordinate atomic local status/log updates and reconciliation when provider acceptance is ambiguous.

## 7. Team decisions required before implementation

| Owner | Decision |
|---|---|
| Member 1 | Billable endpoints, successful/failed request policy, metric name, event versus batch storage, UTC aggregation interval and billing period |
| Member 1 | Stripe customer/subscription/price/meter fields, subscription statuses, provisioning lifecycle, late-arrival and failed-sync aggregation policy |
| Member 4 | Claim ownership, lease duration, retry limits/backoff, stable idempotency identity, status transition ownership and attempt-log contract |
| Member 3 | Usage-history and billing-summary response requirements |

## 8. Planned validation

Test invalid quantities and dates, unknown tenants, duplicate batches and Stripe mappings, independent Acme/Globex reads, billing-period totals, daily history, empty results, concurrent claims, failed retry and successful completion. Use isolated test fixtures and targeted cleanup. Record actual outcomes and distinguish mocked provider acceptance from live Stripe verification.

## 9. Initial contribution status

- Reviewed master connection, tenant registry, existing model/service inventory and relevant Week 4 assignment requirements.
- Prepared preliminary centralized billing architecture and proposed schema/index contracts.
- Pending: team contract confirmation, implementation, index deployment, aggregation, synchronization operations and dedicated Week 4 testing.
- No new models, collections, indexes or data mutations have been performed by this design contribution.
