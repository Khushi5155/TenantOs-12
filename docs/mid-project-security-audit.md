# TenantOS — Mid-Project Security & Integration Audit Report

**Auditor:** Member 1 (Backend Integration & Security)

---

## 1. Executive Summary

A full repository audit across `server/`, `client/`, and `docs/` identified **9 concrete integration, security, and test-drift issues** introduced after persistent tenant-DB authentication (`24efbcf`) and frontend PR #36 (`dafd624`, `b1f3166`). Member 2's connection manager (`server/src/config/tenantConnectionManager.js`) and Member 4's `token.js` / `User.js` contracts were sound and preserved unchanged.

---

## 2. Audit Findings & Actions Taken

| # | Area / File | Finding | Severity | Action Taken |
|---|---|---|---|---|
| 1 | `server/src/routes/auth.routes.js` | `GET /api/auth/me` ran `tenantResolver -> tenantDatabase -> authMiddleware -> getCurrentUser`, causing unauthenticated or cross-tenant `/me` requests to acquire a tenant DB connection before JWT validation. | **High** | Reordered `GET /api/auth/me` to `tenantResolver -> authMiddleware -> tenantDatabase -> getCurrentUser`. Kept `POST /api/auth/login` as `tenantResolver -> loginRateLimiter -> tenantDatabase -> login`. |
| 2 | `server/src/controllers/auth.controller.js` | Bypassed `getTenantModel(req, "User", UserSchema)` in both `login()` and `getCurrentUser()`. `getCurrentUser()` lacked defensive checks for `req.tenant`, `req.user`, tenant mismatch, and `req.tenantConnection` (risking unhandled `TypeError` when called directly). | **High** | Integrated `getTenantModel(req, "User", UserSchema)` and added strict validation in `getCurrentUser()` (`400 TENANT_CONTEXT_MISSING`, `403 TENANT_INACTIVE`, `401 AUTHENTICATION_REQUIRED`, `403 TENANT_MISMATCH`, `503 TENANT_DB_CONTEXT_MISSING`, `401 USER_NOT_FOUND`). Standardized `login()` missing DB check to `503 TENANT_DB_CONTEXT_MISSING`. |
| 3 | `server/src/middleware/errorHandler.js` | Centralized error responses returned `{ success: false, message }` without machine-readable `code`, mismatching `{ success: false, code, message }` returned by `authMiddleware.js` and `auth.controller.js`. Missing `ERROR_MESSAGES` entries for auth/rate-limit codes. | **Medium** | Standardized JSON error body to `{ success: false, code, message }` and added `VALIDATION_ERROR`, `AUTHENTICATION_REQUIRED`, `AUTH_TOKEN_MISSING`, `INVALID_TOKEN`, `INVALID_CREDENTIALS`, `USER_NOT_FOUND`, `USER_INACTIVE`, and `RATE_LIMIT_EXCEEDED`. |
| 4 | `server/src/middleware/tenantResolver.js` | Reserved subdomains (`www`, `app`, `api`) were rejected in `client/src/utils/getTenantHostname.js` but not in backend `extractTenantSubdomain()`. | **Medium** | Added `www`, `app`, `api` to `extractTenantSubdomain()` rejection rules (`400 INVALID_HOSTNAME`). |
| 5 | `server/src/middleware/rateLimiter.js` & `auth.routes.js` | `POST /api/auth/login` had no brute-force rate limiting protection. | **Medium** | Added zero-dependency tenant+IP login rate limiter returning `429 RATE_LIMIT_EXCEEDED` with `Retry-After`. |
| 6 | `server/src/scripts/testAuthTenantIntegration.js` & `testTenantDatabase.js` | Baseline `npm test` failed 4/57 tests because Member 4 replaced in-memory `testUsers.js` fixtures with persistent tenant-DB `User` queries while tests still asserted fixture behavior and timed out buffering on mocked Mongoose connections. | **High** | Updated mocked tenant connections in both suites to attach tenant-scoped `User` query stubs, keeping real `getTenantModel` + `authMiddleware` + password/JWT flows offline-deterministic. Updated `errorHandler` assertions across existing suites for `{ success: false, code, message }`. |
| 7 | `client/src/pages/Dashboard.jsx`, `tenantService.js`, `TenantContext.jsx`, `vite.config.js` | `Dashboard.jsx` relied solely on `sessionStorage` JWT decode without verifying active membership against `GET /api/auth/me`. `tenantService.js` defaulted to `http://localhost:5000/api` in production builds. `vite.config.js` only allowed `acme.localhost` and `globex.localhost` (blocking unknown/future local error testing). Duplicate untracked `client/tests/` existed beside tracked `client/src/tests/`. | **Medium** | Added `fetchCurrentUser` check on `Dashboard` mount (auto-clearing session on `401`/`403`), scoped localhost fallback in `tenantService.js` to `import.meta.env.DEV`, added `applyDocumentBranding` CSS variable cleanup in `TenantContext.jsx`, added `.localhost` to `vite.config.js` `allowedHosts`, and removed duplicate `client/tests/`. |
| 8 | `docs/database-integration.md`, `docs/frontend-integration.md`, `docs/frontend-handover.md` | Documentation still described `POST /api/auth/login` as using Week 1 in-memory `testUsers.js` fixtures and needing `TEST_USER_PASSWORD` runtime mode. | **Medium** | Updated docs to accurately reflect persistent tenant-DB user auth (`tenantos_acme` / `tenantos_globex`), middleware ordering, and `createAdminUsers.js`. |
| 9 | `server/src/config/tenantConnectionManager.js` (Member 2 — **Unmodified by Policy**) | Connection manager inspects and constructs connection URIs safely without returning them, caches per tenant, and cleans failed entries. Note for Member 2 coordination: if tenant connection URIs or pool limits change dynamically per tenant in Week 4+, add an explicit health/eviction metric hook; no rewrite needed now. | **Low (Advisory)** | Preserved `tenantConnectionManager.js` completely unchanged per team ownership policy. |

---

## 3. Verified Non-Issues / Confirmed Working Components

- `server/src/utils/token.js`: HS256-only signing and verification, issuer `tenantos`, non-empty `sub` and `tenantId`, controlled configuration failure when secret missing.
- `server/src/middleware/authMiddleware.js`: Clears pre-existing `req.user`, verifies Bearer token, validates plain-object claims, rejects inactive tenants, enforces `req.user.tenantId === req.tenant.tenantId`, preserves `req.tenant`, freezes `req.user`.
- `server/src/utils/tenantContext.js`: Enforces `assertTenantDatabaseContext`, rejects `tenantos_master`, enforces DB name pattern and <=63 char length limit, validates `req.user.tenantId`.
- `server/src/utils/password.js` & `server/src/models/User.js`: bcrypt hashing (`passwordHash` with `select: false`) and schema-only export (`User` never registered on default master connection).
- `server/src/server.js`: Helmet, environment-driven CORS allowlist + valid `*.localhost:5173` in non-production, graceful shutdown via `gracefulShutdown.js`, trust proxy disabled by default (`false`).
