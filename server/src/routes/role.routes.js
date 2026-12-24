const express = require("express");

const { tenantResolver } = require("../middleware/tenantResolver");
const authMiddleware = require("../middleware/authMiddleware");
const { tenantDatabase } = require("../middleware/tenantDatabase");
const { requirePermission } = require("../middleware/requirePermission");

const {
    listRoles,
    getRole,
    createRole,
    updateRole,
    deleteRole
} = require("../controllers/role.controller");

const router = express.Router();

router.use(tenantResolver, authMiddleware, tenantDatabase);

router.get("/", requirePermission("roles.view"), listRoles);
router.post("/", requirePermission("roles.create"), createRole);
router.get("/:id", requirePermission("roles.view"), getRole);
router.patch("/:id", requirePermission("roles.update"), updateRole);
router.delete("/:id", requirePermission("roles.delete"), deleteRole);

module.exports = router;
