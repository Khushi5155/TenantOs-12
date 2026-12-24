# Document 4: API & Security Specification

**Project Name:** TenantOS – Multi-Tenant B2B SaaS Architecture  
**Domain:** Enterprise SaaS & Identity Management  
**Document Type:** API & Security Specification  
**Document Version:** 1.0  
**Status:** Initial Draft  
**Backend:** Node.js, Express.js  
**Database:** MongoDB, Mongoose  
**Authentication:** JWT  
**Authorization:** Custom Role-Based Access Control (RBAC)  
**API Architecture:** REST API  

---

# 1. Introduction

## 1.1 Purpose

This document defines the API contracts, authentication mechanisms, authorization rules and security requirements of TenantOS.

It explains how the frontend communicates with the backend, how tenants are identified, how users are authenticated and how permissions are enforced.

The primary objective is to ensure that every API request is processed within the correct tenant context and that users cannot access resources beyond their assigned permissions.

## 1.2 Security Objectives

The security architecture must achieve the following objectives:

1. Prevent unauthorized cross-tenant data access.
2. Authenticate users before allowing protected operations.
3. Validate tenant membership for every protected request.
4. Enforce granular RBAC permissions on the backend.
5. Securely manage JWTs and sensitive credentials.
6. Protect APIs against common web application vulnerabilities.
7. Secure Stripe billing and webhook communication.
8. Maintain appropriate security logs and error responses.

---

# 2. API Architecture

TenantOS will follow a REST API architecture.

The React frontend will communicate with the Express backend using HTTP requests and JSON responses.

## 2.1 API Base URL

Production example:

`https://api.tenantos.com/api`

Tenant-specific application example:

`https://company-a.tenantos.com`

The backend will use the incoming hostname to resolve the tenant context.

## 2.2 API Request Lifecycle

Every protected tenant API request must follow this sequence:

1. Receive the HTTP request.
2. Validate the request hostname.
3. Extract the tenant subdomain.
4. Resolve the tenant using the Master Database.
5. Verify that the tenant is active.
6. Retrieve the tenant-specific database connection.
7. Validate the JWT.
8. Verify that the authenticated user belongs to the resolved tenant.
9. Load the user's roles and permissions.
10. Check the permission required by the requested operation.
11. Execute the controller.
12. Return the appropriate response.

## 2.3 Security Middleware Flow

```mermaid
flowchart TD
    A[Incoming API Request]
    B[Hostname Validation]
    C[Tenant Resolution Middleware]
    D[Master DB Lookup]
    E{Tenant Valid and Active?}
    F[Tenant DB Connection]
    G[JWT Authentication]
    H{Token Valid?}
    I[Tenant Membership Validation]
    J{Membership Valid?}
    K[RBAC Permission Check]
    L{Permission Granted?}
    M[Controller Execution]
    N[API Response]
    O[404 Tenant Not Found]
    P[401 Unauthorized]
    Q[403 Forbidden]

    A --> B
    B --> C
    C --> D
    D --> E
    E -->|No| O
    E -->|Yes| F
    F --> G
    G --> H
    H -->|No| P
    H -->|Yes| I
    I --> J
    J -->|No| Q
    J -->|Yes| K
    K --> L
    L -->|No| Q
    L -->|Yes| M
    M --> N
```

**Important:** Public endpoints such as tenant resolution and login do not require an existing authenticated JWT. They must still perform tenant resolution and appropriate validation.

---

# 3. API Design Standards

## 3.1 HTTP Methods

| HTTP Method | Purpose | Example |
|---|---|---|
| GET | Retrieve data | Get tenant users |
| POST | Create a resource or perform an action | Invite a user |
| PUT | Replace or update a resource | Update tenant branding |
| PATCH | Partially update a resource | Change user role |
| DELETE | Delete a resource | Remove a user |

## 3.2 Common API Response Format

Successful API response:

```json
{
  "success": true,
  "message": "Operation completed successfully",
  "data": {
    "id": "resource_001"
  }
}
```

Error API response:

```json
{
  "success": false,
  "message": "Access denied",
  "error": {
    "code": "FORBIDDEN",
    "details": "You do not have permission to perform this action."
  }
}
```

The actual error details returned to clients must not reveal internal database information, stack traces, secrets or sensitive configuration.

## 3.3 Standard HTTP Status Codes

| Status Code | Meaning | Usage |
|---|---|---|
| 200 | OK | Successful retrieval or update |
| 201 | Created | Resource successfully created |
| 204 | No Content | Successful deletion without response body |
| 400 | Bad Request | Invalid input or malformed request |
| 401 | Unauthorized | Missing, invalid or expired authentication |
| 403 | Forbidden | Authenticated user lacks required access |
| 404 | Not Found | Resource or tenant not found |
| 409 | Conflict | Duplicate subdomain or conflicting resource |
| 422 | Unprocessable Entity | Valid JSON but invalid business data |
| 429 | Too Many Requests | Rate limit exceeded |
| 500 | Internal Server Error | Unexpected server error |
| 503 | Service Unavailable | Required service or database unavailable |

---

# 4. API Endpoint Specification

## 4.1 Tenant Management APIs

### API 1: Resolve Tenant

**Endpoint:** `GET /api/tenant/resolve`

**Purpose:** Identify the tenant using the incoming hostname.

**Authentication:** Not required.

**Request Headers:**

```http
Host: company-a.tenantos.com
```

The browser or hosting infrastructure supplies the hostname. In production, the backend must validate the trusted host/proxy configuration before using forwarded-host headers.

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "tenant": {
      "tenantId": "tenant_001",
      "companyName": "Company A",
      "subdomain": "company-a",
      "status": "active"
    }
  }
}
```

**Error Response – 404**

```json
{
  "success": false,
  "error": {
    "code": "TENANT_NOT_FOUND",
    "message": "The requested tenant does not exist."
  }
}
```

**Acceptance Criteria:**

- Correct tenant is identified from the hostname.
- Unknown subdomains are rejected.
- Inactive tenants cannot access protected services.
- Database credentials are never returned.

### API 2: Get Tenant Branding

**Endpoint:** `GET /api/tenant/branding`

**Purpose:** Retrieve branding settings for the current tenant.

**Authentication:** Public tenant configuration may be returned without login if the information is intentionally public.

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "companyName": "Company A",
    "logoUrl": "https://cdn.example.com/company-a-logo.png",
    "primaryColor": "#2563EB",
    "secondaryColor": "#DBEAFE"
  }
}
```

**Acceptance Criteria:**

- The response contains only the current tenant's branding.
- Another tenant's branding cannot be requested through arbitrary tenant identifiers.
- Default branding is used if optional settings are missing.

---

## 4.2 Authentication APIs

### API 3: User Login

**Endpoint:** `POST /api/auth/login`

**Purpose:** Authenticate a user within the resolved tenant.

**Authentication:** Not required.

**Request Body:**

```json
{
  "email": "admin@companya.com",
  "password": "UserPassword123"
}
```

**Success Response – 200**

```json
{
  "success": true,
  "message": "Login successful",
  "data": {
    "user": {
      "id": "user_001",
      "name": "Company A Admin",
      "email": "admin@companya.com",
      "tenantId": "tenant_001",
      "roles": ["Admin"]
    },
    "accessToken": "<JWT_ACCESS_TOKEN>"
  }
}
```

The example uses a JSON access token response for illustration. If the team selects an HttpOnly cookie-based authentication design, the token should instead be delivered through a secure cookie.

**Error Response – 401**

```json
{
  "success": false,
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Invalid email or password."
  }
}
```

**Acceptance Criteria:**

- Valid credentials authenticate the user.
- Invalid credentials are rejected.
- Authentication occurs within the resolved tenant.
- User membership is validated.
- Inactive users cannot log in.
- The response never includes a password or password hash.

### API 4: Get Current User

**Endpoint:** `GET /api/auth/me`

**Purpose:** Retrieve authenticated user information and permissions.

**Authentication:** Required.

**Request Header:**

```http
Authorization: Bearer <JWT_ACCESS_TOKEN>
```

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "user_001",
      "name": "Company A Admin",
      "email": "admin@companya.com",
      "tenantId": "tenant_001",
      "roles": ["Admin"],
      "permissions": [
        "users:view",
        "users:invite",
        "roles:manage",
        "billing:view"
      ]
    }
  }
}
```

**Acceptance Criteria:**

- Only authenticated users can access the endpoint.
- User information belongs to the current tenant.
- Returned permissions reflect the user's current assignments.

---

## 4.3 User Management APIs

All user management APIs require authentication, tenant membership validation and the relevant RBAC permission.

### API 5: Get Tenant Users

**Endpoint:** `GET /api/users`

**Required Permission:** `users:view`

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "users": [
      {
        "id": "user_001",
        "name": "Admin User",
        "email": "admin@companya.com",
        "status": "active"
      },
      {
        "id": "user_002",
        "name": "Manager User",
        "email": "manager@companya.com",
        "status": "active"
      }
    ]
  }
}
```

### API 6: Invite Tenant User

**Endpoint:** `POST /api/users/invite`

**Required Permission:** `users:invite`

**Request Body:**

```json
{
  "email": "newuser@companya.com",
  "roleId": "role_002"
}
```

**Success Response – 201**

```json
{
  "success": true,
  "message": "Invitation created successfully",
  "data": {
    "invitationId": "invite_001",
    "email": "newuser@companya.com",
    "status": "pending"
  }
}
```

### API 7: Assign User Role

**Endpoint:** `PATCH /api/users/:userId/role`

**Required Permission:** `roles:assign`

**Request Body:**

```json
{
  "roleId": "role_002"
}
```

**Success Response – 200**

```json
{
  "success": true,
  "message": "Role assigned successfully"
}
```

**Acceptance Criteria for User APIs:**

- Only authorized users can manage other users.
- User records are retrieved from the current tenant database.
- Role assignments must reference roles belonging to the same tenant.
- Unauthorized role changes are rejected.
- Duplicate invitations are handled safely.

---

## 4.4 RBAC and Role Management APIs

### API 8: Get Roles

**Endpoint:** `GET /api/roles`

**Required Permission:** `roles:view`

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "roles": [
      {
        "id": "role_001",
        "name": "Admin",
        "isSystemRole": true
      },
      {
        "id": "role_002",
        "name": "Manager",
        "isSystemRole": true
      },
      {
        "id": "role_003",
        "name": "Viewer",
        "isSystemRole": true
      }
    ]
  }
}
```

### API 9: Create Custom Role

**Endpoint:** `POST /api/roles`

**Required Permission:** `roles:create`

**Request Body:**

```json
{
  "name": "Billing Manager",
  "description": "Can view and edit billing information",
  "permissions": [
    "billing:view",
    "billing:edit"
  ]
}
```

**Success Response – 201**

```json
{
  "success": true,
  "message": "Custom role created successfully",
  "data": {
    "roleId": "role_004",
    "name": "Billing Manager"
  }
}
```

### API 10: Update Role Permissions

**Endpoint:** `PUT /api/roles/:roleId/permissions`

**Required Permission:** `roles:manage`

**Request Body:**

```json
{
  "permissions": [
    "projects:view",
    "projects:create",
    "billing:view"
  ]
}
```

**Success Response – 200**

```json
{
  "success": true,
  "message": "Role permissions updated successfully"
}
```

### API 11: Delete Custom Role

**Endpoint:** `DELETE /api/roles/:roleId`

**Required Permission:** `roles:delete`

**Success Response:** 204 No Content.

**Acceptance Criteria:**

- Only authorized administrators can create or modify roles.
- Permission identifiers must exist in the tenant's permission registry.
- System-defined roles cannot be deleted through normal custom-role operations.
- Role and permission records must belong to the current tenant.
- Changes to role permissions must take effect in subsequent authorization checks.

---

## 4.5 Billing and Usage APIs

### API 12: Get Tenant Usage

**Endpoint:** `GET /api/usage`

**Required Permission:** `usage:view`

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "tenantId": "tenant_001",
    "totalApiRequests": 12500,
    "billingPeriod": "2026-12",
    "pendingUsage": 300,
    "syncedUsage": 12200
  }
}
```

### API 13: Create Billing Checkout Session

**Endpoint:** `POST /api/billing/checkout`

**Required Permission:** `billing:manage`

**Request Body:**

```json
{
  "priceId": "price_test_001"
}
```

**Success Response – 200**

```json
{
  "success": true,
  "data": {
    "checkoutUrl": "https://checkout.stripe.com/example"
  }
}
```

The server must determine the correct Stripe customer and tenant association. It must not trust a client-supplied Stripe customer ID.

### API 14: Stripe Webhook

**Endpoint:** `POST /api/webhooks/stripe`

**Authentication:** Stripe signature verification, not a user JWT.

**Purpose:** Receive verified billing events from Stripe.

Example events:

- `checkout.session.completed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

**Acceptance Criteria:**

- Stripe webhook signatures are verified.
- Raw request body is available for signature verification.
- Duplicate events are handled idempotently.
- The event is associated with the correct tenant using trusted stored references or verified metadata.
- Invalid webhook requests are rejected.

---

# 5. JWT Authentication Specification

## 5.1 What is JWT?

JWT stands for JSON Web Token.

It is a compact token format used to securely represent claims between a client and a server.

After successful login, the server issues an access token. The frontend sends this token with subsequent protected API requests.

The backend verifies the token before allowing protected operations.

## 5.2 JWT Structure

A JWT contains three parts:

1. Header
2. Payload
3. Signature

Format:

`Header.Payload.Signature`

### Example JWT Payload

```json
{
  "sub": "user_001",
  "tenantId": "tenant_001",
  "iss": "tenantos-api",
  "aud": "tenantos-client",
  "iat": 1796200000,
  "exp": 1796200900,
  "jti": "token_abc123"
}
```

Field descriptions:

| Field | Meaning |
|---|---|
| sub | Authenticated user's ID |
| tenantId | Tenant associated with the token |
| iss | Token issuer |
| aud | Intended token audience |
| iat | Token issue time |
| exp | Token expiry time |
| jti | Unique token identifier |

JWT payloads are encoded, not encrypted. Sensitive information such as passwords, database credentials or private keys must never be stored inside them.

## 5.3 JWT Generation

After successful authentication:

1. Validate user credentials.
2. Confirm the user's tenant membership.
3. Retrieve the user's identity.
4. Generate the JWT with appropriate claims.
5. Sign the token using a secure server-side secret or private key.
6. Return the access token through the selected secure delivery mechanism.

## 5.4 JWT Validation

For every protected request, the backend must:

1. Extract the token from the Authorization header or secure cookie.
2. Verify the cryptographic signature.
3. Validate the expiry time.
4. Validate issuer and audience.
5. Extract the user ID and tenant ID.
6. Compare the token tenant with the resolved request tenant.
7. Verify current tenant membership.
8. Continue to authorization checks.

## 5.5 JWT Security Rules

- Use a strong signing key stored in environment variables or a secret manager.
- Never expose signing secrets to the frontend.
- Use short-lived access tokens.
- Validate issuer, audience, expiry and allowed signing algorithm.
- Do not accept unsigned tokens.
- Do not trust the tenant ID in the JWT without validating tenant membership.
- Rotate signing keys when necessary.
- Consider refresh-token rotation and revocation for longer-lived sessions.
- Use HTTPS in production.

**Recommended initial access-token lifetime:** 15 minutes. The final value should be configurable.

## 5.6 Token Storage

The team must select one token delivery strategy.

**Recommended for a browser application:** Secure, HttpOnly and SameSite cookies.

Advantages:

- JavaScript cannot directly read an HttpOnly cookie.
- Reduces exposure of tokens to certain XSS attacks.
- Cookie security attributes can restrict how tokens are transmitted.

If cookie-based authentication is selected, implement appropriate CSRF protection.

Alternatively, a bearer-token approach can be used, but long-lived tokens must not be stored in insecure browser storage.

---

# 6. Tenant Isolation Security Specification

Tenant isolation is the most critical security requirement of TenantOS.

## 6.1 Tenant Identification

The tenant is identified through the incoming hostname.

Example:

`company-a.tenantos.com`

The backend extracts:

`company-a`

The identifier is checked against the Master Database.

The backend must not select a database merely because the frontend supplied a tenant ID.

## 6.2 Tenant Context

After successful resolution, the backend creates a tenant context.

Example:

```javascript
req.tenant = {
  tenantId: "tenant_001",
  subdomain: "company-a",
  databaseName: "tenant_company_a"
};
```

This is an illustrative request context. Actual implementation should attach a validated tenant database connection rather than allowing arbitrary database selection from request data.

## 6.3 Tenant Database Selection

The backend must:

1. Resolve the tenant from the validated hostname.
2. Retrieve its database configuration from the Master Database.
3. Verify that the tenant is active.
4. Retrieve or create its Mongoose connection.
5. Attach the validated connection to the request context.
6. Execute all tenant-specific database operations through that connection.

## 6.4 Cross-Tenant Access Prevention

Example:

Company A token:

```json
{
  "sub": "user_001",
  "tenantId": "tenant_001"
}
```

Company B request context:

```json
{
  "tenantId": "tenant_002",
  "databaseName": "tenant_company_b"
}
```

Expected result:

The backend rejects the request because the authenticated user's tenant membership does not match the resolved tenant.

**Expected HTTP status:** 403 Forbidden.

## 6.5 Tenant Isolation Rules

1. Every protected tenant API must have a validated tenant context.
2. Tenant database connections must be selected server-side.
3. A user must belong to the currently resolved tenant.
4. JWT tenant claims must be checked against the resolved tenant.
5. Controllers must use the tenant database connection attached to the request.
6. Arbitrary database names supplied by clients must never be accepted.
7. Database connection caches must use trusted tenant identifiers as keys.
8. Failed tenant resolution must stop the request.
9. Cross-tenant resource IDs must not allow access to another tenant's resources.
10. Tenant-specific data must not leak through API responses, error messages or logs.

---

# 7. Role-Based Access Control (RBAC)

## 7.1 Purpose

RBAC controls which operations users can perform inside their tenant workspace.

A user's access is determined by:

- Assigned roles.
- Permissions attached to those roles.
- The resource being accessed.
- The action being performed.
- The tenant context.

## 7.2 RBAC Components

**Subject:** User requesting an operation.

**Action:** Operation being performed, such as view, create, edit or delete.

**Resource:** Object or module being accessed, such as projects, users or billing.

Example:

`Manager → Edit → Project`

The authorization engine checks whether the user has the required `projects:edit` permission.

## 7.3 Permission Naming Convention

Permissions will follow:

`resource:action`

Examples:

- `users:view`
- `users:invite`
- `roles:create`
- `roles:manage`
- `projects:view`
- `projects:create`
- `projects:edit`
- `projects:delete`
- `billing:view`
- `billing:manage`
- `usage:view`

## 7.4 Initial Permission Matrix

| Permission | Admin | Manager | Viewer |
|---|---|---|---|
| dashboard:view | Yes | Yes | Yes |
| users:view | Yes | Yes | No |
| users:invite | Yes | No | No |
| roles:view | Yes | No | No |
| roles:create | Yes | No | No |
| roles:manage | Yes | No | No |
| projects:view | Yes | Yes | Yes |
| projects:create | Yes | Yes | No |
| projects:edit | Yes | Yes | No |
| projects:delete | Yes | No | No |
| billing:view | Yes | No | No |
| billing:manage | Yes | No | No |
| usage:view | Yes | No | No |

This is the initial permission matrix. Tenant administrators may create additional custom roles using supported permissions.

## 7.5 RBAC Authorization Flow

1. Receive an authenticated API request.
2. Identify the user.
3. Retrieve the user's role assignments.
4. Retrieve permissions associated with the roles.
5. Identify the required permission for the endpoint.
6. Compare assigned and required permissions.
7. Allow or deny the operation.

## 7.6 Default-Deny Policy

The system must follow a default-deny approach.

This means:

- If a permission exists, the system checks it.
- If a permission is missing, access is denied.
- If role information cannot be retrieved, access is denied.
- If tenant context is missing, access is denied.
- If permission evaluation fails, access is denied.

The frontend may hide unavailable navigation links, but backend middleware remains the final authority.

---

# 8. Security Middleware Design

The backend will use separate middleware for different security responsibilities.

## 8.1 tenantResolver Middleware

Responsibilities:

- Read and validate the request hostname.
- Extract the tenant subdomain.
- Query the Master Database.
- Check tenant status.
- Attach validated tenant information to the request.

## 8.2 tenantConnection Middleware

Responsibilities:

- Retrieve the tenant's database configuration.
- Find or create the tenant's Mongoose connection.
- Reuse an existing connection when possible.
- Attach the tenant database connection to the request.

## 8.3 authenticate Middleware

Responsibilities:

- Extract the JWT.
- Validate its signature.
- Verify expiry, issuer and audience.
- Attach authenticated user claims to the request.

## 8.4 verifyTenantMembership Middleware

Responsibilities:

- Compare the JWT tenant claim with the resolved tenant.
- Verify the user is an active member of that tenant.
- Reject cross-tenant access attempts.

## 8.5 checkPermission Middleware

Responsibilities:

- Retrieve the user's current roles and permissions.
- Verify the permission required by the route.
- Deny access if permission is missing.
- Allow the request to proceed if authorization succeeds.

---

# 9. Security Implementation Example

The following examples demonstrate the intended middleware pattern. They are illustrative snippets, not complete production-ready implementations.

## 9.1 Tenant Resolution Middleware

```javascript
async function tenantResolver(req, res, next) {
  try {
    const hostname = req.hostname;

    const subdomain = extractTenantSubdomain(hostname);

    if (!subdomain) {
      return res.status(404).json({
        success: false,
        message: "Tenant not found"
      });
    }

    const tenant = await Tenant.findOne({
      subdomain,
      status: "active"
    });

    if (!tenant) {
      return res.status(404).json({
        success: false,
        message: "Tenant not found"
      });
    }

    req.tenant = tenant;

    next();
  } catch (error) {
    next(error);
  }
}
```

The `extractTenantSubdomain` function must validate the allowed domain and correctly handle development hostnames, production hostnames and reserved subdomains.

## 9.2 Authentication Middleware

```javascript
function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required"
      });
    }

    const token = authHeader.split(" ")[1];

    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: "tenantos-api",
      audience: "tenantos-client",
      algorithms: ["HS256"]
    });

    req.user = decoded;

    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token"
    });
  }
}
```

## 9.3 Tenant Membership Validation

```javascript
async function verifyTenantMembership(req, res, next) {
  try {
    if (req.user.tenantId !== req.tenant.tenantId) {
      return res.status(403).json({
        success: false,
        message: "Access denied"
      });
    }

    const user = await req.tenantDb.models.User.findOne({
      _id: req.user.sub,
      status: "active"
    });

    if (!user) {
      return res.status(403).json({
        success: false,
        message: "Access denied"
      });
    }

    req.authenticatedUser = user;

    next();
  } catch (error) {
    next(error);
  }
}
```

This example assumes users are stored inside each tenant database and `req.tenantDb` has already been established.

## 9.4 Permission Middleware

```javascript
function checkPermission(requiredPermission) {
  return async function (req, res, next) {
    try {
      const permissions =
        await getUserPermissions(
          req.tenantDb,
          req.authenticatedUser._id
        );

      if (!permissions.includes(requiredPermission)) {
        return res.status(403).json({
          success: false,
          message: "Insufficient permissions"
        });
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
```

## 9.5 Protected Route Example

```javascript
router.delete(
  "/projects/:projectId",
  tenantResolver,
  tenantConnection,
  authenticate,
  verifyTenantMembership,
  checkPermission("projects:delete"),
  deleteProject
);
```

The actual application should avoid repeatedly resolving the tenant on nested routes if a shared router-level middleware already performs that validation. The important requirement is that every protected request passes through all necessary checks.

---

# 10. API Security Requirements

## 10.1 Input Validation

- Validate all request bodies, query parameters and URL parameters.
- Reject malformed data.
- Validate email formats.
- Validate MongoDB ObjectIds before querying.
- Restrict accepted fields to an explicit allowlist.
- Never pass arbitrary user-controlled MongoDB query objects directly into Mongoose.

## 10.2 Password Security

- Passwords must be hashed using a suitable password-hashing algorithm such as Argon2id or bcrypt.
- Plain-text passwords must never be stored.
- Passwords must never appear in application logs.
- Login endpoints must use rate limiting.
- Authentication errors should avoid revealing whether a particular account exists.

## 10.3 API Protection

- Use HTTPS in production.
- Configure CORS with an explicit origin allowlist.
- Use security headers through appropriate middleware such as Helmet.
- Apply rate limiting to authentication and sensitive endpoints.
- Restrict request body size.
- Validate HTTP methods and content types.
- Use centralized error handling.
- Avoid exposing internal stack traces in production.

## 10.4 Session Security

- Use short-lived access tokens.
- Use secure token storage.
- Implement refresh-token rotation if refresh tokens are supported.
- Revoke or invalidate sessions when required.
- Apply CSRF protection when cookie-based authentication is used.

## 10.5 Database Security

- Store database credentials securely.
- Use least-privilege database accounts.
- Do not expose MongoDB connection strings.
- Validate tenant configuration before selecting a database.
- Apply appropriate network restrictions and database access controls.
- Keep production and development credentials separate.

## 10.6 Logging and Monitoring

Log security-relevant events such as:

- Failed authentication attempts.
- Invalid JWT usage.
- Cross-tenant access attempts.
- Permission-denied operations.
- Tenant resolution failures.
- Database connection errors.
- Stripe webhook verification failures.

Logs must not contain passwords, access tokens, private keys or sensitive payment information.

---

# 11. API Error Handling

The application must return consistent error responses.

| Scenario | HTTP Status | Error Code |
|---|---|---|
| Missing JWT | 401 | AUTH_REQUIRED |
| Invalid JWT | 401 | INVALID_TOKEN |
| Expired JWT | 401 | TOKEN_EXPIRED |
| Unknown tenant | 404 | TENANT_NOT_FOUND |
| Inactive tenant | 403 | TENANT_INACTIVE |
| Tenant mismatch | 403 | TENANT_ACCESS_DENIED |
| Missing permission | 403 | INSUFFICIENT_PERMISSION |
| Invalid request body | 400 | INVALID_REQUEST |
| Duplicate subdomain | 409 | SUBDOMAIN_EXISTS |
| Database unavailable | 503 | DATABASE_UNAVAILABLE |
| Unexpected server error | 500 | INTERNAL_SERVER_ERROR |

The client-facing error message should be clear, but must not expose internal security implementation details.

---

# 12. Security Testing and Validation

Security testing is essential because TenantOS is specifically designed to protect multiple organizations using a shared platform.

## 12.1 Tenant Isolation Tests

| Test ID | Test Scenario | Expected Result |
|---|---|---|
| SEC-001 | Company A accesses its own database | Allowed |
| SEC-002 | Company B accesses its own database | Allowed |
| SEC-003 | Company A token accesses Company B subdomain | Denied |
| SEC-004 | Unknown subdomain sends an API request | Rejected |
| SEC-005 | Inactive tenant sends a protected request | Rejected |
| SEC-006 | Client attempts to supply another database name | Rejected |
| SEC-007 | Missing tenant context reaches a protected controller | Rejected |

## 12.2 JWT Tests

| Test ID | Test Scenario | Expected Result |
|---|---|---|
| JWT-001 | Valid JWT | Accepted |
| JWT-002 | Expired JWT | Rejected |
| JWT-003 | Invalid signature | Rejected |
| JWT-004 | Missing JWT | Rejected |
| JWT-005 | Wrong issuer or audience | Rejected |
| JWT-006 | Tenant claim does not match resolved tenant | Rejected |

## 12.3 RBAC Tests

| Test ID | Test Scenario | Expected Result |
|---|---|---|
| RBAC-001 | Admin creates a custom role | Allowed |
| RBAC-002 | Manager attempts to create a role without permission | Denied |
| RBAC-003 | Viewer attempts to delete a project | Denied |
| RBAC-004 | Manager edits a permitted project | Allowed |
| RBAC-005 | User accesses an endpoint without its permission | Denied |
| RBAC-006 | Permission evaluation fails | Denied |
| RBAC-007 | User attempts to assign a role from another tenant | Denied |

## 12.4 API Security Tests

| Test ID | Test Scenario | Expected Result |
|---|---|---|
| API-001 | Invalid request body | 400 response |
| API-002 | Duplicate tenant subdomain | 409 response |
| API-003 | Excessive login attempts | Rate limited |
| API-004 | Invalid MongoDB ObjectId | Controlled validation error |
| API-005 | Unauthorized Stripe webhook | Rejected |
| API-006 | Duplicate Stripe webhook event | Processed idempotently |

---

# 13. Security Acceptance Criteria

The security implementation will be considered acceptable when:

1. Tenant identification is performed using validated server-side information.
2. Unknown and inactive tenants cannot access protected tenant services.
3. JWT signatures and claims are validated correctly.
4. Users must have valid membership in the resolved tenant.
5. A JWT from one tenant cannot authorize access to another tenant.
6. Every protected API enforces the required permission.
7. Missing permissions result in denied access.
8. Tenant-specific database operations use the correct database connection.
9. Client-controlled database selection is rejected.
10. Passwords and sensitive credentials are never exposed.
11. Stripe webhooks require signature verification.
12. Security failures are logged without recording secrets.
13. Input validation and rate limiting protect sensitive endpoints.
14. The defined tenant isolation, authentication and RBAC tests pass.

---

# 14. API and Security Dependencies

| Component | Dependency |
|---|---|
| Tenant Resolution API | Master Database |
| Branding API | Tenant resolution and branding collection |
| Login API | Tenant database and user authentication |
| Current User API | JWT and tenant membership |
| User Management APIs | Authentication and RBAC |
| Role Management APIs | Roles, permissions and RBAC |
| Billing APIs | Tenant billing configuration and Stripe |
| Usage APIs | Usage records and tenant context |
| Stripe Webhook | Stripe signature verification and billing references |

---

# 15. Conclusion

This API and Security Specification defines how TenantOS will securely process requests across multiple organizations.

The API architecture uses tenant resolution, JWT authentication, tenant membership validation and dynamic RBAC to control access to tenant-specific resources.

Database isolation ensures that each tenant's application data remains separated, while security middleware ensures that every protected operation is executed only after the required checks.

The specification provides a foundation for implementing secure REST APIs and validating the platform against cross-tenant access, authentication failures and unauthorized operations.

**Document Owner:** TenantOS Development Team  
**Document Version:** 1.0  
**Status:** Initial Draft (Updated with Week 1 Implementation Notes)

---

# 16. Week 1 Implementation Status & Contract Notes

This section documents the actual Week 1 backend implementation versus the full 4-week target specification above.

## 16.1 Implemented Week 1 Endpoints

| Endpoint | Auth | Request Header / Host | Status |
|---|---|---|---|
| `GET /api/health` | Public | None | Implemented & Tested |
| `GET /api/tenant/resolve` | Public | `X-Tenant-Host` (local dev/`header` mode) or `Host` (`request`/production mode) | Implemented & Tested |
| `POST /api/auth/login` | Public (Test mode only) | `X-Tenant-Host` / `Host` + JSON `{ email, password }` | Implemented (Test-mode fixtures only; `503 AUTH_NOT_CONFIGURED` outside `NODE_ENV=test`) |
| `GET /api/auth/me` | Bearer JWT + Tenant | `Authorization: Bearer <token>` + tenant host | Implemented & Tested (enforces `403 TENANT_MISMATCH`) |

### Actual `GET /api/health` Response (200)

```json
{
  "success": true,
  "message": "TenantOS backend is running"
}
```

### Actual `GET /api/tenant/resolve` Response (200)

```json
{
  "success": true,
  "message": "Tenant resolved successfully",
  "data": {
    "tenantId": "tenant_acme",
    "companyName": "Acme Corporation",
    "subdomain": "acme",
    "status": "active",
    "branding": {
      "logo": null,
      "primaryColor": "#2563EB",
      "secondaryColor": "#F8FAFC"
    }
  }
}
```

> **Note:** In Week 1, `branding` is returned directly inside `data` alongside `tenantId`, `companyName`, `subdomain`, and `status`, matching the React `TenantContext` consumer. Internal fields (`_id`, `databaseName`, credentials) are excluded.

### Actual Week 1 Error Response Format

All Week 1 error responses (`errorHandler.js`) return:

```json
{
  "success": false,
  "message": "Human-readable safe error message"
}
```

| Scenario | HTTP Status | Message |
|---|---|---|
| Invalid/missing/nested/root hostname | 400 | `Invalid tenant hostname` |
| Malformed JSON body | 400 | `Invalid JSON payload` |
| Inactive tenant | 403 | `This organization is currently unavailable` |
| Disallowed CORS origin | 403 | `Origin not allowed by CORS` |
| Unknown tenant | 404 | `Tenant not found` |
| Unknown route | 404 | `Route not found` |
| Database / unexpected server error | 500 | `Internal server error` |

## 16.2 Tenant Hostname Rules & Production Security

- **Local Development (`NODE_ENV` !== `production`)**: `TENANT_HOST_SOURCE` defaults to `header` (`X-Tenant-Host`) so `http://<subdomain>.localhost:5173` can call `http://localhost:5000`. Base domains include `TENANT_BASE_DOMAIN` / `TENANT_BASE_DOMAINS`, `tenantos.com`, and `localhost`.
- **Production (`NODE_ENV=production`)**: `TENANT_HOST_SOURCE` defaults to `request` (`req.hostname`). `TENANT_HOST_SOURCE=header` is rejected at startup, `X-Tenant-Host` is ignored, and `localhost` is excluded from automatic base domains.
- **Validation Rules**: Hostname is trimmed, lowercased, and stripped of a trailing dot; URLs, ports, paths, whitespace, root domains (`localhost`, `tenantos.com`), nested subdomains (`a.b.localhost`), and invalid labels are rejected with HTTP 400.

## 16.3 CORS Behavior

- Configured allowlist via `CLIENT_ORIGIN` (comma-separated origins; `"*"` wildcard is ignored because `credentials: true` is enabled).
- Allowed headers: `Content-Type`, `Authorization`, `X-Tenant-Host`.
- Allowed methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`.
- In non-production (`NODE_ENV !== "production"`), any valid single-label `http://<subdomain>.localhost:5173` origin is also permitted.
- Disallowed origins receive HTTP 403 without `Access-Control-Allow-Origin`.

## 16.4 Environment Variables (Placeholders)

- `PORT`, `NODE_ENV`, `MASTER_DATABASE_URI`, `CLIENT_ORIGIN`, `TENANT_BASE_DOMAIN`, `TENANT_BASE_DOMAINS`, `TENANT_HOST_SOURCE`, `JWT_ACCESS_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `TEST_USER_PASSWORD`.

## 16.5 Week 1 vs Week 2 Scope Boundary

- **Implemented & Tested (Offline Suite)**: Express setup, env validation, `Tenant` schema validation, `User` schema contract (exported as schema only, not registered on master DB), `tenantResolver`, `/api/health`, `/api/tenant/resolve`, test-mode `/api/auth/login` & `/api/auth/me` + `authMiddleware`, CORS, error handler + URI redaction, `password.js` & `token.js` (`issuer: "tenantos"`), Week 1 test user fixtures.
- **Not Yet Tested in Current Offline Run**: Live MongoDB Atlas scripts (`test:tenants`, `test:validation`, `test:updates`) and interactive Chrome browser session (requires `.env` with `MASTER_DATABASE_URI` and Chrome remote debugging).
- **Deferred to Week 2**: Persistent tenant `User` database queries, dynamic tenant DB connections & Mongoose pooling, production login backed by tenant DBs, `/api/tenant/branding` standalone endpoint, RBAC middleware, and Stripe metered billing.

---

# 17. Week 3 Implemented Contracts & Reconciliation Notes

This section reconciles the full 4-week draft specification above (Sections 1–15) against the actual Week 3 codebase:

1. **Permission Key Syntax (`server/src/constants/permissions.js`):** Implemented canonical keys use dot notation (`module.action`), 20 immutable keys across Dashboard (`dashboard.view`), Users (`users.view`, `users.invite`, `users.update`, `users.remove`), Roles (`roles.view`, `roles.create`, `roles.update`, `roles.delete`, `roles.assign`), Projects (`projects.view`, `projects.create`, `projects.update`, `projects.delete`), Billing (`billing.view`, `billing.manage`), Settings (`settings.view`, `settings.update`), and Features (`features.view`, `features.manage`) rather than the illustrative colon syntax (`users:view`) in Sections 4 & 7.
2. **Mounted Week 3 APIs (`server/src/routes/index.js`):**
   - `GET /api/health`, `GET /api/tenant/resolve` (public; `branding` included inside `GET /api/tenant/resolve` data)
   - `POST /api/auth/login` (backed by tenant DB `User` model), `GET /api/auth/me` (returns tenant DB `User` + resolved `Role` + live `permissions`)
   - `GET /api/roles`, `GET /api/roles/:id`, `POST /api/roles`, `PATCH /api/roles/:id`, `DELETE /api/roles/:id`
   - `GET /api/permissions`
   - `GET /api/users`, `GET /api/users/:id/role`, `PATCH /api/users/:id/role`
   - `GET /api/invitations`, `POST /api/invitations` (returns one-time `manualShare` link/token + `emailDelivery.sent: false`), `POST /api/invitations/accept`, `DELETE /api/invitations/:id`
   - `GET /api/features`, `PATCH /api/features/:key`
   - *(Billing/Usage CRUD and Stripe webhooks remain planned for Week 4.)*
3. **Standardized Error Shape (`server/src/middleware/errorHandler.js`):** Actual responses use `{ success: false, code, message }` (for example `AUTH_TOKEN_MISSING`, `INVALID_TOKEN`, `TENANT_MISMATCH`, `TENANT_INACTIVE`, `FORBIDDEN`, `FEATURE_DISABLED`, `TENANT_DATABASE_UNAVAILABLE`) rather than nested `error: { code, details }`.
4. **JWT Audience Contract Discrepancy (`server/src/utils/token.js`):**
   - Sections 5 & 8 of this draft mention `iss: "tenantos-api"` and `aud: "tenantos-client"`.
   - Member 4's implemented `token.js` signs `{ tenantId, role }` with `{ subject, expiresIn, issuer: "tenantos", algorithm: "HS256" }` and verifies `{ issuer: "tenantos", algorithms: ["HS256"] }` without an `aud` claim (consistent with `docs/week3-member4-auth-review.md`).
   - Because `token.js` is shared with Member 4 and all existing auth fixtures/suites expect the current token contract, audience enforcement was **not** unilaterally introduced in Week 3; enabling `aud` validation requires coordinated updates across `token.js`, `authMiddleware.test.js`, and token-generating helpers with Member 4.
5. **Client Token Handling (`client/src/utils/authSession.js`):** Browser session state uses `sessionStorage` (`accessToken`, `tenantId`, `user`) with `Authorization: Bearer <token>` and `X-Tenant-Host` headers rather than HttpOnly cookies in Week 3.
6. **Audit Log Immutability Scope (`server/src/models/AuditLog.js`):** Application-level Mongoose hooks block updates and deletes (`403 AUDIT_LOG_IMMUTABLE`), while database-level WORM/role restrictions depend on MongoDB user privilege configuration in deployment.
