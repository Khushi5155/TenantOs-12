const TenantUsageSchema = require("../models/TenantUsage");

const {
    MASTER_DATABASE_NAME
} = require("../constants/billing");

function assertMasterDatabaseConnection(connection) {
    if (!connection || connection.readyState !== 1) {
        throw new Error(
            "An active master database connection is required"
        );
    }

    if (connection.name !== MASTER_DATABASE_NAME) {
        throw new Error(
            "Billing models must use tenantos_master"
        );
    }

    return connection;
}

function getTenantUsageModel(connection) {
    const masterConnection =
        assertMasterDatabaseConnection(connection);

    return (
        masterConnection.models.TenantUsage ||
        masterConnection.model(
            "TenantUsage",
            TenantUsageSchema
        )
    );
}

module.exports = {
    assertMasterDatabaseConnection,
    getTenantUsageModel
};