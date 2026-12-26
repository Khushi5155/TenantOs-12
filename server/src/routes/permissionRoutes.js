const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const { trackBillableUsage } = require("../middleware/trackBillableUsage");
const permissionController = require("../controllers/permissionController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.view"),
    trackBillableUsage,
    permissionController.getPermissions
);

module.exports = router;
