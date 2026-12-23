const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");

const {
    login,
    getCurrentUser
} = require("../controllers/auth.controller");

const { loginRateLimiter } = require("../middleware/rateLimiter");

const router = express.Router();

// Public login route (tenant DB required to verify persistent user credentials).
router.post(
    "/login",
    tenantResolver,
    loginRateLimiter,
    tenantDatabase,
    login
);

// Protected current-user route (verify JWT and tenant match before acquiring DB connection).
router.get(
    "/me",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    getCurrentUser
);

module.exports = router;
