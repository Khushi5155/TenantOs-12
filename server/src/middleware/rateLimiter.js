const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 25;

const createLoginRateLimiter = ({
    windowMs = DEFAULT_WINDOW_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS
} = {}) => {
    const attemptsByKey = new Map();

    const cleanupExpired = (now) => {
        for (const [key, entry] of attemptsByKey.entries()) {
            if (entry.resetAt <= now) {
                attemptsByKey.delete(key);
            }
        }
    };

    const middleware = (req, res, next) => {
        const now = Date.now();
        if (attemptsByKey.size > 1000) {
            cleanupExpired(now);
        }

        const tenantKey =
            typeof req.tenant?.tenantId === "string" && req.tenant.tenantId.trim()
                ? req.tenant.tenantId.trim()
                : "unknown-tenant";
        const clientIp = req.ip || req.socket?.remoteAddress || "unknown-ip";
        const key = `${tenantKey}:${clientIp}`;

        const existing = attemptsByKey.get(key);
        if (!existing || existing.resetAt <= now) {
            attemptsByKey.set(key, {
                count: 1,
                resetAt: now + windowMs
            });
            return next();
        }

        existing.count += 1;

        if (existing.count > maxAttempts) {
            const retryAfterSeconds = Math.max(
                1,
                Math.ceil((existing.resetAt - now) / 1000)
            );
            res.set("Retry-After", String(retryAfterSeconds));
            return res.status(429).json({
                success: false,
                code: "RATE_LIMIT_EXCEEDED",
                message: "Too many login attempts. Please try again later"
            });
        }

        return next();
    };

    middleware.reset = () => {
        attemptsByKey.clear();
    };

    return middleware;
};

const loginRateLimiter = createLoginRateLimiter();

module.exports = {
    createLoginRateLimiter,
    loginRateLimiter
};
