
# TenantOS — Week 2 Database Architecture

## Developer
- Name: Shyam Jadav
- Role: Member 2 — Database Developer
- Branch: feature/database-setup
- Date: 12 December 2026

## 1. Objective

Implement a reusable tenant-specific MongoDB connection
manager supporting connection pooling, caching, concurrent
connection protection and database isolation.

## 2. Database Architecture

The master database remains responsible for storing
tenant registry information.

| Database | Responsibility |
|---|---|
| tenantos_master | Central tenant registry |
| tenantos_acme | Acme tenant data |
| tenantos_globex | Globex tenant data |

## 3. Connection Manager

File: server/src/config/tenantConnectionManager.js

Exported functions:

- getTenantConnection(tenant)
- closeAllTenantConnections()

The getTenantConnection function accepts a trusted tenant
record and returns a Promise resolving to a Mongoose
Connection instance.

## 4. Tenant Validation

The connection manager verifies:

- Valid tenant ID
- Valid database name
- Active tenant status
- Tenant existence in the master registry
- Correct database mapping
- Prevention of master database selection

## 5. Connection Pool Configuration

| Configuration | Value |
|---|---|
| Maximum managed tenants | 20 |
| maxPoolSize | 10 |
| minPoolSize | 0 |
| connectTimeoutMS | 10000 |
| serverSelectionTimeoutMS | 10000 |
| waitQueueTimeoutMS | 10000 |
| maxIdleTimeMS | 60000 |

These are initial development defaults.

Connections are cached using a Map keyed by tenant ID.
Pending connection promises are cached to prevent
duplicate connections during concurrent requests.

## 6. Backend Integration Contract

    const {
        getTenantConnection
    } = require("../config/tenantConnectionManager");

    const connection =
        await getTenantConnection(req.tenant);

Member 1 owns Express middleware integration and
request-level tenant enforcement.

## 7. Authentication Integration Contract

    const UserSchema = require("../models/User");

    const User =
        connection.models.User ||
        connection.model("User", UserSchema);

Member 4 owns persistent authentication integration.

## 8. Failure Handling

- Invalid tenant configurations are rejected.
- Inactive tenants are denied access.
- Failed connection attempts return controlled errors.
- Failed cache entries are removed.
- Database credentials are not exposed in error messages.
- Unavailable connections are not returned as ready.

## 9. Initial Test Results

Test date: 12 December 2026

Test script:
server/src/scripts/testTenantConnections.js

| Test | Result |
|---|---|
| Acme database connection | PASS |
| Globex database connection | PASS |
| Separate tenant connections | PASS |
| Connection reuse | PASS |
| Concurrent connection protection | PASS |
| Incorrect database rejection | PASS |
| Master database selection rejection | PASS |

Total: 7/7 tests passed.

## 10. Remaining Week 2 Tasks

- Extended configuration validation tests
- Connection failure and recovery testing
- Configurable connection pool settings
- Tenant-specific model registration utilities
- Advanced connection lifecycle management
- Graceful shutdown integration
- Actual record-level database isolation testing
- Backend and authentication integration verification
- Final Week 2 database test report

## 11. Current Status

The initial tenant database connection manager has
been implemented and successfully tested.

Complete record-level isolation, production resource
management and lifecycle verification remain pending.



## 12. Day 2 — Extended Database Testing

Date: 13 December 2026
Developer: Shyam Jadav
Branch: feature/database-setup

### Objective

Extend database test coverage to verify tenant configuration
validation, database permissions, connection failure handling
and connection recovery.

### New Test Scripts

- server/src/scripts/testTenantValidation.js
- server/src/scripts/testTenantPermissions.js
- server/src/scripts/testTenantConnectionFailure.js

### Tenant Validation Results

| Test | Result |
|---|---|
| Missing tenant object | PASS |
| Missing tenant ID | PASS |
| Unknown tenant | PASS |
| Inactive tenant input | PASS |
| Missing database name | PASS |
| Empty database name | PASS |
| Invalid database naming pattern | PASS |
| Master database selection | PASS |
| Cross-tenant database mapping | PASS |
| Oversized database name | PASS |
| Valid tenant remains accessible | PASS |

Total: 11/11 checks passed.

### Database Permission Results

| Operation | Acme | Globex |
|---|---|---|
| Users collection read access | PASS | PASS |
| Test record insertion | PASS | PASS |
| Test record retrieval | PASS | PASS |
| Test record update | PASS | PASS |
| Test record deletion | PASS | PASS |

Total: 10/10 checks passed.

Permission tests were executed using the database
credentials configured in the local development environment.

Temporary records were created in the dedicated
database_permission_tests collection and removed
after testing.

Existing authentication users were not modified.

### Connection Failure and Recovery Results

| Test | Result |
|---|---|
| Initial healthy Acme connection | PASS |
| Tenant connection failure handling | PASS |
| Healthy tenant remains available | PASS |
| Failed connection cleanup and retry | PASS |
| Recovered connection reuse | PASS |

Total: 5/5 checks passed.

The Globex connection failure was intentionally simulated
using an unreachable local MongoDB address.

The original connection configuration was restored
after the simulated failure.

No shared MongoDB Atlas configuration or environment
files were modified by this test.

### Cumulative Test Results

| Test Category | Passed | Failed |
|---|---|---|
| Initial connection tests | 7 | 0 |
| Tenant validation | 11 | 0 |
| Database permissions | 10 | 0 |
| Connection failure and recovery | 5 | 0 |
| Total | 33 | 0 |

### Integration Status

The existing tenant database connection manager remains
compatible with the backend tenant database middleware.

No connection manager modifications were required
for the tested scenarios.

### Remaining Work

- Configurable connection pooling
- Resource capacity management
- Tenant-specific model utilities
- Advanced connection lifecycle management
- Graceful shutdown integration
- Record-level cross-tenant isolation testing
- Final integration verification
- Week 2 database test report



## 13. Day 3 — Configurable Connection Pooling

Date: 14 December 2026
Developer: Shyam Jadav
Branch: feature/database-setup

### Objective

Improve the tenant database connection manager by
centralizing connection pool configuration, validating
environment settings and controlling resource consumption.

### Implementation

Updated files:

- server/src/config/env.js
- server/src/config/tenantConnectionManager.js
- server/.env.example

New test script:

- server/src/scripts/testTenantPooling.js

The connection manager now reads validated pool settings
from the centralized environment configuration instead
of using hardcoded values.

Existing integration contracts remain unchanged.

### Environment Configuration

| Variable | Default |
|---|---|
| TENANT_MAX_CONNECTIONS | 20 |
| TENANT_MAX_POOL_SIZE | 10 |
| TENANT_MIN_POOL_SIZE | 0 |
| TENANT_CONNECT_TIMEOUT_MS | 10000 |
| TENANT_SERVER_SELECTION_TIMEOUT_MS | 10000 |
| TENANT_WAIT_QUEUE_TIMEOUT_MS | 10000 |
| TENANT_MAX_IDLE_TIME_MS | 60000 |

These values are development defaults and can be
configured according to deployment requirements.

### Configuration Validation

The environment configuration rejects:

- Invalid numeric values
- Fractional pool sizes
- Negative pool sizes
- Zero maximum pool size
- Invalid tenant capacity
- Invalid timeout configuration
- Minimum pool size exceeding maximum pool size

### Resource Management

The connection manager enforces a configurable maximum
number of managed tenant connections per backend process.

When the configured capacity is reached:

- Existing tenant connections can still be reused.
- New tenant connections are rejected with a controlled error.
- Capacity becomes available after managed connections
  are successfully closed and removed from the cache.

Automatic connection eviction is not currently enabled
to avoid interrupting active database operations.

MongoDB maintains connection pools per server and may
use additional monitoring connections. The configured
tenant capacity is not a global socket limit.

### Connection Pooling Test Results

| Test | Result |
|---|---|
| Valid default-equivalent configuration | PASS |
| Custom pool configuration | PASS |
| Zero maximum pool size rejected | PASS |
| Negative minimum pool size rejected | PASS |
| Minimum pool exceeds maximum rejected | PASS |
| Invalid timeout rejected | PASS |
| Fractional pool size rejected | PASS |
| Invalid tenant capacity rejected | PASS |
| Connection with custom pool settings | PASS |
| Actual driver pool options verified | PASS |
| Tenant capacity limit enforced | PASS |
| Existing connection reused at capacity | PASS |
| Capacity released after cleanup | PASS |

Total: 13/13 pooling checks passed.

### Regression Test Results

All previously implemented database test scripts
were executed successfully after the configuration changes.

| Test Category | Passed | Failed |
|---|---|---|
| Initial connection tests | 7 | 0 |
| Tenant configuration validation | 11 | 0 |
| Database permissions | 10 | 0 |
| Connection failure and recovery | 5 | 0 |
| Connection pooling configuration | 13 | 0 |
| Total | 46 | 0 |

### Integration Compatibility

The following exported interfaces remain unchanged:

- getTenantConnection(tenant)
- closeAllTenantConnections()

Backend middleware and authentication integration
can continue using the existing connection manager.

### Limitations

The completed tests verify configuration validation,
actual driver options, connection reuse and capacity
management.

Production load testing, advanced connection lifecycle
management and record-level isolation verification
remain pending.

### Remaining Week 2 Tasks

- Tenant-specific model registration utilities
- Advanced connection lifecycle management
- Graceful shutdown integration
- Record-level database isolation testing
- Final backend and authentication integration verification
- Week 2 database test report



## 14. Day 4 — Tenant-Specific Model Integration

Date: 15 December 2026
Developer: Shyam Jadav
Branch: feature/database-setup

### Objective

Verify tenant-specific Mongoose model registration,
database binding, schema validation and actual model
operations using independent tenant database connections.

### Implementation

Reused the existing tenant model registration utility:

- server/src/utils/tenantContext.js

Reused the existing shared User schema:

- server/src/models/User.js

Created a database-level integration test script:

- server/src/scripts/testTenantModels.js

No duplicate User schema or model registration utility
was introduced.

### Model Registration Architecture

The shared User schema is registered independently
on each managed tenant database connection.

The existing getTenantModel utility retrieves or
registers the model using the trusted tenant context.

Acme:

- Database: tenantos_acme
- Model: User
- Collection: users

Globex:

- Database: tenantos_globex
- Model: User
- Collection: users

Both tenants share the same schema definition but
maintain independent Mongoose model instances.

### Authentication Integration Contract

The authentication developer can reuse the existing
tenant model registration utility:

```javascript
const { getTenantModel } = require("../utils/tenantContext");
const UserSchema = require("../models/User");

const User = getTenantModel(req, "User", UserSchema);
```

The trusted tenant resolution and tenant database
middleware must execute before model registration.

Normal user queries exclude passwordHash.

Authentication queries can explicitly retrieve the
password hash using:

```javascript
const user = await User.findOne({ email })
    .select("+passwordHash");
```

The password hash must never be returned to clients.

### Tenant Model Test Results

| Test | Result |
|---|---|
| Acme User model registration | PASS |
| Globex User model registration | PASS |
| Independent tenant model instances | PASS |
| Repeated model registration and reuse | PASS |
| Acme database binding | PASS |
| Globex database binding | PASS |
| No global User model registration | PASS |
| Correct users collection | PASS |
| User schema validation | PASS |
| Default role and status | PASS |
| Acme actual model create and read | PASS |
| Acme passwordHash field protection | PASS |
| Acme temporary user cleanup | PASS |
| Globex actual model create and read | PASS |
| Globex passwordHash field protection | PASS |
| Globex temporary user cleanup | PASS |

Total: 16/16 tenant model checks passed.

### Database Safety

Temporary inactive test users were created with
unique email addresses and MongoDB ObjectIds.

Passwords were randomly generated and hashed.

Only the specific temporary test records were removed
after testing.

Existing authentication users were not modified.

### Regression Test Results

| Test Category | Passed | Failed |
|---|---|---|
| Initial connection tests | 7 | 0 |
| Tenant configuration validation | 11 | 0 |
| Database permissions | 10 | 0 |
| Connection failure and recovery | 5 | 0 |
| Connection pooling | 13 | 0 |
| Tenant-specific models | 16 | 0 |
| Total | 62 | 0 |

### Integration Status

Tenant-specific User model registration has been
verified against actual MongoDB databases.

Existing connection manager functionality remains
compatible with the tenant model registration utility.

Persistent authentication endpoint integration is
handled separately by the authentication developer.

### Limitations

The tests verify database-level model functionality
and password hash query exclusion.

End-to-end persistent authentication and explicit
record-level cross-tenant access tests remain pending.

### Remaining Week 2 Tasks

- Advanced connection lifecycle management
- Graceful shutdown integration
- Record-level cross-tenant isolation testing
- Final backend and authentication integration
- Week 2 database test report



## 15. Phase 5 — Connection Lifecycle Management

Date: 16 December 2026
Developer: Shyam Jadav
Branch: feature/database-setup

### Implementation

Enhanced the tenant connection manager with:

- Connection lifecycle state tracking.
- Connected and disconnected event handling.
- Reconnection event tracking.
- Individual tenant connection closure.
- Concurrent cleanup coordination.
- Failed connection cleanup.
- Closed connection cache removal.
- Connection availability verification.
- Prevention of connection reuse during cleanup.
- Connection recreation after controlled closure.

### Available Interfaces

- getTenantConnection(tenant)
- getTenantConnectionState(tenantId)
- closeTenantConnection(tenantId)
- closeAllTenantConnections()

Individual connection closure must be performed
after the relevant database operations have finished.

### Graceful Shutdown

Added gracefulShutdown.js and integrated it with
the backend server startup lifecycle.

Shutdown sequence:

1. Receive SIGINT or SIGTERM.
2. Stop accepting new HTTP requests.
3. Wait for existing HTTP requests to finish.
4. Close managed tenant database connections.
5. Disconnect the master database.
6. Exit the application.

A 30-second emergency shutdown deadline is configured.

Basic SIGINT shutdown was successfully verified.

### Lifecycle Test Results

| Test | Result |
|---|---|
| Initial uncached connection state | PASS |
| Connected state tracking | PASS |
| Concurrent closure coordination | PASS |
| Individual tenant connection closure | PASS |
| Closed connection cache removal | PASS |
| Other tenant remains connected | PASS |
| Already closed tenant handling | PASS |
| Closed connection recreation | PASS |
| Disconnection event tracking | PASS |
| Reconnection event tracking | PASS |
| Concurrent global cleanup | PASS |
| All connections closed and removed | PASS |
| Manager reuse after cleanup | PASS |

Total: 13/13 checks passed.

Disconnection and reconnection event notifications
were simulated during lifecycle testing.

## 16. Phase 6 — Actual Database Isolation Testing

Date: 16 December 2026

Created testDatabaseIsolation.js to verify actual
record separation using MongoDB tenant databases.

The tests use a dedicated database_isolation_tests
collection and uniquely identified temporary records.

### Isolation Test Results

| Test | Result |
|---|---|
| Acme database binding | PASS |
| Globex database binding | PASS |
| Separate database connections | PASS |
| Acme record insertion and retrieval | PASS |
| Globex record insertion and retrieval | PASS |
| Acme cannot find Globex record | PASS |
| Globex cannot find Acme record | PASS |
| Tenant query result isolation | PASS |
| Cross-database update protection | PASS |
| Cross-database deletion protection | PASS |
| Connection reuse | PASS |
| Concurrent connection requests | PASS |
| Records absent from master database | PASS |
| Temporary record cleanup | PASS |

Total: 14/14 checks passed.

The results confirm record separation through
the application's independently managed connections.

Existing authentication users and business records
were not modified.

## 17. Phase 7 — Final Integration and Verification

Date: 16 December 2026

### Final Database Test Results

| Category | Passed | Failed |
|---|---|---|
| Initial connection tests | 7 | 0 |
| Tenant validation | 11 | 0 |
| Database permissions | 10 | 0 |
| Connection failure and recovery | 5 | 0 |
| Connection pooling | 13 | 0 |
| Tenant-specific models | 16 | 0 |
| Connection lifecycle | 13 | 0 |
| Actual database isolation | 14 | 0 |
| Total | 89 | 0 |

### Backend Integration Results

The existing backend test suite was executed
after the final connection manager changes.

- Tests: 57
- Passed: 57
- Failed: 0
- Skipped: 0

Combined database and backend results:
146 successful test checks.

### Integration Status

- Tenant connection manager interfaces preserved.
- Tenant database middleware remains compatible.
- Existing tenant model registration utility reused.
- Existing User schema reused.
- Backend regression tests passed.
- Basic graceful shutdown verified.

### Known Limitations

- Production-scale load testing is pending.
- Actual network-outage recovery is not fully tested.
- Shutdown under active request load requires further testing.
- Persistent authentication integration is handled
  separately by the authentication developer.
- Shared database credentials do not provide
  independent database-level authorization per tenant.

### Final Conclusion

The Week 2 database implementation has passed all
planned database checks and existing backend tests.

The implementation provides a reusable foundation
for tenant-specific MongoDB connections, configurable
pooling, lifecycle management and application-level
database isolation.
