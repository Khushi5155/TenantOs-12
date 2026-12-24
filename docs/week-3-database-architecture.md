# TenantOS — Week 3 RBAC Database Architecture

| Item | Details |
|---|---|
| Developer | Shyam Jadav |
| Role | Member 2 — Database Developer |
| Assignment period | 19–25 December 2026 |
| Review snapshot | 23 December 2026 |
| Branch | `feature/database-setup` |
| Verified source baseline | `fef542a`; database test commits `92a2558`, `8cc6ec8` |
| Stack | Node.js, Mongoose, MongoDB Atlas |

## 1. Architecture review and final decisions

TenantOS retains the Week 2 database-per-tenant design. The master database stores the tenant registry; application data remains in each tenant database. No separate global RBAC database or duplicate User collection was introduced.

```mermaid
flowchart TD
    A[API request] --> B[Server-side tenant resolution]
    B --> C[(tenantos_master: tenant registry)]
    B --> D[Existing tenant connection manager]
    D --> E[(tenantos_acme)]
    D --> F[(tenantos_globex)]
    E --> G[users / roles / invitations / feature_flags / auditlogs]
    F --> H[users / roles / invitations / feature_flags / auditlogs]
```

The team finalized a single-role RBAC contract: `User.roleId` references a tenant-local Role; `Role.permissions` contains approved dot-notation permission keys. Separate Permission, UserRole and RolePermission collections are not required. The legacy static `User.role` is retained for backward compatibility. An invalid non-null role reference must not authorize access through the legacy fallback.

## 2. Existing infrastructure and model inventory

| File or utility | Responsibility |
|---|---|
| `models/Tenant.js` | Master tenant registry |
| `config/database.js` | Master database connection |
| `config/tenantConnectionManager.js` | Tenant connection acquisition, pooling, caching and cleanup |
| `utils/tenantContext.js` | Validate resolved tenant, authenticated tenant identity (when present), connection readiness and database name |
| `utils/tenantModels.js` | Register and retrieve User, Role, Invitation and FeatureFlag; validate same-tenant active role references |
| `utils/rbacModels.js` | Extend existing tenant model registration with AuditLog |
| `utils/gracefulShutdown.js` | Connection shutdown handling |
| `utils/tenantTransaction.js` | Tenant transaction execution with fallback for unsupported transactions |

The existing manager exposes `getTenantConnection`, `getTenantConnectionState`, `closeTenantConnection` and `closeAllTenantConnections`. `getTenantModel(req, modelName, schema)` reuses a model registered on the resolved connection. Tenant models are not registered on the default master connection. Database names and connections are resolved server-side, not accepted from frontend payloads.

## 3. Collection design and indexes

| Collection | Fields and constraints | Indexes |
|---|---|---|
| `roles` | name, slug, description, permissions, isSystem, isDefault, status, createdBy, updatedBy, timestamps. Permissions validated against the catalogue. | Unique slug; unique case-insensitive name (English collation, strength 2). |
| `users` | Existing authentication fields preserved; nullable ObjectId `roleId` references Role; legacy role and status retained. Password hash excluded by default. | Tenant-local unique email; roleId index declared. |
| `invitations` | Normalized email, roleId, SHA-256 tokenHash, status, expiresAt, invitedBy, acceptedAt, timestamps. | Unique tokenHash; email/status; status/expiresAt; roleId; named partial unique email for pending invitations. |
| `feature_flags` | Approved key, name, description, strict Boolean enabled, updatedBy, timestamps. | Unique key. |
| `auditlogs` | actorId, action, targetType, targetId, structured details, createdAt. Strict fields and application-level mutation guards. | createdAt; actorId/createdAt; action/createdAt; targetType/targetId/createdAt (declared). |

The physical role and invitation indexes and feature-key uniqueness were verified in both development databases. Both invitation collections retain seven physical indexes, including an older nonunique email index and the implicit `_id` index. Other declared indexes are not claimed to have been independently inspected in the final run. No TTL index was introduced for invitation history. The legacy `featureflags` collection was observed empty and left untouched; `feature_flags` is canonical.

## 4. Final permission contract

| Module | Approved keys |
|---|---|
| Dashboard | dashboard.view |
| Users | users.view, users.invite, users.update, users.remove |
| Roles | roles.view, roles.create, roles.update, roles.delete, roles.assign |
| Projects | projects.view, projects.create, projects.update, projects.delete |
| Billing | billing.view, billing.manage |
| Settings | settings.view, settings.update |
| Features | features.view, features.manage |

| Default role | Permission mapping |
|---|---|
| Admin (20) | All approved keys |
| Manager (6) | dashboard.view, users.view, projects.view, projects.create, projects.update, settings.view |
| Viewer (3) | dashboard.view, projects.view, users.view |

The centralized catalogue rejects unknown, wildcard, malformed and duplicate permission keys. Custom roles are tenant-specific. The permission engine and Express middleware are owned by Member 1; database integration reuses their implementation rather than duplicating it.

## 5. Feature flags

| Key | Seeded default |
|---|---|
| custom_roles | true |
| user_invitations | true |
| project_workspace | true |
| usage_analytics | false |
| metered_billing | false |

Feature configuration is independent per tenant. Feature availability does not replace permission checks. The final service validates approved keys and strict Boolean payloads.

## 6. Seeding and controlled migration

`services/defaultRolePermissions.js` provides canonical insert-only default-role seeding; `services/roleSeed.service.js` adapts the existing interface for live tenant initialization. `scripts/seedTenantRoles.js` exercises the service. Repeated seeding preserves existing IDs, permission customizations and custom roles. Explicit migration, not routine seeding, reconciles approved default permissions.

The development migration used `previewRBACMigration.js` and `migrateRBAC.js` (read-only by default, explicit `--apply` for writes). The reported applied migration updated six existing default-role records, assigned two existing users to their respective tenant role IDs and initialized ten feature flags. Per-tenant transactions, preflight checks and post-write verification were used; a repeat preview reported zero required writes. No existing default-role IDs were recreated and no tenant RBAC migration writes targeted master. `ensureInvitationIndexes.js` added the named pending-email unique index in both tenants without dropping existing indexes. `inspectRBACState.js` and `inspectInvitationIndexes.js` verify the persistent configuration.

Final inspection on 23 December: each tenant had three active default roles, one user with a roleId, zero users without roleId, five feature flags and zero invitations following cleanup. Role and feature configurations matched the approved baseline.

## 7. Integrity and integration

- `assertRoleBelongsToTenant` resolves only active roles from the current tenant and rejects malformed, missing, inactive and foreign references. Mongoose ObjectId references alone are not foreign-key constraints.
- Role services reject system-role modification/deletion and deletion of roles assigned to users or pending invitations. Permission authority is enforced by the backend.
- User-role assignment rejects self-role changes and implements last-active-admin protection. The current implementation uses a process-local lock; multi-process concurrency is not established by the tests.
- Invitation services store only token hashes, enforce pending/accepted/expired/revoked states and check expiration and role references. The partial unique index permits reinvitation after a prior invitation leaves pending status. Acceptance uses conditional updates and a tenant transaction when available.
- Audit service derives actor identity from verified request context or the internal acceptance flow, allowlists details and creates tenant-local records. The schema rejects common update, replace and delete operations. This is application-level protection, not a claim of immutable storage against database administrators or native driver access.
- Feature services write to the resolved tenant connection and record audit events. Frontend consumes backend API data only; no direct MongoDB connection.

## 8. Test evidence and delivery

The historical Week 2 baseline was 110/110 checks. The latest 23 December run is reported separately in [Week 3 RBAC database test report](RBAC_Database_Test_Report_Member2_Week3.md): 223/224 checks passed, including all 130 dedicated schema/live database checks. The backend regression includes mocked integration tests and one known production-domain configuration failure. The live suites verify model binding, seeding, invitation constraints, role references, feature flags, audit isolation, connection lifecycle and generic database isolation. Temporary records were cleaned up; the feature mutation test deliberately aborted its transaction.

## 9. Open limitations and handoff

- Backend production hardening test at `testWeek1Backend.js:454` fails because localhost is included in configured production tenant domains in the tested environment. Coordinate the configuration fix with Member 1; do not report a fully green regression.
- Live login and `/me` using actual tenant credentials after migration remain unverified in the supplied final evidence; Member 4 should confirm. Mocked authentication integration passed.
- Live user assignment and invitation acceptance end-to-end, live duplicate role name/slug insertion and role updates, and RBAC-specific model binding across reconnect were not separately demonstrated by the final logs. Generic lifecycle and isolation checks and relevant mocked checks passed; see the test report for scope.
- The audit service and model do not establish database-level append-only privileges; document-level mutation paths, bulk writes and nested changes require additional coverage. Test-only native-driver cleanup was restricted to tagged fixtures.
- Transactions may fall back to non-transactional execution; concurrent role deletion/assignment and multi-process last-admin protection require further review. Invitation email delivery is not implemented by the current backend.
- Final PR submission and review are pending at the time of this document. Keep the existing `feature/database-setup` branch and coordinate with Member 1 and Member 4; never commit credentials.
