const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const { trackBillableUsage } = require("../middleware/trackBillableUsage");
const userRoleController = require("../controllers/userRoleController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.view"),
    trackBillableUsage,
    userRoleController.getUsers
);

router.get(
    "/:id/role",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.view"),
    trackBillableUsage,
    userRoleController.getUserRole
);

router.patch(
    "/:id/role",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.assign"),
    trackBillableUsage,
    userRoleController.assignUserRole
);

module.exports = router;
