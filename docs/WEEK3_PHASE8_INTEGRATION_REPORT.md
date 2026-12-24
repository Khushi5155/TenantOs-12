# TenantOS — Week 3 API Completion & Full-Stack Integration Report

**Date:** 24 December 2026
**Branch:** `feature/tenant-resolution` (base commit `d33e4ae`)
**Scope:** Backend API completion (`GET /api/users`, `GET /api/permissions`), invitation manual-sharing workflow, `AuthProvider` refresh race-condition fix, unused demo `FeatureFlagsPage` removal, production `TENANT_BASE_DOMAINS` hardening, transaction/pagination security fixes, and documentation reconciliation.

---

## 1. Completed Implementation

1. **Backend Missing APIs Added (`GET /api/users`, `GET /api/permissions`):**
   - `GET /api/users` ([userRoleRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/userRoleRoutes.js), [userRoleController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/userRoleController.js), [userRole.service.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/services/userRole.service.js)): Requires `users.view`, enforces `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.view")`, queries only `req.tenantConnection`, supports validated `page`, `limit`, `search`, and `status` filters, resolves safe role metadata (`roleId`, `roleName`, `roleSlug`, `roleStatus`), and excludes `passwordHash`.
   - `GET /api/permissions` ([permissionRoutes.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/permissionRoutes.js), [permissionController.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/controllers/permissionController.js), [index.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/routes/index.js)): Requires `roles.view`, enforces the same middleware chain, and serves the read-only 20-key `PERMISSION_CATALOGUE` + `VALID_PERMISSION_KEYS` from [permissions.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/server/src/constants/permissions.js).
2. **Invitation Manual-Sharing Workflow (`invitation.service.js`, `MembersPage.jsx`, `AcceptInvitation.jsx`):**
   - Email provider integration is not implemented (`emailDelivery.sent: false`, `status: "NOT_IMPLEMENTED"`).
   - `POST /api/invitations` returns a one-time `manualShare` object (`token`, `acceptPath`, and validated `invitationUrl`) only to the authorized inviter at creation time, while persisting only SHA-256 `tokenHash` (`select: false`), omitting tokens from `GET /api/invitations` and `AuditLog`, and supporting atomic acceptance (`POST /api/invitations/accept`) + one-click link copying in `MembersPage.jsx`.
3. **`AuthProvider` Permission Refresh Race-Condition Fix (`AuthProvider.jsx`, `authRefresh.js`, `tenantService.js`):**
   - Added generation tracking (`authOperationRef`, `refreshSeqRef`) + `AbortController` (`refreshAbortRef`) in [authRefresh.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/utils/authRefresh.js) and [AuthProvider.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/context/AuthProvider.jsx).
   - Pending `/api/auth/me` requests are aborted on logout, new login, tenant switch, overlapping refresh, or unmount, and late stale responses are ignored without restoring stale users or overwriting newer sessions.
4. **Unused Demo Page Removed & Live Frontend Integrated:**
   - Removed obsolete demo `client/src/pages/FeatureFlagsPage.jsx` and its dead demo CSS rules from [Dashboard.css](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/styles/Dashboard.css).
   - Preserved [FeaturesPage.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/pages/FeaturesPage.jsx) (`/features`), [RolesPage.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/pages/RolesPage.jsx) (`/roles`), [MembersPage.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/pages/MembersPage.jsx) (`/users`), [AcceptInvitation.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/pages/AcceptInvitation.jsx) (`/invitations/accept`), [App.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/App.jsx), [Dashboard.jsx](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/pages/Dashboard.jsx), and [rbacService.js](file:///c:/Users/kkaay/OneDrive/Desktop/TenantOs-12/client/src/services/rbacService.js).
5. **Security & Environment Hardening (`env.js`, `tenantTransaction.js`, `role.validator.js`):**
   - Filtered `localhost` / `*.localhost` from `TENANT_BASE_DOMAINS` in production (`NODE_ENV=production`).
   - Hardened `parsePagination()` to reject non-scalar/malformed query inputs with `400 VALIDATION_ERROR`.
   - Enforced explicit once-only transaction execution in `tenantTransaction.js` with `extractServerTypes()` checks so ambiguous `"Single"` topologies are never silently downgraded to non-transactional execution.

---

## 2. Preserved & Untouched Shared Modules

- `server/src/config/tenantConnectionManager.js` (Member 2): **0 bytes diff**.
- `server/src/utils/token.js` (Member 4): **0 bytes diff** (JWT audience discrepancy documented cleanly in `docs/Project_api&security.md` Section 17).
- `server/src/routes/{role,invitation,user}.routes.js` & matching standalone controllers remain unmounted in `routes/index.js` while their unit suites continue passing under `npm run test:rbac`.

---

## 3. Canonical API Endpoints & Permission Requirements

| Endpoint | Method | Middleware / Permission |
|---|---|---|
| `/api/health` | `GET` | Public (no tenant DB) |
| `/api/tenant/resolve` | `GET` | `tenantResolver` (public) |
| `/api/auth/login` | `POST` | `tenantResolver -> loginRateLimiter -> tenantDatabase` |
| `/api/auth/me` | `GET` | `tenantResolver -> authMiddleware -> tenantDatabase` |
| `/api/roles`, `/api/roles/:id` | `GET` | `requirePermission("roles.view")` |
| `/api/roles` | `POST` | `requirePermission("roles.create")` (`custom_roles` feature) |
| `/api/roles/:id` | `PATCH` / `DELETE` | `requirePermission("roles.update")` / `requirePermission("roles.delete")` (`custom_roles` feature) |
| `/api/permissions` | `GET` | `requirePermission("roles.view")` |
| `/api/users` | `GET` | `requirePermission("users.view")` |
| `/api/users/:id/role` | `GET` / `PATCH` | `requirePermission("users.view")` / `requirePermission("roles.assign")` |
| `/api/invitations` | `GET` | `requirePermission("users.view")` |
| `/api/invitations` | `POST` | `requirePermission("users.invite")` (`user_invitations` feature) |
| `/api/invitations/accept` | `POST` | `tenantResolver -> acceptRateLimiter -> tenantDatabase` (public token verification) |
| `/api/invitations/:id` | `DELETE` | `requirePermission("users.invite")` (`user_invitations` feature) |
| `/api/features`, `/api/features/:key` | `GET` / `PATCH` | `requirePermission("features.view")` / `requirePermission("features.manage")` |

---

## 4. Known Limitations

- **Live Atlas Connectivity:** Offline sandbox blocks remote Atlas DNS/SRV queries; live Atlas DB integration suites require online execution.
- **Outbound Email Delivery:** Not implemented (`emailDelivery.sent: false`, `status: "NOT_IMPLEMENTED"`); handled via documented one-time `manualShare` workflow.
- **Live Browser E2E:** Run `npm run dev` in `server/` and `client/` against live Atlas to verify full interactive flows after these final changes.
