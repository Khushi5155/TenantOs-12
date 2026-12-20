const { deepFreeze } = require("./permissions");

const FEATURE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

const RAW_FEATURE_DEFINITIONS = [
    {
        key: "custom_roles",
        name: "Custom Roles",
        description: "Allow tenant administrators to create and manage custom roles",
        defaultEnabled: true
    },
    {
        key: "user_invitations",
        name: "User Invitations",
        description: "Allow tenant administrators to invite members to the workspace",
        defaultEnabled: true
    },
    {
        key: "project_workspace",
        name: "Project Workspace",
        description: "Enable workspace project collaboration features",
        defaultEnabled: true
    },
    {
        key: "usage_analytics",
        name: "Usage Analytics",
        description: "Enable tenant API usage reporting and workspace analytics",
        defaultEnabled: false
    },
    {
        key: "metered_billing",
        name: "Metered Billing",
        description: "Enable Stripe-backed subscription and metered billing workflows",
        defaultEnabled: false
    }
];

const seenFeatureKeys = new Set();
const featureByKeyMutable = Object.create(null);

for (const entry of RAW_FEATURE_DEFINITIONS) {
    if (
        !entry ||
        typeof entry.key !== "string" ||
        !FEATURE_KEY_PATTERN.test(entry.key) ||
        typeof entry.name !== "string" ||
        !entry.name.trim() ||
        typeof entry.defaultEnabled !== "boolean"
    ) {
        throw new Error(`Invalid feature catalogue definition: ${JSON.stringify(entry)}`);
    }

    if (seenFeatureKeys.has(entry.key)) {
        throw new Error(`Duplicate feature key in catalogue: ${entry.key}`);
    }

    seenFeatureKeys.add(entry.key);
    featureByKeyMutable[entry.key] = {
        key: entry.key,
        name: entry.name.trim(),
        description: typeof entry.description === "string" ? entry.description.trim() : "",
        defaultEnabled: entry.defaultEnabled
    };
}

const FEATURES = deepFreeze({
    CUSTOM_ROLES: "custom_roles",
    USER_INVITATIONS: "user_invitations",
    PROJECT_WORKSPACE: "project_workspace",
    USAGE_ANALYTICS: "usage_analytics",
    METERED_BILLING: "metered_billing"
});

const FEATURE_CATALOGUE = deepFreeze(Object.values(featureByKeyMutable));
const FEATURE_BY_KEY = deepFreeze(featureByKeyMutable);
const VALID_FEATURE_KEYS = deepFreeze(FEATURE_CATALOGUE.map((entry) => entry.key));
const VALID_FEATURE_SET = new Set(VALID_FEATURE_KEYS);

const isValidFeatureKey = (key) => {
    return typeof key === "string" && VALID_FEATURE_SET.has(key);
};

const getFeatureMetadata = (key) => {
    return isValidFeatureKey(key) ? FEATURE_BY_KEY[key] : null;
};

module.exports = {
    FEATURES,
    FEATURE_CATALOGUE,
    FEATURE_BY_KEY,
    VALID_FEATURE_KEYS,
    isValidFeatureKey,
    getFeatureMetadata
};
