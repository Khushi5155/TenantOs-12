
const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");

const {
    login,
    getCurrentUser
} = require("../controllers/auth.controller");

const router = express.Router();

// Public login route.
router.post("/login", tenantResolver, login);

// Protected current-user route.
router.get("/me", tenantResolver, authMiddleware, getCurrentUser);

module.exports = router;
