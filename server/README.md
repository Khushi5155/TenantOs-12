# TenantOS Backend

Backend API for the TenantOS multi-tenant SaaS application.

## Technologies
- Node.js
- Express.js
- MongoDB
- Mongoose
- JWT Authentication
- bcrypt

## Installation

Install dependencies:

    npm install

Configure environment variables:

    cp .env.example .env

## Run Development Server

    npm run dev

## Available Scripts

| Command | Description |
|---|---|
| npm start | Start backend server |
| npm run dev | Start development server |
| npm run test:tenants | Test tenant lookup |

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | /api/health | Health check |
| POST | /api/auth/login | User login |
| GET | /api/auth/me | Get current authenticated user |

## Authentication

TenantOS uses JWT-based authentication.

Protected routes require:

    Authorization: Bearer <access_token>

Passwords are hashed using bcrypt. JWT middleware verifies access tokens and checks tenant identity.

## Security

- Keep environment secrets private.
- Never commit the .env file.
- Use .env.example for environment configuration reference.

## Project Status

Authentication and frontend integration components are implemented. Tenant-specific database integration depends on the database module.