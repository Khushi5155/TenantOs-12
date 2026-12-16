const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const authMiddleware = require("../middleware/authMiddleware");

const {
    login,
    getCurrentUser
} = require("../controllers/auth.controller");

const router = express.Router();

// Public login route.
router.post(
    "/login",
    tenantResolver,
    tenantDatabase,
    login
);

// Protected current-user route.
router.get(
    "/me",
    tenantResolver,
    tenantDatabase,
    authMiddleware,
    getCurrentUser
);

module.exports = router;
