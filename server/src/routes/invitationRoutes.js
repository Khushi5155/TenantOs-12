const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const { trackBillableUsage } = require("../middleware/trackBillableUsage");
const { createLoginRateLimiter } = require("../middleware/rateLimiter");
const invitationController = require("../controllers/invitationController");

const router = express.Router();
const acceptRateLimiter = createLoginRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 25 });

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.view"),
    trackBillableUsage,
    invitationController.getInvitations
);

router.post(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.invite"),
    trackBillableUsage,
    invitationController.createInvitation
);

// Public invitation acceptance: requires valid tenant + token verification (no JWT).
router.post(
    "/accept",
    tenantResolver,
    acceptRateLimiter,
    tenantDatabase,
    invitationController.acceptInvitation
);

router.delete(
    "/:id",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.invite"),
    trackBillableUsage,
    invitationController.revokeInvitation
);

module.exports = router;
