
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
