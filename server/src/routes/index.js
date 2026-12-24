const express = require("express");

const tenantRoutes = require("./tenant.routes");
const authRoutes = require("./auth.routes");
const roleRoutes = require("./roleRoutes");
const invitationRoutes = require("./invitationRoutes");
const userRoleRoutes = require("./userRoleRoutes");
const featureRoutes = require("./featureRoutes");
const permissionRoutes = require("./permissionRoutes");

const router = express.Router();

// Public health check.
router.get("/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "TenantOS backend is running"
    });
});

// Tenant routes.
router.use("/tenant", tenantRoutes);

// Authentication routes.
router.use("/auth", authRoutes);

// RBAC management routes (canonical Phase 6 & 7 endpoints).
router.use("/roles", roleRoutes);
router.use("/invitations", invitationRoutes);
router.use("/users", userRoleRoutes);
router.use("/features", featureRoutes);
router.use("/permissions", permissionRoutes);

module.exports = router;
