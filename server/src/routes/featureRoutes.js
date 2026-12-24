const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const featureController = require("../controllers/featureController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("features.view"),
    featureController.getFeatures
);

router.patch(
    "/:key",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("features.manage"),
    featureController.updateFeature
);

module.exports = router;
