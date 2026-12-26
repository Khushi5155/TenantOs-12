const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const { trackBillableUsage } = require("../middleware/trackBillableUsage");
const roleController = require("../controllers/roleController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.view"),
    trackBillableUsage,
    roleController.getRoles
);

router.get(
    "/:id",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.view"),
    trackBillableUsage,
    roleController.getRole
);

router.post(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.create"),
    trackBillableUsage,
    roleController.createRole
);

router.patch(
    "/:id",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.update"),
    trackBillableUsage,
    roleController.updateRole
);

router.delete(
    "/:id",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.delete"),
    trackBillableUsage,
    roleController.deleteRole
);

module.exports = router;
