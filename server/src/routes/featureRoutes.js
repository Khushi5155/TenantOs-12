const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const { trackBillableUsage } = require("../middleware/trackBillableUsage");
const featureController = require("../controllers/featureController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("features.view"),
    trackBillableUsage,
    featureController.getFeatures
);

router.patch(
    "/:key",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("features.manage"),
    trackBillableUsage,
    featureController.updateFeature
);

module.exports = router;
