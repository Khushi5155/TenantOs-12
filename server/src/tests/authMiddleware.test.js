const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString("hex");
}

const env = require("../config/env");
const authMiddleware = require("../middleware/authMiddleware");
const { generateAccessToken } = require("../utils/token");

const createRequest = (authorization, tenant) => ({
    get: (header) =>
        header.toLowerCase() === "authorization"
            ? authorization
            : undefined,
    tenant
});

const createResponse = () => {
    const res = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(data) {
            this.body = data;
            return this;
        }
    };

    return res;
};

const runMiddleware = (authorization, tenant) => {
    const req = createRequest(authorization, tenant);
    const res = createResponse();
    let nextCalled = false;
    let nextError = null;

    authMiddleware(req, res, (error) => {
        nextCalled = true;
        nextError = error || null;
    });

    return { req, res, nextCalled, nextError };
};

const validToken = generateAccessToken({
    id: "user123",
    tenantId: "tenant_acme",
    role: "Admin"
});

test("rejects requests without an Authorization token", () => {
    const result = runMiddleware(
        undefined,
        { tenantId: "tenant_acme", status: "active" }
    );

    assert.equal(result.res.statusCode, 401);
    assert.equal(result.res.body.code, "AUTH_TOKEN_MISSING");
    assert.equal(result.nextCalled, false);
});

test("allows a valid token belonging to the resolved tenant", () => {
    const result = runMiddleware(
        `Bearer ${validToken}`,
        { tenantId: "tenant_acme", status: "active" }
    );

    assert.equal(result.nextCalled, true);
    assert.equal(result.nextError, null);
    assert.equal(result.req.user.userId, "user123");
    assert.equal(result.req.user.tenantId, "tenant_acme");
    assert.equal(result.req.user.role, "Admin");
});

test("rejects a token belonging to another tenant", () => {
    const result = runMiddleware(
        `Bearer ${validToken}`,
        { tenantId: "tenant_globex", status: "active" }
    );

    assert.equal(result.res.statusCode, 403);
    assert.equal(result.res.body.code, "TENANT_MISMATCH");
    assert.equal(result.nextCalled, false);
});

test("rejects an expired token", () => {
    const expiredToken = jwt.sign(
        { tenantId: "tenant_acme", role: "Admin" },
        env.JWT_ACCESS_SECRET,
        {
            subject: "user123",
            expiresIn: -1,
            issuer: "tenantos",
            algorithm: "HS256"
        }
    );

    const result = runMiddleware(
        `Bearer ${expiredToken}`,
        { tenantId: "tenant_acme", status: "active" }
    );

    assert.equal(result.res.statusCode, 401);
    assert.equal(result.res.body.code, "INVALID_TOKEN");
});

test("rejects a tampered token", () => {
    const parts = validToken.split(".");
    parts[2] = `${parts[2].slice(0, -1)}x`;
    const tamperedToken = parts.join(".");

    const result = runMiddleware(
        `Bearer ${tamperedToken}`,
        { tenantId: "tenant_acme", status: "active" }
    );

    assert.equal(result.res.statusCode, 401);
    assert.equal(result.res.body.code, "INVALID_TOKEN");
});

test("rejects requests without resolved tenant context", () => {
    const result = runMiddleware(
        `Bearer ${validToken}`,
        undefined
    );

    assert.equal(result.res.statusCode, 400);
    assert.equal(result.res.body.code, "TENANT_CONTEXT_MISSING");
});
