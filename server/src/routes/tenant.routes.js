const express = require("express");

const {
    tenantResolver
} = require("../middleware/tenantResolver");

const {
    resolveTenant
} = require("../controllers/tenant.controller");

const router = express.Router();

// GET /api/tenant/resolve
router.get(
    "/resolve",
    tenantResolver,
    resolveTenant
);

module.exports = router;
