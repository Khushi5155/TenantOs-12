const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");

const {
    createInvitation,
    acceptInvitation,
    revokeInvitation
} = require("../controllers/invitation.controller");

const router = express.Router();

// Public acceptance: tenant is resolved, but no existing login is required.
router.post("/accept", tenantResolver, tenantDatabase, acceptInvitation);

// Invitation management requires an authenticated tenant user.
router.post(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.invite"),
    createInvitation
);

router.patch(
    "/:id/revoke",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.invite"),
    revokeInvitation
);

module.exports = router;
