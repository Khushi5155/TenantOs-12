
# TenantOS - Week 1 Database Test Report

## Developer Information

- Developer: Shyam Jadav
- Role: Member 2 - Database Developer
- Project: TenantOS
- Phase: Week 1
- Database: MongoDB Atlas
- ODM: Mongoose
- Testing Date: 7 December 2026

## 1. Database Configuration

- Master Database: tenantos_master
- Collection: tenants
- Architecture: Database-per-Tenant
- Environment: Development

## 2. Database Connection Testing

| Test | Result |
|---|---|
| MongoDB Atlas connection | PASS |
| Environment variable loading | PASS |
| Master database selection | PASS |
| Database failure handling | PASS |

## 3. Tenant Lookup Testing

| Test | Result |
|---|---|
| Acme tenant lookup | PASS |
| Globex tenant lookup | PASS |
| Unknown tenant lookup | PASS |

## 4. Database Validation Testing

| Test | Result |
|---|---|
| Duplicate subdomain rejected | PASS |
| Duplicate tenant ID rejected | PASS |
| Invalid status rejected | PASS |
| Empty company name rejected | PASS |
| Invalid database name rejected | PASS |
| Invalid branding color rejected | PASS |
| Subdomain lowercase normalization | PASS |
| Unique indexes verified | PASS |

Total: 8 passed, 0 failed.

## 5. Update Operations Testing

| Test | Result |
|---|---|
| Branding update | PASS |
| Tenant status update | PASS |
| Inactive tenant exclusion | PASS |
| Tenant ID lookup | PASS |

Total: 4 passed, 0 failed.

## 6. Authentication Fixture Testing

| Test | Result |
|---|---|
| Acme user lookup | PASS |
| Globex user lookup | PASS |
| Cross-tenant user lookup rejection | PASS |
| Unknown tenant rejection | PASS |

Total: 4 passed, 0 failed.

These tests verify fixture-level separation.
Full database-level tenant isolation testing
is scheduled for Week 2.

## 7. Security Measures

- Database credentials stored in environment variables.
- Exposed database password rotated.
- Team network access configured.
- Actual .env files excluded from Git.
- Unique indexes enforced.
- Tenant-specific authentication fixtures restricted
  to test mode.
- Temporary test passwords removed after testing.

## 8. Backend API, Middleware, CORS & Security Verification (8 December 2026)

Executed via `server/` automated test scripts:

- `npm test` (`src/scripts/testWeek1Backend.js` — Node test runner with in-process HTTP server and stubbed `Tenant.findOne`, no live DB writes): **14 passed, 0 failed**
  - Missing `MASTER_DATABASE_URI` rejection
  - `Tenant` schema validation rules and branding defaults
  - `findTenantBySubdomain` normalization and invalid-format short-circuit
  - Hostname extraction for local (`*.localhost`) and production (`*.tenantos.com`), plus rejection of root, nested, and malformed hostnames
  - `GET /api/health` and `GET /api/tenant/resolve` (Acme, Globex, unknown 404, inactive 403, invalid hostname 400)
  - Public response security (`databaseName`, `_id`, and credentials excluded)
  - Unknown route 404, malformed JSON 400, and safe 500 response with URI credential log redaction
  - CORS for `localhost:5173`, `acme.localhost:5173`, `globex.localhost:5173`, future valid `*.localhost:5173`, `OPTIONS` preflight with `X-Tenant-Host`, and 403 rejection for disallowed/nested origins
  - Production mode verification (`NODE_ENV=production` rejects `TENANT_HOST_SOURCE=header`, defaults to `request`, excludes `localhost` base domain, and ignores spoofed `X-Tenant-Host`)
- `npm run test:connection` (`src/scripts/testConnectionFailure.js`): **PASS** (unreachable MongoDB rejects with `MongooseServerSelectionError`)
- `npm run test:auth-fixtures` (`src/scripts/testUserFixtures.js` with ephemeral `TEST_USER_PASSWORD`): **11 passed, 0 failed**
  - Test-mode guard, Acme/Globex admin & viewer lookups, normalized email lookup, bidirectional cross-tenant rejections, unknown tenant rejection, bcrypt hash/compare, JWT sign/verify, tampered & expired token rejection

### Not Executed in Current Run (Requires `MASTER_DATABASE_URI` in `.env`)
- Live MongoDB Atlas scripts (`npm run test:tenants`, `test:tenants-db`, `test:validation`, `test:updates`) were not re-executed in this environment because no `.env` / `MASTER_DATABASE_URI` is configured locally. Historical Atlas results from 7 December 2026 are preserved in Sections 2–5 above.

## 9. Remaining & Deferred Work

### Week 1 Remaining Verification
- Run live Atlas checks (`npm run test:tenants`, `test:validation`, `test:updates`) against the team Atlas cluster once `.env` (`MASTER_DATABASE_URI`) is configured.
- Verify live frontend-to-backend browser flow on `http://acme.localhost:5173` and `http://globex.localhost:5173` against running backend + Atlas.

### Deferred to Week 2
- Dynamic tenant database provisioning and Mongoose connection pooling
- Persistent tenant-specific `User` models and `/api/auth/login` integration (coordinate with Member 4)
- Full RBAC roles, permissions, and enforcement middleware

## 10. Conclusion

The Week 1 master database foundation, tenant resolution API, CORS configuration, error handling, and authentication fixture utilities are implemented and verified by automated tests. Dynamic tenant database provisioning, connection pooling, and persistent tenant-specific User models remain scheduled for Week 2.
