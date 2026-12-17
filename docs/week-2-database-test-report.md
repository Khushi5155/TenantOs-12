
# TenantOS — Week 2 Database Development Report

## 1. Project Information

| Parameter | Details |
|---|---|
| Project | TenantOS |
| Developer | Shyam Jadav |
| Role | Member 2 — Database Developer |
| Week | Week 2 |
| Assigned Duration | 12–18 December 2026 |
| Technical Verification Date | 16 December 2026 |
| Branch | feature/database-setup |
| Database | MongoDB Atlas |
| ODM | Mongoose |
| Backend | Node.js and Express.js |

## 2. Objective

Implement an efficient and reusable tenant-specific
database infrastructure supporting connection pooling,
connection lifecycle management, independent tenant
models and database isolation.

## 3. Architecture

TenantOS follows a database-per-tenant architecture.

Master Database:

- tenantos_master
- Stores tenant registry information.

Tenant Databases:

- tenantos_acme
- tenantos_globex

Each tenant uses an independently managed Mongoose
connection with configurable connection pool settings.

Tenant-specific models are registered on their
respective database connections.

## 4. Work Completed

### Connection Management

- Reusable tenant database connection manager.
- Master registry validation.
- Independent tenant database connections.
- Connection caching and reuse.
- Concurrent connection acquisition protection.
- Configurable managed connection capacity.
- Controlled database connection errors.

### Connection Pooling

- Environment-based pool configuration.
- Maximum and minimum pool size settings.
- Connection and server selection timeouts.
- Wait queue timeout configuration.
- Idle socket timeout configuration.
- Invalid configuration rejection.
- Existing connection reuse at capacity.

### Tenant Models

- Existing User schema reused.
- Existing tenant model utility reused.
- Independent Acme and Globex User models.
- Model registration and reuse verified.
- Schema validation verified.
- Default role and status verified.
- Password hash query exclusion verified.
- Actual model creation and retrieval tested.

### Lifecycle Management

- Connection state tracking.
- Connection event handling.
- Individual connection closure.
- Global connection cleanup.
- Concurrent cleanup coordination.
- Failed connection cleanup.
- Closed connection recreation.
- Graceful server shutdown integration.

### Database Isolation

- Actual Acme and Globex records created.
- Independent database binding verified.
- Cross-database record lookup tested.
- Cross-database update tested.
- Cross-database deletion tested.
- Master database record absence verified.
- Temporary records removed successfully.

## 5. Pool Configuration

| Environment Variable | Default |
|---|---|
| TENANT_MAX_CONNECTIONS | 20 |
| TENANT_MAX_POOL_SIZE | 10 |
| TENANT_MIN_POOL_SIZE | 0 |
| TENANT_CONNECT_TIMEOUT_MS | 10000 |
| TENANT_SERVER_SELECTION_TIMEOUT_MS | 10000 |
| TENANT_WAIT_QUEUE_TIMEOUT_MS | 10000 |
| TENANT_MAX_IDLE_TIME_MS | 60000 |

These are configurable development defaults,
not production-validated capacity limits.

## 6. Database Test Results

| Test Script | Passed | Failed |
|---|---|---|
| testTenantConnections.js | 7 | 0 |
| testTenantValidation.js | 11 | 0 |
| testTenantPermissions.js | 10 | 0 |
| testTenantConnectionFailure.js | 5 | 0 |
| testTenantPooling.js | 13 | 0 |
| testTenantModels.js | 16 | 0 |
| testTenantLifecycle.js | 13 | 0 |
| testDatabaseIsolation.js | 14 | 0 |
| Total | 89 | 0 |

Database checks success rate: 100%.

## 7. Backend Regression Results

Command: npm test

- Tests executed: 57
- Suites: 28
- Tests passed: 57
- Tests failed: 0
- Tests skipped: 0
- Tests cancelled: 0

## 8. Combined Results

| Category | Passed | Failed |
|---|---|---|
| Database checks | 89 | 0 |
| Backend automated tests | 57 | 0 |
| Total | 146 | 0 |

All reported checks were executed successfully
in the local development environment.

The backend suite includes mocked connections
and fixture-based authentication tests.

## 9. Graceful Shutdown Verification

A basic manual SIGINT shutdown test was performed.

Observed output:

- Master MongoDB connected successfully.
- Server running on port 5000.
- Received SIGINT. Starting shutdown.
- HTTP server drained.
- Tenant database connections closed.
- Master database connection closed.
- Graceful shutdown completed.

Result: PASS for the basic shutdown scenario.

## 10. Database Safety

- Database credentials excluded from documentation.
- Tenant registry records preserved.
- Existing authentication users preserved.
- Temporary test users removed after testing.
- Dedicated collections used for database test records.
- Only uniquely identified test records deleted.

## 11. Integration Interfaces

Connection manager:

- getTenantConnection(tenant)
- getTenantConnectionState(tenantId)
- closeTenantConnection(tenantId)
- closeAllTenantConnections()

Tenant model utility:

- getTenantModel(req, modelName, schema)

The existing connection acquisition interface
remains compatible with backend middleware.

## 12. Issues Resolved

A ReferenceError occurred during lifecycle integration
because connection-cache validation was placed outside
the scope of its declared variable.

The manager was corrected and all database scripts
were executed again.

Final regression results:

- 89/89 database checks passed.
- 57/57 backend tests passed.

## 13. Limitations and Future Improvements

- Production load and capacity testing.
- Real network interruption and recovery testing.
- Graceful shutdown testing under active request load.
- Further concurrency testing during shutdown.
- Persistent database-backed authentication integration.
- Production database privilege hardening.

## 14. Conclusion

The Week 2 database development scope has been
implemented and verified against the current
development environment.

TenantOS now supports independent tenant database
connections, configurable connection pooling,
connection lifecycle management and verified
record-level database separation.

All 89 database checks and 57 backend automated
tests passed successfully.

The database implementation is ready for team
review and integration, subject to the limitations
documented above.
