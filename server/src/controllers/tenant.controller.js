
const resolveTenant = (req, res) => {
    const tenant = req.tenant;

    return res.status(200).json({
        success: true,
        message: "Tenant resolved successfully",
        data: {
            tenantId: tenant.tenantId,
            companyName: tenant.companyName,
            subdomain: tenant.subdomain,
            status: tenant.status,
            branding: {
                logo: tenant.branding?.logo ?? null,
                primaryColor:
                    tenant.branding?.primaryColor ?? "#2563EB",
                secondaryColor:
                    tenant.branding?.secondaryColor ?? "#F8FAFC"
            }
        }
    });
};

module.exports = {
    resolveTenant
};
