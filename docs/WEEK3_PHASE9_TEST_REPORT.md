# TenantOS — Week 3 Security & Regression Test Validation Report

**Date:** 24 December 2026
**Branch:** `feature/tenant-resolution`
**Test Separation:** Unit & Mocked HTTP Integration Tests (`PASSED`), Live Atlas Database Tests (`BLOCKED` offline), Live Browser E2E Tests (`NOT VERIFIED` offline).

---

## 1. Execution Summary (24 December 2026)

| Category | Command | Suites | Total | Passed | Failed | Skipped | Status |
|---|---|---:|---:|---:|---:|---:|---|
| Full Backend Regression Suite | `cd server && npm test` | 60 | 241 | 241 | 0 | 0 | **PASSED** *(mocked DB & schema)* |
| RBAC Unit & Controller Suite | `cd server && npm run test:rbac` | — | 118 | 118 | 0 | 0 | **PASSED** *(mocked DB & schema)* |
| Security Fixes (Tx & Pagination) | `cd server && npm run test:security-fixes` | 3 | 12 | 12 | 0 | 0 | **PASSED** *(mocked DB & topology)* |
| API & Security Matrix Suite | `cd server && npm run test:phase8` | 1 | 3 | 3 | 0 | 0 | **PASSED** *(mocked DB & HTTP)* |
| Invitation Lifecycle & Delivery | `cd server && npm run test:invitations` | 1 | 4 | 4 | 0 | 0 | **PASSED** *(mocked DB & HTTP)* |
| Tenant Isolation Suite | `cd server && npm run test:isolation` | 7 | 11 | 11 | 0 | 0 | **PASSED** *(mocked DB & HTTP)* |
| Tenant DB Middleware Suite | `cd server && npm run test:tenant-db` | 3 | 12 | 12 | 0 | 0 | **PASSED** *(mocked DB & HTTP)* |
| Auth Middleware Unit Tests | `cd server && npm run test:auth` | — | 6 | 6 | 0 | 0 | **PASSED** *(unit)* |
| Auth Tenant Integration Suite | `cd server && npm run test:auth-integration` | 5 | 11 | 11 | 0 | 0 | **PASSED** *(mocked DB & HTTP)* |
| Frontend Unit & Service Tests | `cd client && npm test` | 4 | 23 | 23 | 0 | 0 | **PASSED** *(unit & mocked client)* |
| Frontend ESLint | `cd client && npm run lint` | — | — | 0 errors | 0 | — | **PASSED** *(0 warnings)* |
| Frontend Production Build | `cd client && npm run build` | — | — | — | 0 | — | **PASSED** (`dist/`, 2302 modules) |
| Live Atlas DB (`roleSeed.test.js`) | `cd server && node --test src/tests/rbac/database/roleSeed.test.js` | — | — | 0 | — | — | **BLOCKED** (`querySrv ETIMEOUT` offline) |
| Auth Fixtures Script | `cd server && npm run test:auth-fixtures` | — | — | — | — | — | **ENV BLOCKER** (`TEST_USER_PASSWORD` unset) |
| Browser E2E Verification | — | — | — | — | — | — | **NOT VERIFIED** (no live DB/browser run) |

---

## 2. Explicit Security Test Matrix (`testPhase8Integration.js`, `testInvitationManagement.js`, `securityReviewFixes.test.js`, `authProviderRefresh.test.js`)

| # | Security / Reliability Scenario | Verified Outcome | Source |
|---|---|---|---|
| 1 | Cross-tenant user access | `403 TENANT_MISMATCH` | `testPhase8Integration.js` |
| 2 | Cross-tenant role assignment | `404 ROLE_NOT_FOUND` | `testPhase8Integration.js`, `testUserRoleAssignment.js` |
| 3 | Cross-tenant invitation access | `400 INVITATION_INVALID_TOKEN` | `testPhase8Integration.js`, `testInvitationManagement.js` |
| 4 | Client-supplied `tenantId` manipulation | Ignored / rejected (`403`) | `testPhase8Integration.js`, `testTenantIsolation.js` |
| 5 | Client-supplied `databaseName` manipulation | Ignored / rejected (`403`) | `testPhase8Integration.js`, `testTenantIsolation.js` |
| 6 | Fake JWT `role: "admin"` claim | DB role enforced (`403 FORBIDDEN`) | `testPhase8Integration.js`, `testRequirePermission.js` |
| 7 | Fake client `permissions` array | Ignored / rejected (`403 FORBIDDEN`) | `testPhase8Integration.js`, `testRequirePermission.js` |
| 8 | Privilege escalation & unauthorized invite creation | `403 INSUFFICIENT_PERMISSION_AUTHORITY` / `403 FORBIDDEN` | `testPhase8Integration.js`, `testInvitationManagement.js` |
| 9 | Manual invitation link token privacy | Returned once in `manualShare`; absent from DB, `GET /api/invitations`, and `AuditLog` | `testInvitationManagement.js` |
| 10 | Concurrent duplicate invite & concurrent acceptance | `[201, 409]` deterministic atomic winner; reused/expired/revoked rejected | `testInvitationManagement.js` |
| 11 | Inactive tenant, user, or role access | `403 TENANT_INACTIVE` / `403 FORBIDDEN` / `404 ROLE_NOT_FOUND` | `testPhase8Integration.js`, `testInvitationManagement.js` |
| 12 | Password hash leakage (`/login`, `/me`, `/users`) | Absent from all payloads | `testPhase8Integration.js`, `testInvitationManagement.js` |
| 13 | Invalid / wildcard (`*`) permission keys | `400 INVALID_PERMISSION` | `testPhase8Integration.js`, `testPermissionCatalogue.js` |
| 14 | Missing or mismatched tenant DB context (`tenantos_master`) | `403 TENANT_DB_CONTEXT_MISSING` / `403 TENANT_DATABASE_MISMATCH` | `testPhase8Integration.js`, `securityReviewFixes.test.js` |
| 15 | Production `localhost` in `TENANT_BASE_DOMAINS` | Filtered out when `NODE_ENV=production` | `testPhase8Integration.js`, `env.js` |
| 16 | Exactly-once transactions & ambiguous `"Single"` topology | Only explicit `Standalone` servers fall back pre-callback; abort/cleanup preserved | `securityReviewFixes.test.js`, `tenantTransaction.js` |
| 17 | Pagination scalar/bounds validation | Non-scalar/decimal/scientific/out-of-range inputs return `400 VALIDATION_ERROR` | `securityReviewFixes.test.js`, `role.validator.js` |
| 18 | Frontend `AuthProvider` refresh race conditions | Logout/re-login aborts & ignores stale `/api/auth/me`; `401`/`403` clears session | `authProviderRefresh.test.js`, `authRefresh.js` |

---

## 3. Blocked & Remaining Verification Items

- **Live Atlas DB Suites (BLOCKED offline):** `roleSeed.test.js`, `invitationConstraints.test.js`, `roleReferenceIntegrity.test.js`, and `featureAuditIsolation.test.js` require an online environment with Atlas SRV/TLS reachability.
- **Browser E2E Flows (NOT VERIFIED):** Execute live manual/automated browser verification across `http://acme.localhost:5173` and `http://globex.localhost:5173` once Atlas and both dev servers are active.
