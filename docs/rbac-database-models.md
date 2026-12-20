# TenantOS — Week 3 Phase 3: RBAC Database Models & Tenant-Specific Model Integration

**Documentation Location Note:** Placed in repository-wide `docs/rbac-database-models.md` consistent with existing documentation (`docs/`).  
**Related Files:**
- `server/src/models/Role.js`
- `server/src/models/User.js`
- `server/src/models/Invitation.js`
- `server/src/models/FeatureFlag.js`
- `server/src/constants/features.js`
- `server/src/utils/tenantContext.js`
- `server/src/utils/tenantModels.js`
- `server/src/services/defaultRolePermissions.js`

---

## 1. Role Schema (`server/src/models/Role.js`, Collection: `roles`)

| Field | Type | Validation / Rules |
|---|---|---|
| `name` | `String` | Required, trimmed, 2–64 chars, unique per tenant DB |
| `slug` | `String` | Required, lowercase, trimmed, `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, auto-normalized from `name` if omitted, unique per tenant DB |
| `description` | `String` | Optional, trimmed, max 256 chars, default `""` |
| `permissions` | `[String]` | Required, non-empty, no duplicates, every key verified against `constants/permissions.js` (wildcards rejected) |
| `isSystem` | `Boolean` | Default `false`, required; custom roles (`isSystem: false`) cannot use reserved system names/slugs (`admin`, `manager`, `viewer`), and only system keys may set `isSystem: true` |
| `isDefault` | `Boolean` | Default `false`, required |
| `status` | `String` | Enum `["active", "inactive"]`, default `"active"` |
| `createdBy` | `ObjectId` | Optional ref `"User"`, default `null` |
| `updatedBy` | `ObjectId` | Optional ref `"User"`, default `null` |
| `createdAt` / `updatedAt` | `Date` | Mongoose `timestamps: true` |

**Indexes:**
- `{ name: 1 }` (`unique: true`)
- `{ slug: 1 }` (`unique: true`)

---

## 2. User `roleId` Integration (`server/src/models/User.js`, Collection: `users`)

- Added optional `roleId: { type: mongoose.Schema.Types.ObjectId, ref: "Role", default: null }` with index `{ roleId: 1 }`.
- Preserved all existing fields (`name`, `email`, `passwordHash` (`select: false`), `role` (`admin` / `manager` / `viewer`), `status`, timestamps) so Week 2 persistent authentication and admin seeding remain 100% compatible without breaking existing user records.
- Same-tenant role reference validation helper `assertRoleBelongsToTenant(req, roleId)` in `server/src/utils/tenantModels.js` enforces valid `ObjectId` and checks `Role` inside `req.tenantConnection` only.

---

## 3. Invitation Schema (`server/src/models/Invitation.js`, Collection: `invitations`)

| Field | Type | Validation / Rules |
|---|---|---|
| `email` | `String` | Required, lowercase, trimmed, max 254 chars, email regex |
| `roleId` | `ObjectId` | Required, ref `"Role"` |
| `tokenHash` | `String` | Required, `select: false`, strict 64-char SHA-256 hex digest (`/^[a-f0-9]{64}$/`) |
| `expiresAt` | `Date` | Required |
| `status` | `String` | Enum `["pending", "accepted", "expired", "revoked"]`, default `"pending"` |
| `invitedBy` | `ObjectId` | Required, ref `"User"` |
| `acceptedAt` | `Date` | Default `null` (allowed only when `status === "accepted"`) |
| `createdAt` / `updatedAt` | `Date` | Mongoose `timestamps: true` |

**Token & Lifecycle Security:**
- No raw token field exists on the schema (`InvitationSchema.path("token") === undefined`).
- `tokenHash` uses `select: false` and is stripped in `toJSON` / `toObject` transforms.
- Explicit `isExpired(now)` checks `status === "expired"` or `expiresAt <= now` rather than relying on MongoDB TTL background deletion.
- Terminal states (`accepted`, `expired`, `revoked`) cannot transition back (`canTransitionInvitationStatus`), preventing replay / second acceptance. Future Phase 4+ acceptance services must execute atomic updates (`findOneAndUpdate({ _id, status: "pending", expiresAt: { $gt: now } }, ...)`).

**Indexes:**
- `{ tokenHash: 1 }` (`unique: true`)
- `{ email: 1 }`
- `{ status: 1, expiresAt: 1 }`
- `{ email: 1 }` (`unique: true`, `partialFilterExpression: { status: "pending" }`)

---

## 4. Feature Flag Catalogue & Schema (`server/src/constants/features.js`, `server/src/models/FeatureFlag.js`)

**Approved Minimal Catalogue (`constants/features.js`):**
- `custom_roles`, `user_invitations`, `project_workspace`, `usage_analytics`, `metered_billing`.

**Schema (`collection: "feature_flags"`):**
- `key` (`String`, required, lowercase, validated strictly by `isValidFeatureKey`), `name` (`String`, required, 2–100 chars), `description` (`String`, max 300), `enabled` (`Boolean`, default `false`, strict type enforcement rejecting non-boolean strings/numbers), `updatedBy` (`ObjectId` ref `"User"`), timestamps.
- **Index:** `{ key: 1 }` (`unique: true`).
- **Authorization Rule:** Future feature-gated endpoints must verify **both** RBAC permission and `enabled === true` in the resolved tenant database.

---

## 5. Tenant-Specific Model Registration & Isolation

- All four schemas export `mongoose.Schema` instances only—never `mongoose.model(...)`.
- `server/src/utils/tenantModels.js` exposes `getUserModel(req)`, `getRoleModel(req)`, `getInvitationModel(req)`, `getFeatureFlagModel(req)`, and `getTenantRbacModels(req)`, each delegating to `getTenantModel(req, modelName, schema)` in `server/src/utils/tenantContext.js`.
- `assertTenantDatabaseContext(req)` guarantees:
  - Active, frozen `req.tenant`
  - Valid database name excluding `tenantos_master`
  - Ready tenant connection (`readyState === 1`) matching `req.tenant.databaseName`
  - Authenticated `req.user.tenantId === req.tenant.tenantId` when `req.user` is attached
- Production Note: Do not rely solely on Mongoose runtime `autoIndex` in production; run explicit `syncIndexes()` / `createIndexes()` during tenant provisioning and migrations.

---

## 6. Cross-Member Coordination Status

- **Member 2 (Database Infrastructure):** Reuses `getTenantConnection(tenant)` via `tenantDatabase.js` unchanged (`tenantConnectionManager.js` unmodified). Confirm production index creation timing (`createIndexes` during provisioning) with Member 2.
- **Member 4 (Authentication & Users):** Preserves existing `User.js` fields and `auth.controller.js` login/`/me` behavior. Coordinate with Member 4 in Phase 4+ before relaxing `User.role` enum for custom-role assignments or reading `roleId` during `/login` and `/api/auth/me`.

---

## 7. Verification Commands & Results

- `cd server && npm run test:rbac-models` — RBAC schema validation, index declarations, transition guards, and mocked tenant-isolation verification (`testRBACModels.js`, mocked Mongoose connections).
- `cd server && npm run test:permissions` — Centralized permission catalogue and default role seeder checks (`testPermissionCatalogue.js`, mocked Mongoose connections).
- `cd server && npm test` — Full offline backend regression suite (mocked connections).
- `cd server && npm run test:models` & `npm run test:database-isolation` — Existing live MongoDB Atlas checks (`User` model isolation and cross-tenant DB isolation).
