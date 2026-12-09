const redactSensitiveText = (value) => {
    if (typeof value !== "string") {
        return value;
    }

    return value.replace(
        /(mongodb(?:\+srv)?:\/\/)([^/\s:@]+:[^@\s]+@)/gi,
        "$1[REDACTED]@"
    );
};

module.exports = {
    redactSensitiveText
};
