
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
