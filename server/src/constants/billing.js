const USAGE_METRICS = Object.freeze({
    API_REQUESTS: "api_requests"
});

const USAGE_SYNC_STATUS = Object.freeze({
    PENDING: "pending",
    PROCESSING: "processing",
    SYNCED: "synced",
    FAILED: "failed"
});

const VALID_USAGE_METRICS = Object.freeze(
    Object.values(USAGE_METRICS)
);

const VALID_USAGE_SYNC_STATUSES = Object.freeze(
    Object.values(USAGE_SYNC_STATUS)
);

const MASTER_DATABASE_NAME = "tenantos_master";

const DAY_IN_MS = 24 * 60 * 60 * 1000;

module.exports = {
    USAGE_METRICS,
    USAGE_SYNC_STATUS,
    VALID_USAGE_METRICS,
    VALID_USAGE_SYNC_STATUSES,
    MASTER_DATABASE_NAME,
    DAY_IN_MS
};