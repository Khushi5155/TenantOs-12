# TenantOS — Centralized Permission Catalogue & Default Role-Permission Mapping

**Phase:** Week 3, Phase 2  
**Location Convention Note:** Stored under repository-wide `docs/permission-catalogue.md` matching all existing TenantOS documentation (`docs/`).  
**Source Modules:**
- `server/src/constants/permissions.js`
- `server/src/constants/defaultRolePermissions.js`
- `server/src/services/defaultRoleSeeder.js`

---

## 1. Purpose

The permission catalogue is the single authoritative, deeply immutable (`Object.freeze`) registry of all supported permissions in TenantOS.

- It contains zero tenant-specific data and lives in backend application code.
- Tenant custom roles can **only** store permission keys validated against this catalogue.
- Wildcard permissions (`"*"`, `"users.*"`) and arbitrary client-supplied strings are forbidden.

---

## 2. Approved Permission Catalogue (20 Keys)

| Module | Permission Key | Description |
|---|---|---|
| **Dashboard** | `dashboard.view` | View workspace dashboard |
| **Users** | `users.view` | View workspace users |
| **Users** | `users.invite` | Invite new users to workspace |
| **Users** | `users.update` | Update workspace user details and status |
| **Users** | `users.remove` | Remove users from workspace |
| **Roles** | `roles.view` | View workspace roles and permissions |
| **Roles** | `roles.create` | Create custom workspace roles |
| **Roles** | `roles.update` | Update role metadata and permissions |
| **Roles** | `roles.delete` | Delete non-system custom roles |
| **Roles** | `roles.assign` | Assign roles to workspace users |
| **Projects** | `projects.view` | View workspace projects |
| **Projects** | `projects.create` | Create workspace projects |
| **Projects** | `projects.update` | Update workspace projects |
| **Projects** | `projects.delete` | Delete workspace projects |
| **Billing** | `billing.view` | View workspace billing and subscription usage |
| **Billing** | `billing.manage` | Manage workspace billing and subscription plans |
| **Settings** | `settings.view` | View workspace settings |
| **Settings** | `settings.update` | Update workspace settings and branding |
| **Features** | `features.view` | View tenant feature flags |
| **Features** | `features.manage` | Manage tenant feature flags |

---

## 3. Default System Role-Permission Mappings

### Admin (`admin`) — 20 / 20 Permissions
Assigned every key in `VALID_PERMISSION_KEYS` explicitly (never via `"*"`):
- `dashboard.view`
- `users.view`, `users.invite`, `users.update`, `users.remove`
- `roles.view`, `roles.create`, `roles.update`, `roles.delete`, `roles.assign`
- `projects.view`, `projects.create`, `projects.update`, `projects.delete`
- `billing.view`, `billing.manage`
- `settings.view`, `settings.update`
- `features.view`, `features.manage`

### Manager (`manager`) — 6 Permissions
- `dashboard.view`
- `users.view`
- `projects.view`, `projects.create`, `projects.update`
- `settings.view`

*(Explicitly excludes `roles.*`, `users.invite`, `users.update`, `users.remove`, `projects.delete`, `billing.*`, `settings.update`, `features.*`.)*

### Viewer (`viewer`) — 3 Permissions
- `dashboard.view`
- `projects.view`
- `users.view`

*(Read-only workspace visibility; zero write, delete, invite, assignment, role-management, or billing permissions.)*

---

## 4. Validation Utilities & Duplicate Policy

Exported from `server/src/constants/permissions.js`:

- `isValidPermission(permission)` — Strict string membership check (`VALID_PERMISSION_SET.has(permission)`). Rejects non-strings, empty strings, whitespace-padded strings (`" dashboard.view "`), uppercase strings, wildcards (`"*"`), and unknown keys without coercion.
- `validatePermissionArray(permissions, { allowEmpty = false, allowDuplicates = false })` — Returns a deeply frozen validation summary `{ valid, error, permissions, invalidKeys, duplicateKeys }`.
  - **Duplicate Policy:** Duplicate permission keys are **rejected by default** (`valid: false`, `duplicateKeys` populated) so ambiguous client payloads fail fast cleanly.
- `assertValidPermissions(permissions, options)` — Throws an HTTP `400` error (`code: "INVALID_PERMISSION"`) on validation failure or returns a frozen copy of valid keys.
- `getPermissionMetadata(key)` — Returns read-only `{ key, module, description }` metadata or `null`.

Default role helpers in `server/src/constants/defaultRolePermissions.js`:
- `isSystemRoleKey(roleKey)`
- `getDefaultRoleDefinition(roleKey)`
- `getDefaultRolePermissions(roleKey)` (returns a fresh copy so callers cannot mutate shared mappings)
- `getDefaultCustomRolePermissions()` (returns frozen `[]` — custom roles never auto-inherit Admin defaults)

---

## 5. How to Safely Add a New Permission

1. Add `{ key: "module.action", module: "Module", description: "..." }` to `RAW_PERMISSION_DEFINITIONS` in `server/src/constants/permissions.js` (lowercase `module.action` format, unique key).
2. Add the matching key constant to `PERMISSIONS` in the same file (boot-time checks fail fast if `PERMISSIONS` and `PERMISSION_CATALOGUE` drift or duplicate keys exist).
3. Update `MANAGER_INITIAL_PERMISSIONS` / `VIEWER_INITIAL_PERMISSIONS` in `server/src/constants/defaultRolePermissions.js` only if default roles should receive the new capability; `admin` automatically derives from `VALID_PERMISSION_KEYS`.
4. Add coverage in `server/src/scripts/testPermissionCatalogue.js` and run `npm run test:permissions`.

---

## 6. Tenant Isolation, Custom Roles & Role Seeding Foundation

- **Custom Roles:** Custom roles are scoped per tenant database (`tenantos_acme`, `tenantos_globex`), must validate submitted `permissions` with `assertValidPermissions()`, and start empty (`getDefaultCustomRolePermissions()`) if not explicitly granted.
- **Role Seeder Foundation (`server/src/services/defaultRoleSeeder.js`):**
  - Accepts a tenant-scoped `Role` model or `(req, roleSchema)` bound through `getTenantModel(req, "Role", roleSchema)`.
  - Rejects `tenantos_master`, unready connections, and tenant DB mismatches (`403 TENANT_DATABASE_MISMATCH`), and returns controlled `501 ROLE_MODEL_NOT_IMPLEMENTED` when called before the `Role` model exists.
  - Seeds only the 3 system roles idempotently (`findOne` before `create`), preserving any tenant-customized role permissions across re-runs.

---

## 7. Security Boundaries & Remaining Phase 3+ Work

Arbitrary permission strings are forbidden because authorization middleware evaluates endpoint access using catalogue keys as capabilities; accepting unvalidated strings would allow injection of wildcard or spoofed permission keys and decouple role storage from audited backend gates.

**Not yet implemented in Phase 2 (planned for subsequent Week 3 phases):**
- Tenant-scoped `Role`, `Invitation`, and `FeatureFlag` Mongoose schemas (`models/`)
- `User.roleId` migration and live DB `rbacContext` / `requirePermission(permissionKey)` middleware
- Role CRUD, user assignment, invitation, and feature flag API routes/controllers
- Anti-escalation enforcement on user role assignment & custom role permission updates (preventing non-admins or constrained roles from granting themselves higher privileges or permissions they do not possess)
