const mongoose = require("mongoose");

const {
    USAGE_METRICS,
    USAGE_SYNC_STATUS,
    VALID_USAGE_METRICS,
    VALID_USAGE_SYNC_STATUSES,
    DAY_IN_MS
} = require("../constants/billing");

const tenantUsageSchema = new mongoose.Schema(
    {
        tenantId: {
            type: String,
            required: true,
            trim: true,
            immutable: true
        },

        metric: {
            type: String,
            required: true,
            enum: VALID_USAGE_METRICS,
            default: USAGE_METRICS.API_REQUESTS,
            immutable: true
        },

        quantity: {
            type: Number,
            required: true,
            validate: {
                validator: (value) =>
                    Number.isSafeInteger(value) &&
                    value > 0,

                message:
                    "Quantity must be a positive safe integer"
            }
        },

        periodStart: {
            type: Date,
            required: true,
            immutable: true
        },

        periodEnd: {
            type: Date,
            required: true,
            immutable: true
        },

        syncStatus: {
            type: String,
            required: true,
            enum: VALID_USAGE_SYNC_STATUSES,
            default: USAGE_SYNC_STATUS.PENDING
        },

        stripeEventId: {
            type: String,
            trim: true,
            default: undefined,
            minlength: 1
        },

        syncedAt: {
            type: Date,
            default: null
        }
    },
    {
        collection: "tenant_usage",
        timestamps: true,
        strict: "throw",
        autoIndex: false,
        autoCreate: false
    }
);

// Validate daily UTC aggregation windows.
tenantUsageSchema.pre("validate", function () {
    const start = this.periodStart;
    const end = this.periodEnd;

    if (
        start instanceof Date &&
        end instanceof Date &&
        Number.isFinite(start.getTime()) &&
        Number.isFinite(end.getTime())
    ) {
        const isMidnightUTC =
            start.getUTCHours() === 0 &&
            start.getUTCMinutes() === 0 &&
            start.getUTCSeconds() === 0 &&
            start.getUTCMilliseconds() === 0;

        if (!isMidnightUTC) {
            this.invalidate(
                "periodStart",
                "Period must start at midnight UTC"
            );
        }

        if (end.getTime() - start.getTime() !== DAY_IN_MS) {
            this.invalidate(
                "periodEnd",
                "Usage window must be exactly one UTC day"
            );
        }
    }

    if (
        this.syncStatus === USAGE_SYNC_STATUS.SYNCED &&
        !this.syncedAt
    ) {
        this.invalidate(
            "syncedAt",
            "Synced usage requires a synchronization timestamp"
        );
    }

    if (
        this.syncStatus !== USAGE_SYNC_STATUS.SYNCED &&
        this.syncedAt
    ) {
        this.invalidate(
            "syncedAt",
            "Only synced usage may have a synchronization timestamp"
        );
    }
});

// Prevent duplicate daily usage batches.
tenantUsageSchema.index(
    {
        tenantId: 1,
        metric: 1,
        periodStart: 1,
        periodEnd: 1
    },
    {
        unique: true,
        name: "unique_tenant_usage_window"
    }
);

// Optimize tenant-specific usage history.
tenantUsageSchema.index(
    {
        tenantId: 1,
        metric: 1,
        periodStart: -1
    },
    {
        name: "tenant_metric_usage_history"
    }
);

// Optimize synchronization queries.
tenantUsageSchema.index(
    {
        syncStatus: 1,
        periodStart: 1
    },
    {
        name: "usage_sync_queue"
    }
);

// Optimize tenant billing-period queries.
tenantUsageSchema.index(
    {
        tenantId: 1,
        periodStart: 1,
        periodEnd: 1
    },
    {
        name: "tenant_usage_period"
    }
);

// Prevent duplicate Stripe event references.
tenantUsageSchema.index(
    {
        stripeEventId: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            stripeEventId: {
                $type: "string"
            }
        },
        name: "unique_stripe_usage_event"
    }
);

module.exports = tenantUsageSchema;