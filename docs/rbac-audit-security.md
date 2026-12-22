# TenantOS — Week 3 Phase 7: Tenant-Scoped Audit Logging & RBAC Security

**Models & Helpers:** `server/src/models/AuditLog.js`, `server/src/utils/rbacModels.js`, `server/src/utils/tenantTransaction.js`  
**Service:** `server/src/services/audit.service.js`

---

## 1. AuditLog Schema (`server/src/models/AuditLog.js`, Collection: `auditlogs`)

Extends the existing tenant-scoped `AuditLog` schema with append-only guards and Phase 7 event/detail support:

- `actorId` (`ObjectId`, ref `"User"`, required, `immutable: true`)
- `action` (`String`, enum `AUDIT_ACTIONS`, required, `immutable: true`)
- `targetType` (`String`, enum `["Role", "User", "Invitation", "FeatureFlag"]`, required, `immutable: true`)
- `targetId` (`String`, required, 24-hex ObjectId format, `immutable: true`)
- `details` (`auditDetailsSchema` with `strict: "throw"`, `immutable: true`)
- `createdAt` (`Date`, default `Date.now`, `immutable: true`)

**Indexes:**
- `{ createdAt: -1 }`
- `{ actorId: 1, createdAt: -1 }`
- `{ action: 1, createdAt: -1 }`
- `{ targetType: 1, targetId: 1, createdAt: -1 }`

---

## 2. Audit Service (`server/src/services/audit.service.js`)

```javascript
await recordAudit({
  req,
  actorId, // fallback only for unauthenticated flows like INVITATION_ACCEPTED
  action,
  targetType,
  targetId,
  details,
  session
});
```

- Resolves `AuditLog` strictly via `getAuditLogModel(req)` (`rbacModels.js` → `getTenantModel(req, "AuditLog", AuditLogSchema)` on `req.tenantConnection`).
- Derives `actorId` exclusively from verified `req.user.userId` on all authenticated routes (ignoring client body/header overrides).
- Sanitizes `details` via an explicit whitelist (`ALLOWED_DETAIL_KEYS`) alongside Mongoose `strict: "throw"`, preventing storage of passwords, password hashes, JWTs, raw invitation tokens, `tokenHash`, or database URIs.

---

## 3. Audited RBAC Events

| Operation | Audit Action | Target Type | Recorded Details |
|---|---|---|---|
| Create custom role | `ROLE_CREATED` | `Role` | `roleName`, `roleSlug` |
| Update custom role metadata | `ROLE_UPDATED` | `Role` | `roleName`, `roleSlug` |
| Change custom role permissions | `PERMISSIONS_CHANGED` | `Role` | `previousPermissions`, `newPermissions` |
| Delete custom role | `ROLE_DELETED` | `Role` | `roleName`, `roleSlug` |
| Create user invitation | `USER_INVITED` | `Invitation` | `invitationRoleId`, `invitedEmail` |
| Accept user invitation | `INVITATION_ACCEPTED` | `Invitation` | `invitationRoleId`, `invitedEmail` |
| Revoke user invitation | `INVITATION_REVOKED` | `Invitation` | `invitationRoleId`, `invitedEmail` |
| Assign / change user role | `USER_ROLE_CHANGED` | `User` | `previousRoleId`, `newRoleId` |
| Enable tenant feature flag | `FEATURE_ENABLED` | `FeatureFlag` | `featureKey`, `enabled`, `previousEnabled`, `newEnabled` |
| Disable tenant feature flag | `FEATURE_DISABLED` | `FeatureFlag` | `featureKey`, `enabled`, `previousEnabled`, `newEnabled` |

---

## 4. Append-Only & Fail-Closed Transaction Policy

- **Append-Only:** Schema `pre` hooks block `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `deleteOne`, `deleteMany`, and `findOneAndDelete` (`403 AUDIT_LOG_IMMUTABLE`). No HTTP update/delete audit endpoints exist.
- **Transactions (`server/src/utils/tenantTransaction.js`):** On replica-set/Atlas connections, business writes and `recordAudit` share one `session` inside `session.withTransaction(...)` so any audit failure aborts the entire operation. On non-transactional/mocked connections, explicit compensating rollbacks undo business writes if `recordAudit` fails (fail-closed).

---

## 5. Verification Commands & Limitations

```bash
cd server
npm run test:audit
npm test
```

- Automated tests in `testAuditLogging.js` use mocked Mongoose tenant connections (`tenantos_acme`, `tenantos_globex`) and real Express HTTP routes.
- Live MongoDB Atlas multi-document transaction commits/aborts require running against an Atlas replica set.
