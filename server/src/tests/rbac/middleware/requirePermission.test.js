const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const permissionService = require("../../../services/permission.service");

let decision;
let serviceError = false;
let serviceCallCount = 0;

permissionService.hasPermission = async () => {
    serviceCallCount++;
    if (serviceError) {
        throw new Error("Simulated authorization database failure");
    }
    return decision;
};

const { requirePermission } = require("../../../middleware/requirePermission");

const makeRequest = () => ({
    user: {
        userId: new mongoose.Types.ObjectId().toString(),
        tenantId: "acme"
    },
    tenant: {
        tenantId: "acme",
        databaseName: "tenantos_acme",
        status: "active"
    },
    tenantConnection: {
        name: "tenantos_acme",
        readyState: 1
    }
});

const makeResponse = () => {
    const response = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    return response;
};

beforeEach(() => {
    serviceCallCount = 0;
    serviceError = false;
    decision = {
        allowed: true,
        reason: "AUTHORIZED",
        roleId: new mongoose.Types.ObjectId(),
        roleSlug: "admin",
        featureKey: null
    };
});

test("allows authorized request and attaches authorization context", async () => {
    const req = makeRequest();
    const res = makeResponse();
    let nextCalled = false;

    await requirePermission("dashboard.view")(req, res, (error) => {
        assert.equal(error, undefined);
        nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(req.authorization.permission, "dashboard.view");
    assert.equal(req.authorization.roleSlug, "admin");
    assert.equal(res.statusCode, null);
});

test("returns 401 when authenticated user is missing", async () => {
    const req = makeRequest();
    delete req.user;

    const res = makeResponse();
    let receivedError = null;

    await requirePermission("dashboard.view")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 401);
    assert.equal(receivedError.code, "UNAUTHORIZED");
    assert.equal(res.statusCode, null);
});

test("rejects invalid permission configured on route", async () => {
    const req = makeRequest();
    const res = makeResponse();
    let receivedError;

    await requirePermission("users:delete")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.code, "INVALID_PERMISSION_CONFIGURATION");
    assert.equal(receivedError.statusCode, 500);
});

test("returns 403 when permission is denied", async () => {
    decision = {
        allowed: false,
        reason: "PERMISSION_DENIED"
    };

    const req = makeRequest();
    const res = makeResponse();
    let receivedError = null;

    await requirePermission("users.remove")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 403);
    assert.equal(receivedError.code, "FORBIDDEN");
});

test("returns 403 when required feature is disabled", async () => {
    decision = {
        allowed: false,
        reason: "FEATURE_DISABLED",
        featureKey: "custom_roles"
    };

    const req = makeRequest();
    const res = makeResponse();
    let receivedError = null;

    await requirePermission("roles.create", {
        featureKey: "custom_roles"
    })(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 403);
    assert.equal(receivedError.code, "FEATURE_DISABLED");
});

test("forwards tenant context errors to Express error handler", async () => {
    const req = makeRequest();
    req.tenantConnection.name = "tenantos_master";

    const res = makeResponse();
    let receivedError;

    await requirePermission("dashboard.view")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.code, "TENANT_DATABASE_MISMATCH");
    assert.equal(res.statusCode, null);
});

test("forwards unexpected authorization service errors", async () => {
    serviceError = true;

    const req = makeRequest();
    const res = makeResponse();
    let receivedError;

    await requirePermission("dashboard.view")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(
        receivedError.message,
        "Simulated authorization database failure"
    );

    serviceError = false;
});


test("returns 403 when authenticated user is inactive", async () => {
    decision = {
        allowed: false,
        reason: "USER_INACTIVE"
    };

    const req = makeRequest();
    const res = makeResponse();
    let receivedError = null;

    await requirePermission("dashboard.view")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 403);
    assert.equal(receivedError.code, "FORBIDDEN");
});

test("returns 401 when user does not exist in tenant database", async () => {
    decision = {
        allowed: false,
        reason: "USER_NOT_FOUND"
    };

    const req = makeRequest();
    const res = makeResponse();
    let receivedError = null;

    await requirePermission("dashboard.view")(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 401);
    assert.equal(receivedError.code, "UNAUTHORIZED");
});

test("rejects invalid feature configuration before authorization lookup", async () => {
    const req = makeRequest();
    const res = makeResponse();
    let receivedError;

    await requirePermission("dashboard.view", {
        featureKey: "invalid_feature"
    })(req, res, (error) => {
        receivedError = error;
    });

    assert.equal(receivedError.statusCode, 500);
    assert.equal(
        receivedError.code,
        "INVALID_PERMISSION_CONFIGURATION"
    );
    assert.equal(serviceCallCount, 0);
    assert.equal(res.statusCode, null);
});
