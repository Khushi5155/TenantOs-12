
# Week 1 - Authentication Test Fixture

## Purpose

Provide temporary tenant-specific users for
authentication testing without implementing
full tenant database provisioning.

## Available Files

- `server/src/fixtures/testUsers.js`
- `server/src/scripts/testUserFixtures.js`
- `server/src/utils/password.js`
- `server/src/utils/token.js`

## Available Test Users

| Tenant ID | Email | Role |
|---|---|---|
| tenant_acme | admin@acme.com | admin |
| tenant_acme | viewer@acme.com | viewer |
| tenant_globex | admin@globex.com | admin |
| tenant_globex | viewer@globex.com | viewer |

## User Lookup Interface

`store.findUser(tenantId, email)`

- Requires string `tenantId` and `email` (returns `null` for missing or non-string inputs).
- Trims `tenantId` and normalizes `email` (`trim().toLowerCase()`).
- The `tenantId` must come from validated backend tenant middleware, not directly from the client.

## Environment Configuration

```env
NODE_ENV=test
TEST_USER_PASSWORD=<temporary-test-password>
```

## Security Rules

- Passwords are hashed using bcrypt (12 salt rounds).
- Test users are separated by `tenantId`.
- Fixtures are restricted to `NODE_ENV=test` (throws outside test mode).
- No test users are stored in MongoDB.
- Never commit actual passwords or secrets.
- Do not enable fixtures in production.

## Testing

From `server/` (with `TEST_USER_PASSWORD` supplied in the environment):

```bash
npm run test:auth-fixtures
```

Verified checks (11/11 passing):
- Fixture store blocked when `NODE_ENV !== "test"`
- Acme (`admin@acme.com`, normalized `viewer@acme.com`) and Globex (`admin@globex.com`, `viewer@globex.com`) lookups
- Cross-tenant rejection (Acme email under `tenant_globex` and Globex email under `tenant_acme`) and unknown tenant rejection
- `password.js` (`hashPassword`, `comparePassword`)
- `token.js` (`generateAccessToken`, `verifyAccessToken`, tampered token rejection, expired token rejection)

## Known Limitations & Week 2 Deferrals

- This is a temporary Week 1 in-memory testing setup.
- Persistent tenant-specific `User` models, tenant database connections, and API login endpoints (`/api/auth/login`) are deferred to Week 2 and require coordination with Member 4.
- Fixture tests do not prove full database-level or API-level authentication isolation.
