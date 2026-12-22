const {
    FEATURE_CATALOGUE,
    isValidFeatureKey,
    getFeatureMetadata
} = require("../constants/features");
const { getFeatureFlagModel } = require("../utils/tenantModels");
const { runWithTenantTransaction } = require("../utils/tenantTransaction");
const { resolveActorAuthorityContext } = require("./rbacAuthority.service");
const { recordAudit } = require("./audit.service");

const createHttpError = (statusCode, code, message) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const listFeatures = async (req) => {
    const FeatureFlag = getFeatureFlagModel(req);
    const docs = await FeatureFlag.find({}).lean();
    const byKey = new Map(docs.map((doc) => [doc.key, doc]));

    const features = FEATURE_CATALOGUE.map((catalogEntry) => {
        const stored = byKey.get(catalogEntry.key);
        return {
            key: catalogEntry.key,
            name: stored?.name || catalogEntry.name,
            description: stored?.description || catalogEntry.description,
            enabled: stored ? stored.enabled === true : false,
            configured: Boolean(stored),
            updatedBy: stored?.updatedBy || null,
            updatedAt: stored?.updatedAt || null
        };
    });

    return { features };
};

const updateFeatureFlag = async (req, key, body) => {
    if (typeof key !== "string" || !isValidFeatureKey(key.trim().toLowerCase())) {
        throw createHttpError(
            400,
            "INVALID_FEATURE_KEY",
            "Feature key must exist in the centralized feature catalogue"
        );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw createHttpError(400, "VALIDATION_ERROR", "Request payload must be an object");
    }

    const keys = Object.keys(body);
    if (keys.some((field) => field !== "enabled") || typeof body.enabled !== "boolean") {
        throw createHttpError(
            400,
            "VALIDATION_ERROR",
            "Payload must contain only a strict boolean enabled value"
        );
    }

    const normalizedKey = key.trim().toLowerCase();
    const metadata = getFeatureMetadata(normalizedKey);
    const { actorUserId } = await resolveActorAuthorityContext(req);
    const FeatureFlag = getFeatureFlagModel(req);

    return runWithTenantTransaction(req.tenantConnection, async (session) => {
        const sessionOpt = session ? { session } : {};
        const previousDoc = await FeatureFlag.findOne({ key: normalizedKey }, null, sessionOpt).lean();

        const updated = await FeatureFlag.findOneAndUpdate(
            { key: normalizedKey },
            {
                $set: {
                    key: normalizedKey,
                    name: metadata.name,
                    description: metadata.description,
                    enabled: body.enabled,
                    updatedBy: actorUserId
                }
            },
            {
                upsert: true,
                new: true,
                runValidators: true,
                setDefaultsOnInsert: true,
                ...sessionOpt
            }
        ).lean();

        try {
            await recordAudit({
                req,
                action: body.enabled ? "FEATURE_ENABLED" : "FEATURE_DISABLED",
                targetType: "FeatureFlag",
                targetId: updated._id,
                details: {
                    featureKey: normalizedKey,
                    enabled: body.enabled,
                    previousEnabled: previousDoc ? previousDoc.enabled === true : false,
                    newEnabled: body.enabled
                },
                session
            });
        } catch (auditError) {
            if (!session) {
                try {
                    if (previousDoc) {
                        await FeatureFlag.findOneAndUpdate(
                            { key: normalizedKey },
                            {
                                $set: {
                                    enabled: previousDoc.enabled,
                                    updatedBy: previousDoc.updatedBy || null
                                }
                            }
                        ).lean();
                    } else if (FeatureFlag.deleteOne) {
                        await FeatureFlag.deleteOne({ key: normalizedKey });
                    }
                } catch {}
            }
            throw auditError;
        }

        return {
            key: updated.key,
            name: updated.name,
            description: updated.description,
            enabled: updated.enabled === true,
            updatedBy: updated.updatedBy || null,
            updatedAt: updated.updatedAt || null
        };
    });
};

module.exports = {
    listFeatures,
    updateFeatureFlag
};
