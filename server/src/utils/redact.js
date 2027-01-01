const redactSensitiveText = (value) => {
    if (typeof value !== "string") {
        return value;
    }

    return value
        // MongoDB connection credentials
        .replace(
            /(mongodb(?:\+srv)?:\/\/)([^/\s:@]+:[^@\s]+@)/gi,
            "$1[REDACTED]@"
        )
        // Bearer tokens
        .replace(
            /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
            "$1[REDACTED]"
        )
        // Stripe secret and restricted API keys
        .replace(
            /\b(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+\b/gi,
            "[REDACTED]"
        )
        // Stripe webhook signing secrets
        .replace(
            /\bwhsec_[A-Za-z0-9]+\b/gi,
            "[REDACTED]"
        )
        // Generic sensitive key-value assignments
        .replace(
            /\b(password|pass|secret|token|uri)\s*([=:])\s*([^\s,;]+)/gi,
            "$1$2[REDACTED]"
        );
};

module.exports = {
    redactSensitiveText
};
