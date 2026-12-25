const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");

const { assignUserRole, deactivateUser } = require("../controllers/user.controller");

const router = express.Router();

router.use(tenantResolver, authMiddleware, tenantDatabase);

router.patch(
    "/:id/role",
    requirePermission("roles.assign"),
    assignUserRole
);


router.patch(
    "/:id/deactivate",
    requirePermission("users.update"),
    deactivateUser
);

module.exports = router;
