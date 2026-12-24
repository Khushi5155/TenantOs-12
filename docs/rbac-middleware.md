# TenantOS — Express RBAC Middleware (`requirePermission`)

**Phase:** Week 3, Phase 5  
**Middleware:** `server/src/middleware/requirePermission.js`  
**Authorization Engine:** `server/src/services/permission.service.js`

---

## 1. Purpose

`requirePermission(permission, options)` enforces dynamic, database-backed tenant RBAC authorization on Express routes by delegating all user, role, and feature-flag checks to `hasPermission()` in `permission.service.js` and forwarding authorization or infrastructure errors to `errorHandler.js`.

---

## 2. Signature & Middleware Order

```javascript
const { requirePermission } = require("../middleware/requirePermission");

// Signature: requirePermission(permission: string, options?: { featureKey?: string })
```

**Mandatory Route Execution Order:**

```text
tenantResolver
      ->
authMiddleware
      ->
tenantDatabase
      ->
requirePermission(permission)
      ->
controller
```

### Route Integration Examples (Future Protected Module Routes)

```javascript
router.get(
  "/projects",
  tenantResolver,
  authMiddleware,
  tenantDatabase,
  requirePermission("projects.view"),
  projectController.getProjects
);

router.post(
  "/projects",
  tenantResolver,
  authMiddleware,
  tenantDatabase,
  requirePermission("projects.create"),
  projectController.createProject
);
```

**Current Application Routes:** Existing routes (`/api/health`, `/api/tenant/resolve`, `/api/auth/login`, `/api/auth/me`) remain intentionally free of `requirePermission()` because health/resolve/login are public and `/api/auth/me` returns the authenticated active user's own profile.

---

## 3. Permission Validation & Feature Flag Behavior

- **Catalogue Validation:** Requested `permission` must exist in `server/src/constants/permissions.js` (`isValidPermission()`); unknown keys or wildcards reject safely with `500 INVALID_PERMISSION_CONFIGURATION` (`"Internal server error"` externally).
- **Authoritative DB Lookup:** `hasPermission()` queries `User`, `Role`, and `FeatureFlag` exclusively on `req.tenantConnection` via `utils/tenantModels.js` (`getTenantModel()`). JWT `role` claims and frontend-supplied permissions/roles are never used as authorization authority.
- **Fail-Closed Feature Flags:** If `PERMISSION_FEATURE_MAP` (or `options.featureKey`) associates the permission with a feature key, a missing or `enabled !== true` flag in `feature_flags` returns `403 FEATURE_DISABLED`.

---

## 4. Standardized HTTP Responses

All failures delegate through `next(error)` to `server/src/middleware/errorHandler.js`:

- **401 Unauthorized** (missing `req.user` or DB user missing):
  ```json
  {
    "success": false,
    "code": "UNAUTHORIZED",
    "message": "Authentication required"
  }
  ```
- **403 Forbidden** (missing permission, inactive user, missing/inactive/invalid role):
  ```json
  {
    "success": false,
    "code": "FORBIDDEN",
    "message": "You do not have permission to perform this action"
  }
  ```
- **403 Feature Disabled**:
  ```json
  {
    "success": false,
    "code": "FEATURE_DISABLED",
    "message": "This feature is currently unavailable"
  }
  ```
- **Infrastructure / Tenant Context Errors:** Missing tenant context (`400 TENANT_CONTEXT_MISSING`), missing tenant DB (`403 TENANT_DB_CONTEXT_MISSING`), master DB / mismatch (`403 TENANT_DATABASE_MISMATCH`), DB timeout/unavailable (`503`).

---

## 5. Security Safeguards

- Fails closed on missing `req.user`, `req.tenant`, or `req.tenantConnection`.
- Rejects cross-tenant role references and never falls back to `tenantos_master` or `mongoose.model()`.
- Attaches read-only `req.authorization = Object.freeze({ permission, roleId, roleSlug, featureKey })` on success.
- Does not cache permissions, ensuring role permission updates take effect on the very next HTTP request.

---

## 6. Testing Commands

```bash
cd server
npm run test:require-permission
npm run test:permission-engine
npm run test:rbac-models
npm run test:permissions
npm test
```

All automated middleware and engine suites currently use mocked Mongoose tenant connections (`tenantos_acme`, `tenantos_globex`) and real Express HTTP servers (`node --test`).
