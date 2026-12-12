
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

## Authentication Integration

Week 1 authentication testing uses controlled in-memory tenant-specific user fixtures (`server/src/fixtures/testUsers.js`) alongside `server/src/utils/password.js`, `server/src/utils/token.js`, `server/src/middleware/authMiddleware.js`, and `server/src/controllers/auth.controller.js`.

- `POST /api/auth/login` authenticates against `testUsers.js` **only** when `NODE_ENV=test` and `TEST_USER_PASSWORD` is configured; otherwise it returns `503 AUTH_NOT_CONFIGURED`.
- `GET /api/auth/me` validates the Bearer JWT and rejects cross-tenant tokens with `403 TENANT_MISMATCH`.
- `server/src/models/User.js` exports a tenant-scoped `userSchema` (not registered on the master Mongoose connection) for Week 2.

User lookup requires the resolved `tenantId` and normalized email address.

Full tenant-specific database connections, persistent `User` queries, and production login remain deferred to Week 2.

## Error Handling

Centralized error handling (`notFound.js`, `errorHandler.js`) returns `{ success: false, message }` without stack traces or credentials:

- Invalid/missing/nested/root hostnames → HTTP 400
- Unknown routes or unknown tenants → HTTP 404
- Inactive tenants or disallowed CORS origins → HTTP 403
- Database or unexpected server errors → HTTP 500 (credentials redacted in logs)

## Week 2 Tenant Database Context Integration (`tenantDatabase.js`)

For routes that require tenant-specific database operations, attach `tenantDatabase` (`server/src/middleware/tenantDatabase.js`) **after** `tenantResolver` and **before** authentication/controllers that query tenant data:

```text
Request -> tenantResolver -> tenantDatabase -> authMiddleware -> Controller -> Service -> req.tenantConnection
```

- `tenantDatabase` reads only the trusted `req.tenant` populated by `tenantResolver`, calls `getTenantConnection(req.tenant)` from `server/src/config/tenantConnectionManager.js`, checks `connection.readyState === 1`, and sets `req.tenantConnection`.
- Public routes (`/api/health`, `/api/tenant/resolve`) must **not** attach `tenantDatabase`.
- Existing test-mode Week 1 auth routes (`/api/auth/login`, `/api/auth/me`) continue using in-memory fixtures/JWT claims until Member 4 connects persistent tenant-DB user authentication.

### Accessing Tenant-Specific Models on `req.tenantConnection`

Models registered on the default/master `mongoose` instance are **not** registered on tenant connections. Always obtain or register tenant models from `req.tenantConnection`:

```javascript
const userSchema = require("../models/User");

const User =
  req.tenantConnection.models.User ||
  req.tenantConnection.model("User", userSchema);
```

## Test Commands (`server/`)

- `npm test` — Offline backend verification suite (`testWeek1Backend.js` + `testTenantDatabase.js`, 25 tests total)
- `npm run test:backend` — Week 1 backend verification suite (14 tests)
- `npm run test:tenant-db` — Week 2 Phase 2 `tenantDatabase` middleware & route-pipeline tests (11 tests, mocked connection manager)
- `npm run test:connection` — Database connection failure handling
- `npm run test:auth-fixtures` — Week 1 auth fixtures, bcrypt utilities, and JWT utilities (requires `TEST_USER_PASSWORD`)
- `npm run test:tenant-connections` / `test:tenants` / `test:tenants-db` / `test:validation` / `test:updates` — Live MongoDB Atlas scripts (require `MASTER_DATABASE_URI`)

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

### Tested (Verified in Current Environment)
- Offline backend & Phase 2 suite (`npm test`): 25/25 passing (14 Week 1 + 11 Phase 2 `tenantDatabase` mocked tests)
- Connection failure handling (`npm run test:connection`): passing
- Auth fixtures & utilities (`npm run test:auth-fixtures`): 11/11 checks passing

### Not Yet Tested in Current Environment
- Live MongoDB Atlas scripts (`test:tenant-connections`, `test:tenants`, `test:tenants-db`, `test:validation`, `test:updates`) and live end-to-end browser-to-Atlas run (require `MASTER_DATABASE_URI` in `.env`)

### Deferred / Remaining Week 2 Integration
- Persistent tenant-specific `User` authentication on `/api/auth/login` (Member 4, using `req.tenantConnection`)
- Tenant-specific business models/routes and RBAC permission enforcement
