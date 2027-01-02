# Week 4 — Usage Synchronization Worker Report

Date: 30 December 2026

## 1. Implementation

- Implemented background usage synchronization worker.
- Integrated usage persistence helpers.
- Added atomic usage claim handling.
- Added stable idempotency identifier handling.
- Added Stripe meter-event submission integration.
- Added retryable, permanent and uncertain failure handling.
- Added expired claim recovery.
- Added worker overlap protection.
- Added graceful worker shutdown.
- Added environment-based worker enablement.
- Worker remains disabled by default.

## 2. Automated Verification

| Verification | Result |
|---|---:|
| Full backend test suite | 329/329 passed |
| Worker unit tests | 12/12 passed |
| Stripe service tests | 31/31 passed |
| Syntax checks | Passed |
| Git diff check | Passed |
| Default worker configuration | Passed |

## 3. Live MongoDB Persistence Verification

Live usage synchronization persistence lifecycle test
executed against tenantos_master.

All 13 lifecycle checks passed:

- Test fixture creation and cleanup
- Stable identifier validation
- Concurrent claim protection
- Attempt logging
- Claim ownership protection
- Retry scheduling
- Early retry rejection
- Stable retry payload
- Stale claim rejection
- Successful finalization
- Duplicate synchronization prevention
- Expired lease recovery
- Uncertain retry prevention

## 4. Live Worker Integration Verification

Executed isolated worker integration against real MongoDB
with Stripe submission mocked.

All 6 integration checks passed:

- Isolated billing and usage fixtures created.
- Worker claimed and processed the usage record.
- Correct Stripe meter payload was generated.
- MongoDB usage record finalized successfully.
- Successful synchronization log persisted.
- Second cycle did not submit a duplicate event.

Test fixtures were cleaned successfully.

Note: This verifies worker and MongoDB integration,
not a live worker-to-Stripe API execution.

## 5. Stripe Test-Mode Verification

- Configured a dedicated Stripe test customer.
- Configured API usage meter event name: api_requests.
- Direct Stripe service smoke test successfully submitted
  a test meter event with quantity 3.
- Verified the event in Stripe Dashboard test data.

Note: This was a direct Stripe service test,
separate from the mocked Stripe worker integration.

## 6. Runtime and Shutdown Verification

- Worker-disabled server startup verified successfully.
- Master MongoDB connection verified.
- HTTP server drained successfully during SIGINT shutdown.
- Tenant connections closed successfully.
- Master MongoDB disconnected successfully.
- Graceful shutdown completed successfully.
- Port 5002 confirmed free after shutdown.

## 7. Pending Verification

- Independent verification of uncertain outcomes remains an
  operator-evidence workflow: the installed Stripe Node SDK
  23.4.0 exposes meter-event creation and aggregate summaries,
  but no individual meter-event retrieval operation in its
  available SDK surface. Reconciliation therefore continues
  to require explicitly verified evidence; it must not infer
  acceptance or automatically retry uncertain submissions.

### 7.1 Pending Usage Record Investigation — 2 January 2027

A read-only inspection of two existing master-database usage
records was completed. Neither record was modified, claimed,
submitted to Stripe, or reconciled during this investigation.

**Record 1 — Checkout E2E**
- Usage record: `6b37abde3a3a2e44a8bf0382`
- Tenant: `tenant_checkout_e2e`
- Quantity: 1 `api_requests` unit
- Status: `pending`
- Attempts: 0
- Audit logs: none
- Stripe customer mapping exists.
- Subscription status: `none`.

The record does not meet the worker's billing claim
prerequisite because its subscription is neither active
nor trialing. No Stripe submission was attempted.

**Record 2 — Acme**
- Usage record: `6b37b76d3a3a2e44a8bf0497`
- Tenant: `tenant_acme`
- Quantity: 5 `api_requests` units
- Status: `pending`
- Stripe customer mapping exists.
- Subscription status: `active`.
- Audit logs: none.

The billing mapping satisfied the subscription-status
prerequisite. On 2 January 2027, this record was processed
using a targeted one-shot worker run against the real
central Stripe Test-mode service.

- Eligible: 1
- Claimed: 1
- Synced: 1
- Attempts: 1
- Stripe event/idempotency identifier:
  `usage_6b37b76d3a3a2e44a8bf0497_v1`
- Persisted status: `synced`
- Success audit logs: 1
- Uncertain, permanent and finalization failures: 0

The persisted MongoDB state confirms successful
finalization. No other usage record was selected.

**Disposition**

The Acme record is complete and synced. The Checkout E2E
record remains pending because its subscription status is
`none`, which does not satisfy the worker's active/trialing
billing prerequisite. No subscription was created and no
Stripe submission was attempted for that record.

## 8. Safety

- Worker is disabled by default.
- Existing usage records outside the isolated Stripe
  verification fixtures were not submitted or modified
  during the direct Stripe smoke test.
- Uncertain outcomes are not blindly resubmitted.
- Stripe credentials are stored in local environment
  configuration and are not included in this report.

## 9. Conclusion

Week 4 worker implementation, automated tests,
live MongoDB persistence lifecycle verification,
isolated worker integration and direct Stripe
Test-mode submission verification are complete.

Worker-enabled scheduler startup, graceful shutdown and
a successful recurring scheduled worker-to-Stripe Test-mode
submission have been verified in Section 10.17. Globex
subscription webhook-to-TenantBilling
synchronization was subsequently completed and is documented
in Section 10.14. Individual meter-event retrieval is not exposed
by the installed Stripe Node SDK 23.4.0 surface; uncertain
outcomes continue to use independently verified operator evidence.

## 10. Verification Addendum — 31 December 2026 to 1 January 2027

### 10.1 Automated Backend Verification

- Full backend test suite: 334/334 passed.
- Total test suites: 68.
- Failed, skipped and cancelled tests: 0.
- Dedicated sensitive-text redaction tests: 6/6 passed.
- Stripe webhook controller tests: 5/5 passed.
- Redaction utility syntax validation passed.
- `git diff --check` passed.
- Added explicit redaction for Stripe secret API keys,
  restricted API keys and webhook signing secrets.
- Existing MongoDB URI, Bearer token and generic
  sensitive assignment redaction remains covered.
- New redaction tests are registered in `npm test`.

### 10.2 Frontend Verification

- Frontend automated tests: 23/23 passed.
- Vite production build completed successfully.
- 2,304 modules transformed during the recorded build.

### 10.3 Stripe Webhook Test-Mode Verification

- Test checkout completed successfully.
- `checkout.session.completed` initially failed delivery,
  then succeeded on its second processing attempt.
- Stripe CLI received HTTP 200 for the successful retry.
- MongoDB webhook event record reached `success`.
- `customer.subscription.created` and `invoice.paid`
  events were also verified as successful.
- Webhook diagnostic logging was added for subscription
  retrieval and billing persistence failures.
- Diagnostic error messages pass through the sensitive-text
  redaction utility.

### 10.4 Manual Usage Synchronization

A one-time worker execution was explicitly run against
the Stripe test environment.

- Eligible usage records: 7.
- Claimed records: 5.
- Successfully synchronized records: 5.
- Total Acme usage submitted: 66 units.
- Successful synchronization logs: 5.
- Retry-scheduled, permanent-failure and uncertain outcomes: 0.
- Two eligible records were skipped because their tenant
  billing prerequisites were not satisfied.
- Future-period records were not submitted.

This verifies a manual worker execution with real
Stripe test-mode submission. It does not establish that
the recurring background scheduler is enabled.

### 10.5 Tenant Billing Readiness

- Acme had an active Stripe test subscription and a
  persisted customer mapping during usage synchronization.
- At the time of the earlier readiness check, Globex had a
  persisted customer mapping but no synchronized subscription mapping.
- The subscription mapping was subsequently synchronized through
  the real Stripe webhook flow, as documented in Section 10.14.
- On 1 January 2027, a one-shot worker execution submitted 6
  `api_requests` units to Stripe Test mode successfully.
- A subsequent read-only query against `tenantos_master` confirmed
  one Globex usage record in `synced` state, quantity 6, attempt count 1,
  with Stripe event ID and idempotency key persisted.
- Two other Globex usage records remain pending, with a combined
  quantity of 5. No failed Globex usage records were found.

### 10.6 Remaining Work

- Worker remains disabled by default.
- Worker-enabled recurring scheduler startup and graceful
  shutdown have now passed dedicated runtime verification.
- One automatic recurring scheduler tick has now been
  verified through the worker status `lastResult`.
- That tick processed one eligible candidate but claimed
  zero records and skipped one claim; no Stripe usage
  submission occurred during this scheduler verification.
- At the time of the 31 December verification, Globex's Stripe
  subscription had not yet been synchronized into TenantBilling.
  This historical blocker was resolved by the webhook verification
  documented in Section 10.14.
- A subsequent one-shot real Stripe Test-mode submission synchronized
  6 Globex `api_requests` units. At that 1 January snapshot,
  the remaining 5 units were pending. This is historical status;
  see Section 10.16 for the latest persisted database verification.
- The isolated MongoDB reconciliation test is recorded
  separately from the automated unit-test coverage.

### 10.7 Updated Conclusion

As of 1 January 2027, backend automated verification,
frontend tests and production build, Stripe webhook
test-mode processing, sensitive-text redaction tests,
and manual Acme usage synchronization have been
successfully verified.

Worker scheduler startup, graceful shutdown and one
automatic scheduled tick were verified in the earlier
runtime checks. The earlier tick did not submit usage to
Stripe; that gap was subsequently closed by the successful
recurring E2E in Section 10.17. Globex subscription webhook
synchronization was subsequently verified successfully, and
the TenantBilling record contains the active subscription mapping.
A separate one-shot worker execution successfully submitted
6 Globex usage units to Stripe Test mode. At the 1 January
snapshot, the remaining 5 units were pending. Section 10.16
supersedes that usage-state snapshot. The recurring
scheduled worker-to-Stripe submission was subsequently
verified in Section 10.17.


### 10.8 Worker Scheduler Runtime Verification — 31 December 2026

A dedicated worker-enabled server startup and graceful
shutdown smoke test was completed.

- Worker was enabled through temporary process-level
  environment variables; the `.env` file was not modified.
- Scheduler startup was confirmed in server logs.
- Configured interval: 60,000 ms.
- Configured batch size: 1.
- The server received SIGINT before the first scheduled
  worker tick.
- HTTP server drained successfully.
- Worker shutdown completed without a reported drain timeout.
- Tenant database connections closed successfully.
- Master database connection closed successfully.
- Graceful shutdown completed successfully.
- Port 5001 was confirmed free after shutdown.
- The persistent `.env` worker flag remained unset,
  preserving the default disabled state.

This verifies scheduler initialization and graceful
shutdown. It does not verify execution of a recurring
scheduled usage-sync cycle or any additional Stripe
meter submission.


### 10.9 Automatic Scheduled Tick Verification — 31 December 2026

A dedicated worker process was started with a 5-second
interval and batch size 1. After allowing scheduled ticks
to execute, the worker status was inspected.

- Worker enabled and started successfully.
- `lastResult` was populated by an automatic scheduled tick.
- Eligible candidates reported: 1.
- Claimed records: 0.
- Successfully synchronized records: 0.
- Claim skips: 1.
- Uncertain outcomes: 0.
- Finalization failures: 0.
- Worker stopped cleanly and MongoDB disconnected.

At the time of this scheduler verification, the Globex
subscription mapping had not yet been synchronized into
TenantBilling. The scheduler tick therefore did not result
in a Stripe meter submission. The mapping was subsequently
synchronized through the webhook flow documented in Section 10.14.
This verifies automatic scheduler execution, not a
successful recurring Stripe usage submission.


### 10.10 Globex Stripe Subscription Verification — 1 January 2027

A read-only verification of the Globex Stripe Test Mode subscription
was completed.

- The Globex Stripe customer mapping exists in the master
  TenantBilling collection.
- The Stripe subscription was successfully retrieved through
  the centralized Stripe service.
- Stripe reports the subscription status as `active`.
- Subscription customer matches the persisted Globex customer mapping.
- Subscription metadata identifies `tenant_globex` and subdomain `globex`.
- The subscription billing period and price were successfully retrieved.
- However, the TenantOS TenantBilling record still reports
  `stripeSubscriptionId: null` and `subscriptionStatus: none`.

Webhook event history contained three successful events and two
failed events with `MAPPING_CONFLICT`. The stored event records do
not include customer or tenant identifiers, so those outcomes
cannot independently be attributed to Globex.

At the time of this read-only verification, the Globex subscription
webhook-to-TenantBilling synchronization remained pending. It was
subsequently completed through the event resend documented in
Section 10.14. No manual database mutation or usage submission was
performed during this earlier verification.

The Stripe CLI listener was started locally, but a new signing
secret was exposed during troubleshooting. The exposed secret was subsequently rotated and the replacement
signing secret was configured locally. Post-rotation validation was
subsequently verified: the replacement secret matched the local
configuration, and a signed webhook request was claimed and persisted
after signature verification. Its synthetic Stripe CLI customer had
no TenantBilling mapping, so processing correctly stopped with
MAPPING_CONFLICT. This confirms signature acceptance, not successful
business processing for that synthetic customer.

The separate one-shot Globex usage meter submission is verified in
Section 10.15. Successful recurring scheduled Stripe usage submission
remains pending.


### 10.11 Uncertain Outcome Reconciliation Safety Verification — 1 January 2027

The worker reconciliation unit tests and isolated live MongoDB
reconciliation test were executed.

- Usage sync worker unit tests: 6/6 passed.
- Live MongoDB reconciliation test: 1/1 passed.
- Reconciliation requires explicitly verified acceptance evidence.
- Evidence matching checks the frozen customer ID, meter event
  name, quantity, timestamp and identifier.
- Concurrent reconciliation attempts resulted in exactly one
  successful reconciliation record.
- The original uncertain failure history was preserved.
- The live database test used simulated verification evidence;
  it did not retrieve or verify an event through the Stripe API.

Automated individual meter-event retrieval is not available
through the installed Stripe Node SDK 23.4.0 surface audited
for this implementation. Its meterEvents resource exposes
creation, while meter-event summaries are aggregate data rather
than individual event records. The current safe reconciliation
path therefore requires operator-supplied, independently
verified acceptance evidence matching all five frozen fields.
It does not automatically infer acceptance or retry uncertain
submissions. Any future retrieval implementation requires a
supported individual-event lookup capability or another
independently verifiable Stripe evidence source.


#### Operator Runbook — Uncertain Usage Acceptance Evidence

Before attempting reconciliation of an uncertain usage record:

1. Identify the exact `TenantUsage` record in the master database.
   Record its `_id`, tenant, metric, sync status and original failure
   history. Do not edit the record or reset its status.
2. Read the frozen submission fields from that record:
   `idempotencyKey`, `syncCustomerId`, `syncMeterEventName`,
   `quantity` and `syncTimestamp`.
3. Establish whether Stripe accepted that exact individual event
   using an independent, event-level evidence source. Record the
   Stripe account/mode and the evidence source used. An aggregate
   meter summary, a matching total, a successful unrelated event,
   or an assumption based on a timeout is not sufficient.
4. Compare the independently verified event against all five frozen
   fields. The identifier, customer, meter name and quantity must
   match exactly; compare the timestamp at Unix-second precision.
5. If any field is missing, ambiguous or mismatched, stop. Leave the
   record uncertain and preserve its failure history. Do not retry or
   reconstruct the submission payload to resolve uncertainty.
6. Only after independent acceptance is established and all five
   fields match may the reconciliation helper be called with
   `verifiedWithStripe: true` and the exact evidence values.
   This flag represents an evidence-backed assertion; setting it
   does not itself verify Stripe acceptance.
7. Confirm the reconciliation result and persisted state. A successful
   reconciliation must mark the existing record synced and preserve
   the original uncertain failure history. A not-found result or
   validation error must not be treated as successful reconciliation.

**Current limitation:** the audited Stripe Node SDK 23.4.0 surface
does not provide individual meter-event retrieval. If no other
independently verifiable event-level evidence source is available,
the operator must stop and leave the record uncertain. Do not use
aggregate summaries as a substitute or perform a blind resubmission.


### 10.12 Consolidated Verification — 1 January 2027

The final consolidated verification command completed successfully.

- Backend automated test suite in the earlier run: 334/334 passed across 68 suites.
- Live billing and database test selection: 55/55 passed.
- Frontend automated test suite: 23/23 passed.
- Frontend ESLint check: passed with no reported errors.
- Vite production build: passed; 2,304 modules transformed.
- Git whitespace validation (`git diff --check`): passed.

The live MongoDB worker integration test used mocked Stripe
submission. The reconciliation test used simulated verified
acceptance evidence. These tests establish database lifecycle,
claim protection, finalization and reconciliation safety; they
do not independently establish a real scheduled worker-to-Stripe
submission. That external verification was subsequently completed
and is documented in Section 10.17.

The separate one-shot Globex usage submission is verified
in Section 10.15.

### 10.13 Consolidated Verification Results — 1 January 2027

The earlier consolidated verification run completed successfully
with 412/412 tests. A subsequent consolidated run passed 413/413
tests across the backend, live billing/database and frontend suites.

| Verification | Latest verified result |
|---|---:|
| Backend automated test suite | 335/335 across 69 suites |
| Live billing and database tests | 55/55 |
| Frontend automated test suite | 23/23 |
| **Total automated tests** | **413/413** |
| Frontend ESLint | Passed |
| Vite production build | Passed |
| Git diff whitespace/error check | Passed |

The live billing/database run covered MongoDB-backed persistence,
usage synchronization lifecycle, reconciliation using simulated
verified evidence, webhook persistence and worker integration
with mocked Stripe submission. It did not establish a successful
scheduled worker-to-real-Stripe submission. Globex webhook
synchronization was subsequently verified successfully in Section 10.14.

All test suites reported zero failures. These results verify the
automated test and build state at the time of this run; they do
not replace the outstanding Stripe end-to-end checks.

## 10.14 — Globex Subscription Webhook E2E Verification (1 Jan 2027)

Status: PASS

An existing Stripe Test-mode `customer.subscription.created` event was
resent through the Stripe CLI:

- Event ID: `evt_1Uslz1CT1j1wiYN3rey7sc9a`
- Event type: `customer.subscription.created`
- Stripe customer: `cus_Vub9TMewYw6PN7`
- Stripe subscription: `sub_1UslyzCT1j1wiYN3Cr80yorE`
- Tenant metadata: `tenant_globex`
- Stripe subscription status: `active`

A subsequent read-only query against the `tenantos_master` database
confirmed that the Globex TenantBilling record was populated successfully:

- `tenantId`: `tenant_globex`
- `stripeCustomerId`: `cus_Vub9TMewYw6PN7`
- `stripeSubscriptionId`: `sub_1UslyzCT1j1wiYN3Cr80yorE`
- `stripePriceId`: `price_1UseFXCT1j1wiYN3QpP9qzKF`
- `planName`: `Pro`
- `subscriptionStatus`: `active`
- `billingPeriodStart`: `2026-12-31T16:13:40.000Z`
- `billingPeriodEnd`: `2027-01-31T16:13:40.000Z`

This verifies the real Stripe event resend and successful persistence of
the subscription mapping and billing-period fields in the master database.
No manual database mutation was performed.

The earlier pending Globex subscription webhook synchronization item is
now complete.

The separate one-shot Globex usage submission is documented
in Section 10.15. The successful recurring scheduled
worker-to-Stripe E2E is documented in Section 10.17.

Consolidated automated test result remains 413/413:
- Backend: 335/335
- Live billing/database: 55/55
- Frontend: 23/23

## 10.15 — Globex One-Shot Usage Meter Submission Verification (1 Jan 2027)

Status: PASS

A one-shot worker execution previously submitted Globex usage to Stripe
Test mode. The Stripe Test-mode meter verification showed 6
`api_requests` units.

A subsequent read-only query against `tenantos_master` independently
confirmed the persisted application state:

- Tenant: `tenant_globex`
- Metric: `api_requests`
- Successfully synchronized records: 1
- Successfully synchronized quantity: 6
- Attempt count: 1
- Sync status: `synced`
- Stripe event ID: present
- Idempotency key: present
- `syncedAt`: `2027-01-01T09:58:07.855Z`
- Successful UsageSyncLog record: present
- TenantBilling subscription status: `active`
- Stripe customer and subscription mappings: present

At the time of this 1 January read-only snapshot, three Globex
usage records contained 11 units: 6 synchronized, 5 pending across
two records, and zero failed records. This historical snapshot is
superseded by the 2 January verification in Section 10.16.

This verifies a successful one-shot real Stripe Test-mode usage
submission and its persisted synchronization record. The recurring
scheduled worker-to-Stripe execution was verified subsequently
and is documented in Section 10.17.

## 10.16 — Globex Latest Usage State Verification (2 January 2027)

Status: PASS

A read-only query against `tenantos_master` on 2 January 2027
verified the latest persisted Globex usage state.

- Tenant: `tenant_globex`
- Metric: `api_requests`
- Total usage records: 3
- Total quantity: 11 units
- Successfully synchronized records: 3
- Successfully synchronized quantity: 11 units
- Pending records: 0
- Pending quantity: 0
- Failed records: 0

All three records had `syncStatus: synced`, `attemptCount: 1`,
and matching persisted Stripe event IDs and idempotency keys.
Their leases were cleared (`leaseExpiresAt: null`).

The active Globex TenantBilling mapping was also confirmed
through a separate read-only query.

This latest database snapshot supersedes the earlier 1 January
snapshot in Section 10.15, which showed 6 synchronized units
and 5 pending units. The two additional records were subsequently
found synchronized.

This verification confirms the persisted usage state. It does
not independently establish whether the additional records were
submitted by a recurring scheduler or a one-shot worker.

Recurring scheduled worker-to-real-Stripe submission is
subsequently verified in Section 10.17.


## 10.17 — Recurring Scheduler to Real Stripe Test-mode E2E (2 January 2027)

Status: PASS

A controlled recurring scheduler E2E was executed against the
master MongoDB database using the real centralized Stripe service
and the configured Stripe Test-mode credentials.

The test used an isolated usage-store wrapper so that the worker
could only select and recover the designated fixture. Existing
usage records and other pending queue entries were not selected.

Fixture:
- Tenant: `tenant_globex`
- Metric: `api_requests`
- Quantity: 1 unit
- Usage window: `2027-01-01T00:00:00.000Z` to
  `2027-01-02T00:00:00.000Z`
- Usage record: `6b3909929f61af5c15c76636`
- Worker interval: 5,000 ms
- Stripe meter event name: `api_requests`

The worker was started with `worker.start()`. The successful
cycle was observed through the worker's scheduled-cycle
`lastResult`; the test did not invoke `runNow()`.

Scheduled-cycle result:
- Eligible records: 1
- Claimed records: 1
- Successfully synchronized: 1
- Uncertain outcomes: 0
- Finalization failures: 0
- Stopped early: false

MongoDB persisted the usage record with:
- `syncStatus: synced`
- `attemptCount: 1`
- Idempotency key: `usage_6b3909929f61af5c15c76636_v1`
- Persisted Stripe event ID matching the idempotency key
- `syncedAt: 2027-01-02T14:29:41.875Z`

One successful audit log was persisted for the usage record,
with quantity 1 and the matching idempotency key.

This verifies a recurring timer-triggered worker cycle,
real Stripe Test-mode meter submission, and successful
MongoDB finalization. The worker was explicitly enabled
for this isolated test; the application's default
worker-disabled configuration was not changed.


## 10.18 — Targeted Acme Pending Usage Completion (2 January 2027)

**Status: PASS — real Stripe Test Mode**

The previously pending Acme usage record
`6b37b76d3a3a2e44a8bf0497` was processed using
`worker.runNow({ usageRecordId })`. The worker's targeted
filter restricted eligibility and expired-claim recovery
to this exact record. Webhook recovery was disabled for
the targeted run.

Preflight confirmed:
- Master database: `tenantos_master`, connected.
- Tenant: `tenant_acme`.
- Quantity: 5 `api_requests` units.
- Billing customer mapping exists.
- Subscription status: `active`.
- Stripe secret key was in Test Mode.
- Meter event name was configured.

Worker result:
- Eligible: 1
- Claimed: 1
- Synced: 1
- Attempts: 1
- Retried: 0
- Permanent failures: 0
- Uncertain outcomes: 0
- Finalization failures: 0

Persisted result:
- `syncStatus`: `synced`
- `stripeEventId`: `usage_6b37b76d3a3a2e44a8bf0497_v1`
- `syncedAt`: `2027-01-02T14:49:05.877Z`
- Success audit logs: 1

The targeted run completed successfully. No other pending
usage record was selected or submitted during this run.
At the time of this verification, the Checkout E2E record
was still pending. Its subsequent subscription activation
and usage synchronization are documented in Sections 10.19
and 10.20.


## 10.19 — Checkout E2E Pro Subscription and Webhook Verification (2 January 2027)

**Status: PASS — Stripe Test Mode**

The Checkout E2E tenant completed the normal application
Pro subscription Checkout flow using Stripe Test Mode.

Stripe Checkout evidence:
- Tenant: `tenant_checkout_e2e`
- Customer: `cus_VuvtxG6cm6CScG`
- Checkout session: `cs_test_a0CZ6elHaoJdhOJqEpBWj8XAF0yaN5MICxiZeYN0LXxWh2W3ug4AsJlDnd`
- Checkout event: `evt_1UtUfeCT1j1wiYN35bxEHWB0`
- Subscription: `sub_1UtUfcCT1j1wiYN3k2qoMzZV`
- Stripe event mode: Test Mode (`livemode: false`)

The `checkout.session.completed` event was resent to the
local Stripe webhook endpoint through Stripe CLI. The
forwarded webhook returned HTTP 200.

MongoDB persisted the authoritative subscription mapping:
- `stripeCustomerId`: `cus_VuvtxG6cm6CScG`
- `stripeSubscriptionId`: `sub_1UtUfcCT1j1wiYN3k2qoMzZV`
- `subscriptionStatus`: `active`
- `stripePriceId`: `price_1UseFXCT1j1wiYN3QpP9qzKF`

The TenantOS billing page subsequently displayed the Pro
plan as active.

## 10.20 — Checkout E2E Pending Usage Completion (2 January 2027)

**Status: PASS — real Stripe Test Mode**

After confirming the Checkout E2E subscription was active,
the previously pending usage record was processed with a
targeted one-shot worker invocation.

Fixture:
- Tenant: `tenant_checkout_e2e`
- Metric: `api_requests`
- Quantity: 1 unit
- Usage window: `2027-01-01T00:00:00.000Z` to
  `2027-01-02T00:00:00.000Z`
- Usage record: `6b37abde3a3a2e44a8bf0382`

Worker invocation:
`worker.runNow({ usageRecordId: "6b37abde3a3a2e44a8bf0382" })`

Worker result:
- Eligible records: 1
- Claimed records: 1
- Successfully synchronized: 1
- Uncertain outcomes: 0
- Finalization failures: 0
- Stopped early: false

MongoDB persisted:
- `syncStatus`: `synced`
- `attemptCount`: 1
- `stripeEventId`: `usage_6b37abde3a3a2e44a8bf0382_v1`
- `syncedAt`: `2027-01-02T16:45:08.273Z`
- `finalizedAt`: `2027-01-02T16:45:07.139Z`

One successful audit log was persisted for this usage
record. No other pending usage record was selected by
this targeted run.
