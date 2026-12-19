
const FEATURE_KEYS = Object.freeze([
    "projects",
    "billing",
    "analytics"
]);

const DEFAULT_FEATURE_FLAGS = Object.freeze([
    Object.freeze({
        key: "projects",
        name: "Project Management",
        description: "Controls project module availability",
        enabled: true
    }),

    Object.freeze({
        key: "billing",
        name: "Billing Management",
        description: "Controls billing module availability",
        enabled: true
    }),

    Object.freeze({
        key: "analytics",
        name: "Analytics",
        description: "Controls analytics module availability",
        enabled: false
    })
]);

const featureKeySet = new Set(FEATURE_KEYS);

const isValidFeatureKey = (key) => {
    return featureKeySet.has(key);
};

module.exports = {
    FEATURE_KEYS,
    DEFAULT_FEATURE_FLAGS,
    isValidFeatureKey
};
