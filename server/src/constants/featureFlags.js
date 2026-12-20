
const {
    VALID_FEATURE_KEYS,
    FEATURE_CATALOGUE,
    isValidFeatureKey
} = require("./features");

const FEATURE_KEYS = VALID_FEATURE_KEYS;

const DEFAULT_FEATURE_FLAGS = Object.freeze(
    FEATURE_CATALOGUE.map(feature =>
        Object.freeze({
            key: feature.key,
            name: feature.name,
            description: feature.description,
            enabled: feature.defaultEnabled
        })
    )
);

module.exports = {
    FEATURE_KEYS,
    DEFAULT_FEATURE_FLAGS,
    isValidFeatureKey
};
