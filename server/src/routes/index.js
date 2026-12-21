const express = require("express");

const tenantRoutes = require("./tenant.routes");
const authRoutes = require("./auth.routes");
const roleRoutes = require("./role.routes");
const invitationRoutes = require("./invitation.routes");
const userRoutes = require("./user.routes");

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

// Tenant-scoped RBAC role management routes.
router.use("/roles", roleRoutes);

// Tenant-scoped invitation lifecycle.
router.use("/invitations", invitationRoutes);
router.use("/users", userRoutes);

module.exports = router;