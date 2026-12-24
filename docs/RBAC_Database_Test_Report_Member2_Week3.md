# TenantOS — Week 3 RBAC Database Test Report

**Developer:** Shyam Jadav  
**Role:** Member 2 — Database Developer  
**Assignment:** 19–25 December 2026  
**Test date:** 23 December 2026  
**Branch:** `feature/database-setup`  
**Backend baseline:** `fef542a`  
**Additional test commits:** `92a2558`, `8cc6ec8`  
**Environment:** Node.js 24.12.0, Mongoose, MongoDB Atlas development databases (`tenantos_acme`, `tenantos_globex`), master registry `tenantos_master`.

## 1. Executive summary

The RBAC database layer has been implemented and migrated for both development tenants. The latest recorded execution comprises 224 checks across eight suites: 223 passed and one failed (99.55%). All 130 dedicated schema and live database checks passed. The single failure is a pre-existing production-domain configuration regression. This report distinguishes actual MongoDB execution from schema-only and mocked backend tests; it does not certify untested application paths or production readiness.

| Suite | Scope | Passed | Failed | Total |
|---|---|---:|---:|---:|
| `npm test` | Backend automated regression, including mocked DB integration | 93 | 1 | 94 |
| `schemaValidation.test.js` | Schema/unit | 25 | 0 | 25 |
| `roleSeed.test.js` | Live development DB | 14 | 0 | 14 |
| `invitationConstraints.test.js` | Live development DB | 17 | 0 | 17 |
| `roleReferenceIntegrity.test.js` | Live development DB | 21 | 0 | 21 |
| `featureAuditIsolation.test.js` | Live development DB | 26 | 0 | 26 |
| `npm run test:lifecycle` | Live connection manager checks | 13 | 0 | 13 |
| `npm run test:database-isolation` | Live generic isolation checks | 14 | 0 | 14 |
| **Total** | | **223** | **1** | **224** |

Counts represent recorded checks, not distinct requirements; some suites exercise overlapping behavior. Earlier baseline and migration test counts are not added again.

## 2. Test commands and evidence

Execute from `server/` against the agreed development environment only, with authorized database access. Live tests create narrowly scoped temporary fixtures and clean them up. Do not run against production.

```powershell
npm test
node --test src/tests/rbac/database/schemaValidation.test.js
node --test src/tests/rbac/database/roleSeed.test.js
node --test src/tests/rbac/database/invitationConstraints.test.js
node --test src/tests/rbac/database/roleReferenceIntegrity.test.js
node --test src/tests/rbac/database/featureAuditIsolation.test.js
npm run test:lifecycle
npm run test:database-isolation
node src/scripts/inspectRBACState.js
node src/scripts/inspectInvitationIndexes.js
```

Evidence reviewed: `Backend-Regression.txt`, `Role-Reference-Tests.txt`, and terminal captures of schema, seed, invitation, feature/audit, lifecycle, isolation and inspection runs on 23 December. The source logs were supplied for review and are not assumed to be committed to the repository. Representative actual results are transcribed below without credentials or personal information.

## 3. Schema validation — 25/25 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Catalogue uniqueness | 20 distinct keys | 20 distinct keys | PASS |
| Default role counts | 20 / 6 / 3 | Exact mapping counts | PASS |
| Default permissions | All approved | All approved | PASS |
| Valid custom role | Accepted | Validated | PASS |
| Empty role name | Rejected | Rejected | PASS |
| Invalid role slug | Rejected | Rejected | PASS |
| Unknown permission | Rejected | Rejected | PASS |
| Colon-notation permission | Rejected | Rejected | PASS |
| Duplicate permission | Rejected | Rejected | PASS |
| Non-array permissions | Rejected | Rejected | PASS |
| Legacy User compatibility | Valid without roleId | Validated | PASS |
| Valid User roleId | ObjectId accepted | Validated | PASS |
| Malformed User roleId | Rejected | Rejected | PASS |
| Invitation email | Lowercase normalized | Normalized | PASS |
| Malformed token hash | Rejected | Rejected | PASS |
| Invalid invitation status | Rejected | Rejected | PASS |
| Missing invitation roleId | Rejected | Rejected | PASS |
| Invitation token hash projection | Excluded by default | Excluded | PASS |
| Approved feature | Accepted | Validated | PASS |
| Unknown feature key | Rejected | Rejected | PASS |
| Non-Boolean feature | Rejected | Rejected | PASS |
| Valid audit record | Accepted | Validated | PASS |
| Unknown audit action | Rejected | Rejected | PASS |
| Missing audit actor | Rejected | Rejected | PASS |
| Arbitrary secret fields in details | Rejected | Rejected | PASS |

## 4. Live role seeding — 14/14 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Role model binding | Correct database names | Acme and Globex bound correctly | PASS |
| Separate model instances | Distinct | Distinct | PASS |
| Global registration | No global Role | Absent | PASS |
| Acme: default roles | Three roles | Three found | PASS |
| Acme: permission mappings | Exact approved arrays | Matched | PASS |
| Acme: repeated seed | Preserve records | Preserved | PASS |
| Acme: custom role | Survives reseed | Preserved | PASS |
| Globex: default roles | Three roles | Three found | PASS |
| Globex: permission mappings | Exact approved arrays | Matched | PASS |
| Globex: repeated seed | Preserve records | Preserved | PASS |
| Globex: custom role | Survives reseed | Preserved | PASS |
| Default role IDs | Independent | Different IDs | PASS |
| Acme reads Globex role ID | No record | Null | PASS |
| Globex reads Acme role ID | No record | Null | PASS |

## 5. Live invitation constraints — 17/17 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Invitation model scope | Tenant-specific | Verified | PASS |
| Acme: partial unique index | Exists | Verified | PASS |
| Acme: valid pending invitation | Created | Created | PASS |
| Acme: duplicate pending email | Rejected | Rejected | PASS |
| Acme: duplicate token hash | Rejected | Rejected | PASS |
| Acme: tokenHash protection | Excluded from default reads and serialization | Protected | PASS |
| Acme: revoked invitation and reinvitation | New pending allowed; history retained | Passed | PASS |
| Globex: partial unique index | Exists | Verified | PASS |
| Globex: valid pending invitation | Created | Created | PASS |
| Globex: duplicate pending email | Rejected | Rejected | PASS |
| Globex: duplicate token hash | Rejected | Rejected | PASS |
| Globex: tokenHash protection | Excluded from default reads and serialization | Protected | PASS |
| Globex: revoked invitation and reinvitation | New pending allowed; history retained | Passed | PASS |
| Identical email across tenants | Allowed | Allowed | PASS |
| Acme reads Globex invitation | No record | Null | PASS |
| Globex reads Acme invitation | No record | Null | PASS |
| Test invitations in master | Zero | Zero | PASS |

Cleanup: both tenants reported successful temporary invitation cleanup. Final inspection showed zero invitations and zero duplicate pending-email groups.

## 6. Live role reference integrity — 21/21 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Tenant-specific Role models | Separate instances and database names | Verified | PASS |
| Acme: valid active role | Accepted | Accepted | PASS |
| Acme: foreign role ID | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Acme: nonexistent role | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Acme: malformed ID | 400 INVALID_ROLE_REFERENCE | Rejected as expected | PASS |
| Acme: inactive role | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Acme: system-role deletion | 403 SYSTEM_ROLE_PROTECTED; role retained | Blocked; record preserved | PASS |
| Acme: system-role modification | 403 SYSTEM_ROLE_PROTECTED; unchanged | Blocked; record preserved | PASS |
| Acme: repeated connection | Same instance | Reused | PASS |
| Globex: valid active role | Accepted | Accepted | PASS |
| Globex: foreign role ID | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Globex: nonexistent role | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Globex: malformed ID | 400 INVALID_ROLE_REFERENCE | Rejected as expected | PASS |
| Globex: inactive role | 404 ROLE_NOT_FOUND | Rejected as expected | PASS |
| Globex: system-role deletion | 403 SYSTEM_ROLE_PROTECTED; role retained | Blocked; record preserved | PASS |
| Globex: system-role modification | 403 SYSTEM_ROLE_PROTECTED; unchanged | Blocked; record preserved | PASS |
| Globex: repeated connection | Same instance | Reused | PASS |
| Missing tenant context | 400 TENANT_CONTEXT_MISSING | Rejected as expected | PASS |
| Master database access | 403 TENANT_DATABASE_MISMATCH | Rejected as expected | PASS |
| Mismatched tenant connection | 403 TENANT_DATABASE_MISMATCH | Rejected as expected | PASS |
| Cross-tenant authenticated identity | 403 TENANT_MISMATCH | Rejected as expected | PASS |

Evidence: `Role-Reference-Tests.txt` reports 21 passed, zero failed, zero skipped, and successful cleanup of both temporary roles.

## 7. Live feature flags and audit isolation — 26/26 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Feature model scope | Separate tenant models | Verified | PASS |
| Audit model scope | Separate tenant models; no global model | Verified | PASS |
| Acme: approved features | All five approved keys; Boolean values | Matched | PASS |
| Acme: feature key index | Unique key index | Verified | PASS |
| Acme: duplicate feature | Duplicate rejected | Rejected | PASS |
| Acme: local audit creation | Stored with correct actor/action/target | Verified | PASS |
| Acme: audit update | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Acme: audit replacement | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Acme: audit deletion | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Acme: audit history | Original record preserved | Preserved | PASS |
| Acme: connection reuse | Same instance | Reused | PASS |
| Globex: approved features | All five approved keys; Boolean values | Matched | PASS |
| Globex: feature key index | Unique key index | Verified | PASS |
| Globex: duplicate feature | Duplicate rejected | Rejected | PASS |
| Globex: local audit creation | Stored with correct actor/action/target | Verified | PASS |
| Globex: audit update | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Globex: audit replacement | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Globex: audit deletion | 403 AUDIT_LOG_IMMUTABLE | Blocked | PASS |
| Globex: audit history | Original record preserved | Preserved | PASS |
| Globex: connection reuse | Same instance | Reused | PASS |
| Feature IDs | Distinct; foreign IDs not found | Verified | PASS |
| Globex feature update | Acme unchanged; Globex restored after abort | Verified in deliberately aborted transaction | PASS |
| Acme reads Globex audit | No record | Null | PASS |
| Globex reads Acme audit | No record | Null | PASS |
| Master audit model registration | Rejected | Rejected | PASS |
| Test audit records in master | Zero | Zero | PASS |

Both audit fixture cleanup checks passed. Native collection deletion was used only for uniquely tagged test fixtures; it bypasses application mutation middleware and is not a production application operation. The feature update transaction was aborted rather than committed. A Mongoose `new` option deprecation warning occurred without failing tests.

## 8. Live connection lifecycle — 13/13 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Initial uncached state | Uncached state reported | Uncached state reported | PASS |
| Connected state | Connected state tracked | Connected state tracked | PASS |
| Concurrent closure | Coordinated safely | Coordinated safely | PASS |
| Individual connection closure | Closed | Closed | PASS |
| Cache removal | Closed entry removed | Closed entry removed | PASS |
| Other tenant during closure | Remains connected | Remains connected | PASS |
| Already closed tenant | Handled safely | Handled safely | PASS |
| Closed tenant acquisition | Connection recreated | Connection recreated | PASS |
| Disconnection event | Tracked | Tracked | PASS |
| Reconnection event | Tracked | Tracked | PASS |
| Concurrent global cleanup | Coordinated | Coordinated | PASS |
| Global closure | All managed connections closed and removed | All managed connections closed and removed | PASS |
| Reuse after global cleanup | Manager reusable | Manager reusable | PASS |

## 9. Live generic database isolation — 14/14 PASS

| Test / objective | Expected | Actual | Result |
|---|---|---|---|
| Acme database binding | tenantos_acme | tenantos_acme | PASS |
| Globex database binding | tenantos_globex | tenantos_globex | PASS |
| Connection instances | Distinct | Distinct | PASS |
| Acme test record | Inserted and retrieved locally | Inserted and retrieved locally | PASS |
| Globex test record | Inserted and retrieved locally | Inserted and retrieved locally | PASS |
| Acme reads Globex test record | Not found | Not found | PASS |
| Globex reads Acme test record | Not found | Not found | PASS |
| Tenant query results | Isolated | Isolated | PASS |
| Cross-database update | Globex unaffected | Globex unaffected | PASS |
| Cross-database deletion | Acme unaffected | Acme unaffected | PASS |
| Connection reuse | Correct instance reused | Correct instance reused | PASS |
| Concurrent requests | Correct tenant preserved | Correct tenant preserved | PASS |
| Master test records | Absent | Absent | PASS |
| Temporary isolation records | Cleaned up | Cleaned up | PASS |

## 10. Backend regression — 93/94

The backend suite includes unit tests and mocked integrations, including actual Express route execution with mocked database access. The table below summarizes relevant groups rather than counting each group as a separate additional test.

| Objective | Expected | Actual evidence | Result |
|---|---|---|---|
| Permission catalogue and default mappings | Approved keys and mappings enforced | Catalogue suite passed | PASS |
| RBAC model validation and reference checks | Valid models accepted; invalid and foreign references rejected | Mocked model suite passed | PASS |
| Dynamic permission engine | No implicit authorization; current role and feature state respected | Mocked engine suite passed | PASS |
| Permission middleware | Tenant, actor, role and feature checks enforced | Mocked middleware suite passed | PASS |
| Role management | Custom CRUD, duplicate checks, protected roles and in-use deletion blocks | Mocked API suite passed | PASS |
| Invitation management | Hash-only storage, valid acceptance, expiry/revocation/reuse rejection | Mocked API suite passed | PASS |
| User-role assignment | Correct tenant role, self-escalation rejection, last-admin protection | Mocked API suite passed | PASS |
| Feature management | Approved keys, strict Boolean, disabled feature enforcement | Mocked API suite passed | PASS |
| Audit logging | Ten sensitive event types, mutation protection, sanitized details, simulated rollback | Mocked audit suite passed | PASS |
| Authentication | Tenant-aware login and `/me`, JWT and isolation checks | Automated auth integration passed | PASS |
| Database context and reliability | Safe errors, connection isolation, public route preservation | Automated middleware/reliability suites passed | PASS |
| Production hardening | `TENANT_BASE_DOMAINS` excludes localhost in production | Assertion evaluated true instead of false | FAIL |

Failure details:

```text
testWeek1Backend.js:454
rejects header host source in production and ignores X-Tenant-Host by default
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
true !== false
```

The failing assertion checks `env.TENANT_BASE_DOMAINS.includes('localhost') === false`. The tested environment retained localhost in the configured production domains. This is a previously observed configuration failure; its resolution is not verified. Coordinate with Member 1. Do not change the test or local environment merely to conceal the failure.

## 11. Persistent configuration inspection

| Check | Acme | Globex | Result |
|---|---|---|---|
| Active default roles | 3 | 3 | PASS |
| Admin / Manager / Viewer permissions | 20 / 6 / 3 | 20 / 6 / 3 | PASS |
| Case-insensitive unique role name index | Present | Present | PASS |
| Unique role slug index | Present | Present | PASS |
| Approved feature records | 5 | 5 | PASS |
| Users with roleId | 1 | 1 | PASS |
| Users without roleId | 0 | 0 | PASS |
| Physical invitation indexes | 7 | 7 | PASS |
| Named partial unique pending email index | Present | Present | PASS |
| Invitations after cleanup | 0 | 0 | PASS |
| Duplicate pending email groups | 0 | 0 | PASS |
| Legacy `featureflags` collection | Empty | Empty | Observed; unchanged |

These inspection observations are supplementary evidence, not additional counted tests. The feature state in both tenants was `custom_roles=true`, `user_invitations=true`, `project_workspace=true`, `usage_analytics=false`, `metered_billing=false`.

## 12. Requirement coverage and outstanding verification

| Requirement | Evidence / status |
|---|---|
| Role schema, custom roles and permission validation | Schema and seed suites passed; mocked API CRUD passed |
| Role uniqueness | Live physical indexes verified; live duplicate name/slug insertion and role update not separately executed in final dedicated suites |
| System-role protection | Live service rejection verified in both tenants; in-use deletion checked in mocked API suite |
| User-role reference | Live active, invalid, inactive and cross-tenant reference checks passed; actual user assignment write tested in mocked integration, not independently in final live suite |
| Existing authentication | Automated integration passed; real tenant credential login and `/me` after migration not confirmed |
| Invitation constraints | Live uniqueness, hashing protection and reinvitation passed; acceptance, expiry and reuse tested in mocked API suite; full live acceptance/role-reference write not established |
| Feature flags | Live uniqueness, local model binding, cross-tenant reads and aborted update verified; committed service update not independently tested live |
| Audit history | Live create, common query mutation rejection and tenant isolation verified; document-level, bulk and native-driver mutation protection not established |
| Connection reuse and recovery | Live generic lifecycle and isolation passed; RBAC-specific reconnect/model context not independently exercised in final suite |
| Team integration | Backend services present and tested; live auth confirmation and final PR review pending |

Additional limitations: transaction fallback can permit non-transactional operations; multi-process last-admin protection and concurrent role deletion/assignment require separate validation. Invitation email delivery remains unimplemented. No claim of absolute database-level audit immutability or production readiness is made.

## 13. Conclusion and submission

The implemented tenant RBAC database architecture, default role migration, feature configuration and major database integrity checks are supported by the recorded evidence. The dedicated schema and database checks are all green (130/130), while the complete regression remains 93/94. Both latest test commits are pushed to `feature/database-setup`. Submit this report with the updated `week-3-database-architecture.md` through the final PR, request Member 1 review, and obtain Member 4 confirmation of live authentication. Outstanding verification and the known failure remain open until actual evidence is available.
