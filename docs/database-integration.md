
# TenantOS - Database Integration Guide

## Purpose

This document explains how the database module
integrates with backend, frontend and authentication
components.

## Database Module

Branch: feature/database-setup

Main components:

- server/src/config/database.js
- server/src/models/Tenant.js
- server/src/scripts/
- server/src/fixtures/testUsers.js

## Backend Integration

1. Validate environment configuration (`server/src/config/env.js`).
2. Establish the master database connection (`tenantos_master`) before starting the HTTP server.
3. Extract and normalize the tenant hostname (`X-Tenant-Host` in local dev/`header` mode; `req.hostname` in `request`/production mode).
4. Validate single-level subdomain format against configured base domains (`TENANT_BASE_DOMAINS`).
5. Query the `Tenant` model using `findTenantBySubdomain(subdomain)`.
6. Verify that the tenant exists (otherwise HTTP 404) and `status === "active"` (otherwise HTTP 403).
7. Attach trusted tenant information to `req.tenant` and return only public fields (`tenantId`, `companyName`, `subdomain`, `status`, `branding`).

## Current Week 1 Endpoints

- `GET /api/health` — Public health check (`{ success: true, message }`)
- `GET /api/tenant/resolve` — Resolves tenant from `X-Tenant-Host` (local dev) or `Host` (`TENANT_HOST_SOURCE=request` / production)

## Environment Variables (Placeholders Only)

- `PORT` (default `5000`)
- `NODE_ENV` (`development` | `test` | `production`)
- `MASTER_DATABASE_URI` (MongoDB Atlas URI — never committed)
- `CLIENT_ORIGIN` (comma-separated allowed origins, e.g. `http://localhost:5173`)
- `TENANT_BASE_DOMAIN` / `TENANT_BASE_DOMAINS` (default `tenantos.com`; `localhost` is also allowed in non-production)
- `TENANT_HOST_SOURCE` (`header` in local dev, defaults to `request` in production; `header` is rejected in production)
- `JWT_ACCESS_SECRET`, `JWT_ACCESS_EXPIRES_IN` (required in production)
- `TEST_USER_PASSWORD` (test mode only, for `test:auth-fixtures`)

## Tenant Lookup Example

```javascript
Tenant.findOne({
  subdomain: "acme"
})
  .select("_id tenantId companyName subdomain databaseName status branding createdAt updatedAt")
  .lean();
```

(`tenantResolver` subsequently verifies `tenant.status === "active"` and returns 403 if inactive.)

## Frontend Integration

The frontend (`client/src/services/tenantService.js` and `client/src/context/TenantContext.jsx`) communicates with `GET /api/tenant/resolve` using the `X-Tenant-Host` header in local development (`acme.localhost`, `globex.localhost`).

The frontend must not directly connect to MongoDB.

Public tenant information returned by `GET /api/tenant/resolve`:

- `tenantId`
- `companyName`
- `subdomain`
- `status`
- `branding` (`logo`, `primaryColor`, `secondaryColor`)

Database credentials and internal `databaseName` values are never exposed to the frontend.

## Authentication Integration (Persistent Tenant-DB Users)

Authentication now uses persistent per-tenant `User` documents stored in each tenant's isolated MongoDB database (`tenantos_acme`, `tenantos_globex`) via `server/src/models/User.js`, `server/src/utils/password.js`, `server/src/utils/token.js`, `server/src/middleware/authMiddleware.js`, `server/src/middleware/rateLimiter.js`, and `server/src/controllers/auth.controller.js`:

- **Auth Routes (`server/src/routes/auth.routes.js`)**:
  - `POST /api/auth/login`: `tenantResolver -> loginRateLimiter -> tenantDatabase -> login` (acquires `req.tenantConnection` first, resolves `User` via `getTenantModel(req, "User", UserSchema)`, verifies password via `comparePassword`, and signs HS256 JWT containing `sub`, `tenantId`, `role`, `iss: "tenantos"`).
  - `GET /api/auth/me`: `tenantResolver -> authMiddleware -> tenantDatabase -> getCurrentUser` (verifies Bearer JWT signature, issuer, expiration, and `req.user.tenantId === req.tenant.tenantId` **before** acquiring a tenant DB connection; then resolves `User` via `getTenantModel(req, "User", UserSchema)` to confirm active user status).
- **JWT Tenant Matching & Controller Validation**:
  - Rejects missing/empty Bearer tokens (`401 AUTH_TOKEN_MISSING`) and invalid/expired/wrong-issuer/unsupported-algorithm/incomplete tokens (`401 INVALID_TOKEN`).
  - Rejects missing tenant context (`400 TENANT_CONTEXT_MISSING`), reserved subdomains (`www`, `app`, `api` -> `400 INVALID_HOSTNAME`), and inactive tenants (`403 TENANT_INACTIVE`).
  - Compares verified `req.user.tenantId` against resolved `req.tenant.tenantId` (`403 TENANT_MISMATCH`), freezes `req.user`, and never overwrites `req.tenant`.
  - `getCurrentUser` validates missing `req.user` (`401 AUTHENTICATION_REQUIRED`), missing DB context (`503 TENANT_DB_CONTEXT_MISSING`), and inactive/deleted DB user (`401 USER_NOT_FOUND`).
- `server/src/models/User.js` exports a tenant-scoped `userSchema` only (never registered on the master Mongoose connection).
- `server/src/fixtures/testUsers.js` remains strictly scoped to legacy unit tests (`npm run test:auth-fixtures`) and is not used by HTTP auth routes.

## Error Handling

Centralized error handling (`notFound.js`, `errorHandler.js`) returns `{ success: false, code, message }` without stack traces or credentials:

- Invalid/missing/nested/root/reserved hostnames → HTTP 400 (`INVALID_HOSTNAME`)
- Unknown routes or unknown tenants → HTTP 404 (`ROUTE_NOT_FOUND` / `TENANT_NOT_FOUND`)
- Inactive tenants, cross-tenant tokens, or disallowed CORS origins → HTTP 403 (`TENANT_INACTIVE` / `TENANT_MISMATCH` / `CORS_ORIGIN_DENIED`)
- Login rate limit exceeded → HTTP 429 (`RATE_LIMIT_EXCEEDED`)
- Unavailable or timed-out tenant database → HTTP 503 (`TENANT_DATABASE_UNAVAILABLE` / `TENANT_DATABASE_TIMEOUT` / `TENANT_DB_CONTEXT_MISSING`)
- Unexpected server errors → HTTP 500 (`INTERNAL_ERROR`, credentials redacted in logs)

## Week 2 Tenant Database Context Integration (`tenantDatabase.js`)

For protected tenant-specific database routes where JWT validation does not require a DB query, attach `authMiddleware` before `tenantDatabase` so unauthenticated or cross-tenant requests fail before opening a tenant connection:

```text
Request -> tenantResolver -> authMiddleware -> tenantDatabase -> Controller -> Service -> req.tenantConnection
```

If an authentication route itself queries persistent tenant `User` records (Member 4 Week 2 integration), place `tenantDatabase` before the DB user lookup:

```text
Request -> tenantResolver -> tenantDatabase -> Auth / Membership Validation -> Controller
```

- `tenantDatabase` reads only the trusted `req.tenant` populated by `tenantResolver`, calls `getTenantConnection(req.tenant)` from `server/src/config/tenantConnectionManager.js`, checks `connection.readyState === 1`, and sets `req.tenantConnection`.
- Public routes (`/api/health`, `/api/tenant/resolve`) must **not** attach `tenantDatabase`.
- Existing login (`POST /api/auth/login`) runs `tenantResolver -> loginRateLimiter -> tenantDatabase -> login`, while protected current-user lookup (`GET /api/auth/me`) runs `tenantResolver -> authMiddleware -> tenantDatabase -> getCurrentUser`.
- **Postman Collection (`docs/TenantOS-Phase5-Auth.postman_collection.json`)**:
  1. Seed tenant admin users locally (`cd server && npm run seed:admin-users` with `TENANTOS_SETUP_PASSWORD` and valid `MASTER_DATABASE_URI` in `server/.env`) and start the backend (`npm run dev`).
  2. Import `docs/TenantOS-Phase5-Auth.postman_collection.json` into Postman.
  3. In your local Postman environment (never commit secrets), set `baseUrl=http://localhost:5000`, `testUserPassword` (matching the seeded user password), and `jwtSecret` (matching `JWT_ACCESS_SECRET`, used by `A7` prerequest script to sign a real expired HS256 JWT; alternatively supply `expiredToken`).
  4. Run the collection in order (`A1`–`A7`, `B1`–`B4`, `D1`–`D3`).

### Accessing Tenant-Specific Models on `req.tenantConnection`

Models registered on the default/master `mongoose` instance are **not** registered on tenant connections. Always obtain or register tenant models from `req.tenantConnection` via `getTenantModel`:

```javascript
const userSchema = require("../models/User");
const { getTenantModel } = require("../utils/tenantContext");

const User = getTenantModel(req, "User", userSchema);
```

## Test Commands (`server/`)

- `npm test` — Offline backend verification suite (`testWeek1Backend.js`, `testTenantDatabase.js`, `testTenantIsolation.js`, `testBackendReliability.js`, `testAuthTenantIntegration.js`)
- `npm run test:backend` — Week 1 backend verification suite (14 tests)
- `npm run test:tenant-db` — Week 2 Phase 2 `tenantDatabase` middleware & route-pipeline tests (11 tests, mocked connection manager)
- `npm run test:isolation` — Week 2 Phase 3 strict tenant isolation tests (11 tests, mocked connection manager)
- `npm run test:reliability` — Week 2 Phase 4 error handling & reliability tests (10 tests, mocked connection manager)
- `npm run test:auth-integration` — Week 2 Phase 5 auth, controller, JWT utility, and tenant integration tests (11 tests, mocked connection manager)
- `npm run test:connection` — Database connection failure handling
- `npm run test:auth-fixtures` — Week 1 auth fixtures, bcrypt utilities, and JWT utilities (requires `TEST_USER_PASSWORD`)
- `npm run test:tenant-connections` / `test:tenant-models` / `test:tenants` / `test:tenants-db` / `test:validation` / `test:updates` — Live MongoDB Atlas scripts (require `MASTER_DATABASE_URI`)

## Integration Status

### Implemented
- Master database connection (`database.js`) and `Tenant` model (`Tenant.js`)
- Tenant connection manager (`tenantConnectionManager.js`) and `tenantDatabase` middleware (`tenantDatabase.js`)
- Tenant-scoped `User` schema definition (`User.js`, exported as schema only)
- Tenant lookup service (`tenant.service.js`) and seed script (`seedTenants.js`)
- Tenant resolution middleware (`tenantResolver.js`) and `/api/tenant/resolve` + `/api/health`
- Test-mode auth endpoints (`POST /api/auth/login`, `GET /api/auth/me`) and `authMiddleware.js`
- CORS origin validation (configured allowlist + valid `*.localhost:5173` in non-production) and `X-Tenant-Host` header support
- Centralized error handling (`errorHandler.js`) covering 503 tenant DB errors and credential log redaction
- Week 1 auth fixtures and password/JWT utilities

### Tested (Automated — Mocked DB in Current Environment)
- Offline backend suite (`npm test`): 57/57 passing (Week 1: 14, Phase 2: 11, Phase 3: 11, Phase 4: 10, Phase 5: 11 — mocked `Tenant.findOne` & `getTenantConnection`)
- Connection failure handling (`npm run test:connection`): passing
- Auth fixtures & utilities (`npm run test:auth-fixtures`): 11/11 checks passing

### Not Executed in This Environment
- Live MongoDB Atlas checks (`test:tenant-connections`, `test:tenant-models`, `test:tenants`, `test:tenants-db`, `test:validation`, `test:updates`) — require Atlas network connectivity and valid `MASTER_DATABASE_URI`.
- Interactive Postman GUI collection run (`docs/TenantOS-Phase5-Auth.postman_collection.json`) — prepared for manual local execution against `http://localhost:5000`.

### Pending Integration (Member 4 / Next Phase)
- Persistent tenant-specific `User` authentication on `/api/auth/login` and active-membership DB lookup using `req.tenantConnection` + `getTenantModel`
- Tenant-specific business models/routes and RBAC permission enforcement
