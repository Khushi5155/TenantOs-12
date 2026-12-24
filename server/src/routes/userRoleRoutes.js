const express = require("express");
const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");
const userRoleController = require("../controllers/userRoleController");

const router = express.Router();

router.get(
    "/",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.view"),
    userRoleController.getUsers
);

router.get(
    "/:id/role",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("users.view"),
    userRoleController.getUserRole
);

router.patch(
    "/:id/role",
    tenantResolver,
    authMiddleware,
    tenantDatabase,
    requirePermission("roles.assign"),
    userRoleController.assignUserRole
);

module.exports = router;
