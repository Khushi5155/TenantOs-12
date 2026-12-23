# Week 3 - Member 4 Authentication & RBAC Integration Review

**Date:** 18 December 2026  
**Role:** Authentication & Integration Developer  
**Branch:** feature/auth-integration

## 1. Objective

Review the existing Week 2 authentication implementation and identify
the integration work required for Week 3 dynamic Role-Based Access
Control (RBAC).

The existing authentication system will be preserved. Dynamic RBAC
will be integrated using the finalized database models and middleware
contracts provided by the responsible team members.

## 2. Existing Backend Architecture

### Tenant Resolution
- Middleware: `server/src/middleware/tenantResolver.js`
- Resolves tenant hostname and subdomain.
- Looks up the tenant through the tenant service.
- Rejects unknown and inactive tenants.
- Attaches the resolved tenant to `req.tenant`.

### JWT Authentication
- Middleware: `server/src/middleware/authMiddleware.js`
- Reads the Bearer token from the Authorization header.
- Verifies the JWT.
- Checks the token subject and tenant ID.
- Rejects requests when the token tenant does not match the resolved tenant.
- Attaches user ID, tenant ID and role to `req.user`.

### Tenant Database Context
- Middleware: `server/src/middleware/tenantDatabase.js`
- Obtains a tenant-specific Mongoose connection.
- Attaches the connection to `req.tenantConnection`.
- Requires a trusted tenant context from tenant resolution.

Observation: The middleware exists but is not currently included in
the authentication routes.

### Login Controller
- File: `server/src/controllers/auth.controller.js`
- Validates email and password.
- Resolves users from the tenant-specific database in normal operation.
- Uses test fixtures in test mode.
- Rejects invalid credentials and inactive users.
- Generates an access token after successful authentication.

### Current User API
- Route: `GET /api/auth/me`
- Uses tenant resolution and JWT authentication.
- Currently returns user ID, tenant ID and role from the JWT.
- Does not fetch the current user or current role from the tenant database.
- Does not return a dynamically resolved permissions list.

### User Model
- File: `server/src/models/User.js`
- Contains name, email, passwordHash, static role and status.
- Password hash is excluded from normal query results.
- Email has a unique index within the tenant database.
- Static role currently supports admin, manager and viewer.

## 3. JWT Review

The current access token includes:
- Subject (`sub`) for user identity.
- `tenantId` for tenant identity.
- `role` as a current static role claim.
- Issuer `tenantos`.
- Expiration configured through environment settings.
- HS256 signing algorithm.

The verifier currently checks the issuer and signing algorithm.
Audience validation is not currently configured.

Week 3 integration should preserve user and tenant identity while
moving authorization decisions to current tenant database records.
Mutable roles and permissions must not be trusted from JWT claims.

## 4. Frontend Review

Existing frontend files include:
- `client/src/context/TenantContext.jsx`
- `client/src/hooks/useTenant.js`
- `client/src/pages/Login.jsx`
- `client/src/pages/Dashboard.jsx`
- `client/src/App.jsx`

TenantContext currently resolves and stores tenant information.

The current App routes render Dashboard for dashboard, users, roles,
projects, billing and settings paths.

No dedicated AuthContext or ProtectedRoute component was found in
the inspected frontend source tree.

Frontend authentication state, protected navigation and permission-aware
UI integration remain pending review and implementation.

## 5. Week 3 Integration Gaps

1. Integrate tenant database context into the appropriate protected
   authentication flow.
2. Fetch the current user from the resolved tenant database during
   `/api/auth/me`.
3. Resolve current UserRole and RolePermission mappings.
4. Return the user's current role and effective permissions.
5. Reject missing, invalid or inactive user/role assignments according
   to the finalized team contracts.
6. Validate JWT audience in addition to signature, expiry and issuer.
7. Integrate Member 1's existing permission middleware instead of
   creating a duplicate.
8. Add frontend authentication state and protected routes.
9. Synchronize frontend role and permission state after `/me` checks
   and role changes.

## 6. Team Dependencies

### Member 1
- Final permission middleware interface.
- Expected middleware usage and error response contract.
- Invitation API and integration contract.

### Member 2
- Final Role and Permission schemas.
- UserRole and RolePermission schemas.
- Invitation schema.
- Tenant-specific model registration details.
- Idempotent seed script and tenant isolation test results.

### Member 3
- Role Management frontend integration contract.
- Expected role and permission data format.

## 7. Integration Principles

- Preserve the existing Week 2 login implementation.
- Keep all user and RBAC queries tenant-specific.
- Do not trust frontend roles or permissions.
- Do not use JWT role or permission claims as the authorization source.
- Do not duplicate Member 1 middleware or Member 2 database models.
- Never expose password hashes or internal database connection details.
- Enforce authorization on the backend even when frontend controls are hidden.

## 8. Current Status

**Completed:** Initial review of existing backend authentication,
tenant resolution, tenant database middleware, User model, JWT utility
and frontend routing/context.

**Pending:** Final database model interfaces, permission middleware
contract, dynamic `/me` integration, invitation integration,
frontend authentication synchronization and RBAC security tests.

Dynamic RBAC is not yet implemented in this review. It will be
integrated after the team-owned interfaces are finalized.
