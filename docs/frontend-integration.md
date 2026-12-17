
# TenantOS — Week 1 Frontend Integration

## 1. Overview

The Week 1 frontend provides a responsive,
tenant-specific workspace experience integrated
with the TenantOS backend.

The frontend uses a shared React application
with dynamic organization branding.

## 2. Technology Stack

- React.js
- Vite
- React Router
- Axios
- Lucide React
- CSS
- Express.js REST API
- MongoDB Atlas

## 3. Implemented Features

- Tenant hostname detection
- Tenant resolution API integration
- Dynamic company name and logo
- Dynamic primary and secondary branding
- Premium minimal login interface
- Bento-style workspace dashboard
- Responsive desktop and mobile layouts
- Protected frontend routes
- JWT session management
- Session expiry handling
- Logout functionality
- Tenant loading and error screens
- Shared workspace navigation
- Planned module placeholder pages

## 4. Frontend Architecture

Browser
    |
Hostname Detection
    |
Tenant Resolution API
    |
Tenant Context
    |
Dynamic Branding
    |
Login API
    |
JWT Session
    |
Protected Dashboard

## 5. API Integration

### Tenant Resolution

GET /api/tenant/resolve

Request header:

X-Tenant-Host: acme.localhost

The frontend retrieves tenant identity,
status and branding information.

### Authentication

POST /api/auth/login

Request body:

{
  "email": "user@example.com",
  "password": "<test-password>"
}

The backend validates credentials against the resolved tenant's persistent `User` collection and returns
user information and a JWT access token.
`GET /api/auth/me` is used by the frontend dashboard on mount to validate active server-side session membership.

### Authentication Notes

Authentication integrates with Member 4's per-tenant MongoDB `User` model (`tenantos_acme` and `tenantos_globex`). Local admin users can be seeded into tenant databases using `server/src/scripts/createAdminUsers.js` (`TENANTOS_SETUP_PASSWORD`).
Legacy in-memory fixtures (`server/src/fixtures/testUsers.js`) remain isolated to unit-level fixture tests only.

## 6. Local Development Setup

### Backend

Navigate to the server directory.

npm ci

Configure the local .env file using
server/.env.example as a reference.

For local Week 1 authentication testing:

$env:NODE_ENV = "test"
$env:TEST_USER_PASSWORD = "<local-test-password>"

npm run dev

### Frontend

Navigate to the client directory.

```bash
npm ci
```

Create a `client/.env.local` file using `client/.env.example` as a reference:

```env
VITE_API_BASE_URL=http://localhost:5000/api
```

`client/vite.config.js` configures `allowedHosts: ['.localhost']` so `acme.localhost`, `globex.localhost`, `unknown.localhost`, and future local tenant subdomains reach the React app.

```bash
npm run dev
```

## 7.1 Frontend Verification Commands

```bash
npm test      # Hostname detection & branding sanitization unit tests
npm run lint  # ESLint check
npm run build # Production Vite build check
```

## 7. Tenant URLs

- http://acme.localhost:5173
- http://globex.localhost:5173
- http://unknown.localhost:5173

## 8. Available Test Accounts

| Tenant | Email | Role |
|---|---|---|
| Acme | admin@acme.com | Admin |
| Acme | viewer@acme.com | Viewer |
| Globex | admin@globex.com | Admin |
| Globex | viewer@globex.com | Viewer |

Passwords are configured through the local
TEST_USER_PASSWORD environment variable.

## 9. Security Considerations

- No database credentials in frontend code.
- No hardcoded test passwords.
- Unknown tenants cannot access workspace pages.
- Authentication is performed by the backend.
- Logout clears frontend authentication data.
- Frontend route guards do not replace
  backend authorization.
- Environment files must not be committed.

## 10. Pending Implementation (Next Phases)

- Self-service user management and invitations (Week 3)
- Dynamic RBAC and granular permissions (Week 3)
- Workspace branding customization UI (Week 3)
- Live API usage analytics (Week 3–4)
- Stripe billing integration (Week 4)

## 11. Contribution

Original frontend foundation:
Member 3 — Aaditya

Additional frontend enhancement and integration:
Member 2 — Shyam Jadav

The frontend enhancement was completed during
the temporary unavailability of Member 3.
