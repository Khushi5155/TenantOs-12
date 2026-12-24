const featureService = require("../services/feature.service");

const getFeatures = async (req, res, next) => {
    try {
        const data = await featureService.listFeatures(req);

        return res.status(200).json({
            success: true,
            message: "Feature flags retrieved successfully",
            data
        });
    } catch (error) {
        return next(error);
    }
};

const updateFeature = async (req, res, next) => {
    try {
        const feature = await featureService.updateFeatureFlag(req, req.params.key, req.body);

        return res.status(200).json({
            success: true,
            message: "Feature flag updated successfully",
            data: { feature }
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    getFeatures,
    updateFeature
};
