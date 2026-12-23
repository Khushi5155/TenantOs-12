# TenantOS — Week 3 RBAC Test Report (Member 1)

**Date:** 23 December 2026  
**Branch:** `integration/auth-rbac` (`main` + `origin/feature/auth-integration`)  
**Scope:** End-to-end backend + frontend Week 3 integration, merge-conflict resolution, tenant isolation, dynamic RBAC, and audit logging.

---

## 1. Test Environment & Mocked vs. Live Boundary

- **Node.js Runner:** `node --test` (offline test mode with `NODE_ENV=test` and ephemeral `JWT_ACCESS_SECRET` where unset).
- **Mocked vs. Live DB:**
  - All automated backend suites below (`npm test`, `npm run test:rbac`, and individual scripts) run against **mocked Mongoose tenant connections** (`tenantos_acme`, `tenantos_globex`) and mocked `Tenant.findOne` / `tenantConnectionManager.getTenantConnection` stubs, exercising the real Express router, middleware chain, validation, controllers, services, and `errorHandler`.
  - **Live MongoDB Atlas tests** (`featureAuditIsolation.test.js`, `roleReferenceIntegrity.test.js`, `invitationConstraints.test.js`, `roleSeed.test.js`) and **live browser E2E flows** were **not** executed in this offline integration pass.

---

## 2. Full Backend Suite Summary

| Command | Suites | Total | Passed | Failed | Skipped | Mode |
|---|---:|---:|---:|---:|---:|---|
| `cd server && npm test` | 56 | 224 | 224 | 0 | 0 | Mocked DB / HTTP |
| `cd server && npm run test:rbac` | — | 118 | 118 | 0 | 0 | Mocked DB / Schema |

---

## 3. Individual Backend Script Results

| Script | Scope | Total | Passed | Failed | Skipped | Key HTTP Statuses & Error Codes Verified |
|---|---|---:|---:|---:|---:|---|
| `npm run test:backend` | Week 1 setup, hostname extraction, CORS, prod hardening | 14 | 14 | 0 | 0 | `200`, `400 INVALID_HOSTNAME`, `403 TENANT_INACTIVE` / `CORS_ORIGIN_DENIED`, `404 TENANT_NOT_FOUND` / `ROUTE_NOT_FOUND` |
| `npm run test:tenant-db` | `tenantDatabase` + `/api/auth/login` + `/api/auth/me` RBAC profile | 12 | 12 | 0 | 0 | `200`, `400 TENANT_CONTEXT_MISSING`, `403 TENANT_INACTIVE` / `TENANT_MISMATCH`, `404 TENANT_NOT_FOUND`, `503 TENANT_DATABASE_UNAVAILABLE` |
| `npm run test:isolation` | Phase 3 strict Acme vs. Globex DB & claim isolation | 11 | 11 | 0 | 0 | `200`, `403 TENANT_DATABASE_MISMATCH` / `TENANT_DB_CONTEXT_MISSING` / `TENANT_INACTIVE` / `TENANT_MISMATCH`, `404`, `503` |
| `npm run test:reliability` | Phase 4 connection resilience, timeouts, redaction | 10 | 10 | 0 | 0 | `200`, `503 TENANT_DATABASE_UNAVAILABLE` / timeout classification, zero leaked secrets |
| `npm run test:auth` | `authMiddleware` JWT & tenant checks | 6 | 6 | 0 | 0 | `400 TENANT_CONTEXT_MISSING`, `401 AUTH_TOKEN_MISSING` / `INVALID_TOKEN`, `403 TENANT_MISMATCH` |
| `node --test src/tests/authController.test.js` | `resolveCurrentUserRole` active/legacy role lookup | 5 | 5 | 0 | 0 | Resolves active `roleId`, normalizes legacy system slug, ignores custom `role` fallback |
| `npm run test:auth-integration` | Phase 5 auth middleware, `/login`, `/me`, `token.js` | 11 | 11 | 0 | 0 | `200`, `400 TENANT_CONTEXT_MISSING`, `401 AUTHENTICATION_REQUIRED` / `INVALID_CREDENTIALS`, `403 TENANT_INACTIVE` / `TENANT_MISMATCH`, `503 TENANT_DB_CONTEXT_MISSING` |
| `npm run test:phase6` | End-to-end login/me isolation, rate limiter, tenant models | 3 | 3 | 0 | 0 | `200`, `201`, `400 INVALID_HOSTNAME`, `401`, `403 TENANT_INACTIVE` / `TENANT_MISMATCH`, `429` |
| `npm run test:permissions` | 20-key catalogue, immutability, Admin/Manager/Viewer defaults | 6 | 6 | 0 | 0 | Validates 20 unique keys; blocks `"*"` and unknown/duplicate permissions |
| `npm run test:rbac-models` | `Role`, `User.roleId`, `Invitation`, `FeatureFlag`, `tenantModels` | 8 | 8 | 0 | 0 | Rejects master DB (`TENANT_DATABASE_MISMATCH`), cross-tenant role refs (`ROLE_NOT_FOUND`), invalid statuses |
| `npm run test:permission-engine` | `permission.service.js` (`hasPermission`) | 5 | 5 | 0 | 0 | Enforces DB role/permissions over JWT claims, active status, feature flags |
| `npm run test:require-permission` | `requirePermission` middleware & error forwarding | 5 | 5 | 0 | 0 | `200`, `201`, `401 UNAUTHORIZED` / `AUTH_TOKEN_MISSING`, `403 FORBIDDEN` / `FEATURE_DISABLED`, `500 INVALID_PERMISSION_CONFIGURATION`, `503` |
| `npm run test:roles` | `/api/roles` CRUD, authority checks, system role protection | 2 | 2 | 0 | 0 | `200`, `201`, `403 FORBIDDEN` / `INSUFFICIENT_PERMISSION_AUTHORITY` / `SYSTEM_ROLE_PROTECTED`, `409 ROLE_ALREADY_EXISTS` / `ROLE_IN_USE` |
| `npm run test:invitations` | `/api/invitations` create, accept, revoke, token hashing | 2 | 2 | 0 | 0 | `200`, `201` (with `emailDelivery.sent: false`), `400 INVITATION_EXPIRED`, `403 INVITATION_EMAIL_MISMATCH`, `409 INVITATION_ALREADY_ACCEPTED` / `INVITATION_REVOKED` |
| `npm run test:user-roles` | `/api/users/:id/role` GET/PATCH, self-change & last-admin guard | 2 | 2 | 0 | 0 | `200`, `403 SELF_ROLE_CHANGE_FORBIDDEN` / `INSUFFICIENT_PERMISSION_AUTHORITY`, `404 ROLE_NOT_FOUND`, `409 LAST_ADMIN_PROTECTED` |
| `npm run test:features` | `/api/features` GET/PATCH & disabled-feature route blocking | 1 | 1 | 0 | 0 | `200`, `400 INVALID_FEATURE_KEY` / `VALIDATION_ERROR`, `403 FORBIDDEN` / `FEATURE_DISABLED` |
| `npm run test:audit` | Phase 7 `AuditLog` immutability, all 10 events, fail-closed rollbacks | 3 | 3 | 0 | 0 | `200`, `201`, `403 AUDIT_LOG_IMMUTABLE` / `FORBIDDEN`, `503 TENANT_DATABASE_UNAVAILABLE` on simulated audit failure |
| `npm run test:rbac-schema` | Standalone Mongoose schema validation (`Role`, `User`, `Invitation`, `FeatureFlag`, `AuditLog`) | 25 | 25 | 0 | 0 | Rejects colon permissions, wildcards, malformed `tokenHash`, secret keys in `AuditLog.details` |

---

## 4. Frontend Verification Results (`client/`)

| Command | Scope | Result | Details |
|---|---|---|---|
| `cd client && npm test` | `authSession.test.js`, `authUtils.test.js`, `utils.test.js` | **14/14 passed**, 0 failed (2 suites) | Session storage scoping, JWT claim tenant checks, error code mapping, hostname/branding sanitization |
| `cd client && npm run lint` | `eslint .` | **Passed** (0 errors) | Clean across all React/JS modules after conflict resolution |
| `cd client && npm run build` | `vite build` | **Passed** | Built `dist/` cleanly (2298 modules transformed) |

---

## 5. Known Limitations & Remaining Integration Risks

1. **Live Atlas Replica-Set Transactions & DB Tests:** Compensating rollbacks and mocked session code paths passed, while real MongoDB Atlas replica-set multi-document transactions (`session.withTransaction`) and live index checks require execution against an active Atlas cluster.
2. **Outbound Email Delivery Not Implemented:** `POST /api/invitations` persists hashed tokens in the tenant database and returns `emailDelivery.sent: false` (`status: "NOT_IMPLEMENTED"`).
3. **Interactive Demo Pages on Frontend:** `client/src/pages/MembersPage.jsx` and `client/src/pages/RolesPage.jsx` remain guarded by `<ProtectedRoute permission=...>` and Dashboard RBAC navigation, but manage local demo state rather than calling `/api/users` or `/api/roles` management APIs yet.
4. **Live Browser E2E:** Full browser login, `/api/auth/me` permission loading, and cross-tenant session isolation in Chromium were not run in this terminal verification pass.

