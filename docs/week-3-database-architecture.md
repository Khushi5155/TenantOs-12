
# TenantOS — Week 3 RBAC Database Architecture

## 1. Project Information

- Project: TenantOS
- Developer: Shyam Jadav
- Role: Member 2 — Database Developer
- Week: 3
- Assigned Duration: 19–25 December 2026
- Branch: feature/database-setup
- Database: MongoDB Atlas
- ODM: Mongoose

## 2. Existing Database Architecture Review

The Week 2 database architecture follows the
database-per-tenant approach.

Master database:

- tenantos_master

Tenant databases:

- tenantos_acme
- tenantos_globex

The master database stores tenant registry information.
Each tenant stores its application data independently.

## 3. Existing Model and Utility Inventory

### Existing Models

- Tenant.js: Master tenant registry.
- User.js: Tenant-specific authentication schema.

### Database Infrastructure

- config/database.js
- config/tenantConnectionManager.js
- utils/tenantContext.js
- utils/gracefulShutdown.js

### Existing Connection Manager Interfaces

- getTenantConnection(tenant)
- getTenantConnectionState(tenantId)
- closeTenantConnection(tenantId)
- closeAllTenantConnections()

### Existing Model Registration Interface

getTenantModel(req, modelName, schema)

The existing registration utility validates tenant
context and uses the correct tenant database connection.

No duplicate connection manager or global RBAC
database will be introduced.

## 4. Week 3 Baseline Verification

| Test Category | Passed | Failed |
|---|---|---|
| Backend automated tests | 60 | 0 |
| Tenant connections | 7 | 0 |
| Tenant-specific models | 16 | 0 |
| Connection lifecycle | 13 | 0 |
| Database isolation | 14 | 0 |
| Total | 110 | 0 |

The baseline confirms that the existing database
infrastructure is operational before RBAC implementation.

The backend suite includes mocked integration tests.

## 5. Proposed Week 3 Database Design

The Week 3 assignment recommends the following
tenant-specific collections:

- users
- roles
- invitations
- featureflags
- auditlogs

### Role Model

Proposed fields:

- name
- slug
- description
- permissions
- isSystem
- isDefault
- createdBy
- updatedBy
- createdAt
- updatedAt

Required indexes:

- Unique role name.
- Unique role slug.

### User Role Reference

The assignment recommends adding roleId to the
existing User schema.

The existing static role field will be preserved
during the backward-compatible migration.

Final implementation requires coordination with
Member 1 and Member 4.

### Invitation Model

Proposed fields:

- email
- roleId
- tokenHash
- status
- expiresAt
- invitedBy
- acceptedAt
- createdAt
- updatedAt

Invitation tokens must not be stored in plaintext.

### Feature Flag Model

Proposed fields:

- key
- name
- description
- enabled
- updatedBy
- createdAt
- updatedAt

Feature keys must be unique within each tenant.

### Audit Log Model

Proposed fields:

- actorId
- action
- targetType
- targetId
- details
- createdAt

Audit logs must remain tenant-specific and must
not contain credentials or authentication secrets.

## 6. Pending Architecture Decisions

The original project architecture proposes separate
UserRole and RolePermission mapping collections.

The Week 3 assignment recommends a single roleId
reference and permission arrays inside Role records.

The following decisions require team confirmation:

- Single-role or multiple-role architecture.
- Permission identifier naming convention.
- Final permission catalogue.
- Default Admin, Manager and Viewer permissions.
- Approved feature flag keys.
- Invitation status and duplicate invitation policy.
- Existing user role migration strategy.

No conflicting RBAC schemas or seed records will
be introduced until these decisions are finalized.

## 7. Implementation Plan

Phase 1:
- Review existing database architecture.
- Review model registration utilities.
- Verify baseline tests.
- Prepare architecture documentation.

Phase 2:
- Implement confirmed RBAC schemas.
- Add database indexes.

Phase 3:
- Register models on tenant-specific connections.

Phase 4:
- Implement idempotent default role seeding.

Phase 5:
- Implement schema validation and reference integrity.

Phase 6:
- Verify actual tenant database isolation.

Phase 7:
- Coordinate backend, authentication and frontend
  integration.

Phase 8:
- Execute final database tests.
- Prepare documentation and test report.

## 8. Current Status

The existing database foundation has been reviewed
and the executed baseline tests have passed.

RBAC model implementation is pending confirmation
of the final database and permission contract.
