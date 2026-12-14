const redactSensitiveText = (value) => {
    if (typeof value !== "string") {
        return value;
    }

    return value
        .replace(
            /(mongodb(?:\+srv)?:\/\/)([^/\s:@]+:[^@\s]+@)/gi,
            "$1[REDACTED]@"
        )
        .replace(
            /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
            "$1[REDACTED]"
        )
        .replace(
            /\b(password|pass|secret|token|uri)\s*([=:])\s*([^\s,;]+)/gi,
            "$1$2[REDACTED]"
        );
};

module.exports = {
    redactSensitiveText
};
