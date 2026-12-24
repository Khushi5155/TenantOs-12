# TenantOS — Week 3 Phase 6: Secure RBAC Management APIs

All RBAC endpoints execute exclusively within the tenant resolved by `tenantResolver`, using `req.tenantConnection` via `utils/tenantModels.js` (`getTenantModel()`).

---

## 1. Endpoint Overview

### Role Management (`/api/roles`)
| Method | Path | Middleware / Permission |
|---|---|---|
| `GET` | `/api/roles` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.view")` |
| `GET` | `/api/roles/:id` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.view")` |
| `POST` | `/api/roles` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.create")` *(requires `custom_roles` feature)* |
| `PATCH` | `/api/roles/:id` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.update")` *(requires `custom_roles` feature)* |
| `DELETE` | `/api/roles/:id` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.delete")` *(requires `custom_roles` feature)* |

### User Invitations (`/api/invitations`)
| Method | Path | Middleware / Permission |
|---|---|---|
| `GET` | `/api/invitations` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.view")` |
| `POST` | `/api/invitations` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.invite")` *(requires `user_invitations` feature)* |
| `POST` | `/api/invitations/accept` | `tenantResolver -> acceptRateLimiter -> tenantDatabase` *(public token acceptance; no JWT)* |
| `DELETE` | `/api/invitations/:id` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.invite")` *(requires `user_invitations` feature)* |

### User Management & Role Assignment (`/api/users`)
| Method | Path | Middleware / Permission |
|---|---|---|
| `GET` | `/api/users` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.view")` |
| `GET` | `/api/users/:id/role` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("users.view")` |
| `PATCH` | `/api/users/:id/role` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.assign")` |

### Permission Catalogue (`/api/permissions`)
| Method | Path | Middleware / Permission |
|---|---|---|
| `GET` | `/api/permissions` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("roles.view")` |

### Feature Flags (`/api/features`)
| Method | Path | Middleware / Permission |
|---|---|---|
| `GET` | `/api/features` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("features.view")` |
| `PATCH` | `/api/features/:key` | `tenantResolver -> authMiddleware -> tenantDatabase -> requirePermission("features.manage")` |

---

## 2. Request & Response Examples

### Create Custom Role (`POST /api/roles`)
**Request:**
```json
{
  "name": "Project Auditor",
  "description": "Read-only projects",
  "permissions": ["dashboard.view", "projects.view"]
}
```
**Response (`201`):**
```json
{
  "success": true,
  "message": "Role created successfully",
  "data": {
    "role": {
      "id": "...",
      "name": "Project Auditor",
      "slug": "project-auditor",
      "description": "Read-only projects",
      "permissions": ["dashboard.view", "projects.view"],
      "isSystem": false,
      "isDefault": false,
      "status": "active"
    }
  }
}
```

### List Tenant Users (`GET /api/users`)
Query params: `?page=1&limit=20&search=<optional>&status=<active|inactive>` (`page` bounded 1–10000, `limit` bounded 1–100, strict scalar decimal integers via `parsePagination()`).

**Response (`200`):**
```json
{
  "success": true,
  "message": "Users retrieved successfully",
  "data": {
    "users": [
      {
        "id": "...",
        "name": "Acme Admin",
        "email": "admin@acme.com",
        "status": "active",
        "roleId": "...",
        "roleName": "Admin",
        "roleSlug": "admin",
        "roleStatus": "active",
        "legacyRole": "admin",
        "createdAt": "...",
        "updatedAt": "..."
      }
    ],
    "pagination": {
      "total": 1,
      "page": 1,
      "limit": 20,
      "totalPages": 1
    }
  }
}
```

### Get Permission Catalogue (`GET /api/permissions`)
**Response (`200`):**
```json
{
  "success": true,
  "message": "Permissions retrieved successfully",
  "data": {
    "permissions": [
      { "key": "dashboard.view", "module": "Dashboard", "description": "View workspace dashboard" }
    ],
    "keys": ["dashboard.view", "users.view", "..."]
  }
}
```

### Create Invitation (`POST /api/invitations`)
**Request:**
```json
{
  "email": "newmember@acme.com",
  "roleId": "675b...",
  "expiresInHours": 72
}
```
**Response (`201`):**
```json
{
  "success": true,
  "message": "Invitation created successfully",
  "data": {
    "invitation": {
      "id": "...",
      "email": "newmember@acme.com",
      "roleId": "675b...",
      "status": "pending",
      "expiresAt": "2026-12-25T...",
      "invitedBy": "...",
      "acceptedAt": null
    },
    "manualShare": {
      "enabled": true,
      "deliveryMethod": "manual_link",
      "token": "<one-time-64-char-hex-token>",
      "acceptPath": "/invitations/accept?token=...&email=newmember%40acme.com",
      "invitationUrl": "http://acme.localhost:5173/invitations/accept?token=...&email=newmember%40acme.com",
      "expiresAt": "2026-12-25T...",
      "singleUseNotice": "Email delivery is not configured. Copy and share this invitation link securely with the invitee; it will not be shown again."
    },
    "emailDelivery": {
      "sent": false,
      "implemented": false,
      "status": "NOT_IMPLEMENTED",
      "message": "Invitation persisted in tenant database; email delivery service is not implemented. Share the one-time invitation link manually."
    }
  }
}
```

### Accept Invitation (`POST /api/invitations/accept`)
**Request:**
```json
{
  "token": "<raw-64-char-hex-token>",
  "email": "newmember@acme.com",
  "name": "New Member",
  "password": "StrongPassword123!"
}
```
**Response (`201`):**
```json
{
  "success": true,
  "message": "Invitation accepted successfully",
  "data": {
    "user": {
      "id": "...",
      "name": "New Member",
      "email": "newmember@acme.com",
      "roleId": "675b...",
      "role": "viewer",
      "status": "active"
    },
    "invitation": {
      "id": "...",
      "email": "newmember@acme.com",
      "roleId": "675b...",
      "status": "accepted",
      "acceptedAt": "2026-12-24T..."
    }
  }
}
```
*(Never exposes `passwordHash` or `tokenHash`.)*

### Assign User Role (`PATCH /api/users/:id/role`)
**Request:**
```json
{
  "roleId": "675b..."
}
```
**Response (`200`):** returns updated `{ user, role }`.

### Update Feature Flag (`PATCH /api/features/:key`)
**Request:**
```json
{
  "enabled": false
}
```
**Response (`200`):** returns updated `{ feature: { key, name, description, enabled, updatedBy, updatedAt } }`.

---

## 3. Security Controls

### Role Authority (`server/src/services/rbacAuthority.service.js`)
- Loads the actor's **current** active `User` and `Role` from `req.tenantConnection` (ignoring JWT `role` claims and request body overrides).
- Rejects creating/updating roles, inviting users, or assigning roles whose permissions exceed the actor's own active permission set (`403 INSUFFICIENT_PERMISSION_AUTHORITY`).
- Blocks modifying or deleting system roles (`admin`, `manager`, `viewer`) (`403 SYSTEM_ROLE_PROTECTED`) and prevents deleting roles assigned to users or pending invitations (`409 ROLE_IN_USE`).

### Invitation Token Lifecycle & Delivery Status
- `POST /api/invitations` generates `crypto.randomBytes(32).toString("hex")`, hashes via SHA-256 (`hashInvitationToken`), and stores **only** `tokenHash` (`select: false`).
- **Delivery Mechanism (Explicit Manual Sharing):** Outbound SMTP/email delivery is not implemented (`emailDelivery.sent: false`, `status: "NOT_IMPLEMENTED"`). Instead, `POST /api/invitations` returns a one-time `manualShare` object (`token`, `acceptPath`, and `invitationUrl` when a valid `Origin` header is present) to the authorized inviter once at creation time. Raw tokens and hashes are **never** stored in MongoDB, **never** returned by `GET /api/invitations`, `POST /api/invitations/accept`, or `DELETE /api/invitations/:id`, and **never** written to `AuditLog` entries.
- `POST /api/invitations/accept` validates email match (`403 INVITATION_EMAIL_MISMATCH`), verifies expiry, status, and active role, executes inside `runWithTenantTransaction()` with atomic conditional `Invitation.findOneAndUpdate({ _id, tokenHash, status: "pending", expiresAt: { $gt: now } })` so concurrent requests cannot reuse a token, and creates the user via existing `User` schema + `hashPassword` (`bcrypt`).

### User Role Assignment & Last Admin Protection
- Blocks self-role changes/self-invitations (`403 SELF_ROLE_CHANGE_FORBIDDEN`).
- Verifies target role is active inside `req.tenantConnection` (`404 ROLE_NOT_FOUND` on cross-tenant IDs).
- **Last Active Admin Protection:** Serializes active Admin demotions with a per-tenant async lock + optional Mongoose transaction, counting active Admins (`roleId` matching system `admin` or legacy `role === "admin"`) and rejecting demotion of the last active Admin with `409 LAST_ADMIN_PROTECTED`.
- Keeps legacy `User.role` enum (`admin`, `manager`, `viewer`) compatible (`viewer` stored as legacy slug for custom roles while `roleId` points to the authoritative custom `Role`).

### Feature Flag Enforcement
- Validates feature keys strictly against `server/src/constants/features.js` (`400 INVALID_FEATURE_KEY`) and enforces strict boolean values (`400 VALIDATION_ERROR`).
- Missing flags default to `enabled: false` and `requirePermission` blocks disabled features on protected routes (`403 FEATURE_DISABLED`).

---

## 4. Error Responses
Standardized `{ success: false, code, message }` JSON responses via `errorHandler.js`:
- `400`: `VALIDATION_ERROR`, `INVALID_PERMISSION`, `INVALID_ROLE_REFERENCE`, `INVALID_USER_REFERENCE`, `INVALID_FEATURE_KEY`, `INVITATION_INVALID_TOKEN`, `INVITATION_EXPIRED`
- `401`: `UNAUTHORIZED`, `AUTH_TOKEN_MISSING`, `INVALID_TOKEN`
- `403`: `FORBIDDEN`, `FEATURE_DISABLED`, `SYSTEM_ROLE_PROTECTED`, `INSUFFICIENT_PERMISSION_AUTHORITY`, `SELF_ROLE_CHANGE_FORBIDDEN`, `INVITATION_EMAIL_MISMATCH`, `TENANT_MISMATCH`
- `404`: `ROLE_NOT_FOUND`, `TARGET_USER_NOT_FOUND`, `INVITATION_NOT_FOUND`
- `409`: `ROLE_ALREADY_EXISTS`, `ROLE_IN_USE`, `LAST_ADMIN_PROTECTED`, `USER_ALREADY_EXISTS`, `INVITATION_ALREADY_EXISTS`, `INVITATION_ALREADY_ACCEPTED`, `INVITATION_REVOKED`
- `503`: `TENANT_DATABASE_UNAVAILABLE`, `TENANT_DATABASE_TIMEOUT`

---

## 5. Testing Commands

```bash
cd server
npm run test:roles
npm run test:invitations
npm run test:user-roles
npm run test:features
npm run test:security-fixes
npm run test:phase8
npm run test:rbac
npm test
```

All API integration suites run deterministic Express HTTP integration tests using mocked Mongoose tenant connections (`tenantos_acme`, `tenantos_globex`); live MongoDB Atlas CRUD/transaction tests require network access to an Atlas replica set.
