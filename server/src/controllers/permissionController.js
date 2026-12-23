const {
    PERMISSION_CATALOGUE,
    VALID_PERMISSION_KEYS
} = require("../constants/permissions");

const getPermissions = (_req, res) => {
    return res.status(200).json({
        success: true,
        message: "Permissions retrieved successfully",
        data: {
            permissions: PERMISSION_CATALOGUE,
            keys: VALID_PERMISSION_KEYS
        }
    });
};

module.exports = {
    getPermissions
};
