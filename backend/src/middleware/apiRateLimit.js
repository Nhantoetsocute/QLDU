// Memory-bounded in-process rate limiter for a single Node server.
// For multiple replicas behind a load balancer, enforce shared limits in nginx/Redis/WAF.
const { ipKey } = require('./ipKey');

function createApiRateLimit({
    limit = 120,
    windowMs = 60 * 1000,
    maxEntries = 10000,
    keyFn = (req) => `ip:${ipKey(req.ip)}`,
    message = 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
    now = Date.now,
} = {}) {
    const entries = new Map();
    return (req, res, next) => {
        const time = now();
        for (const [key, value] of entries) {
            if (value.until <= time) entries.delete(key);
        }
        const rawKeys = keyFn(req);
        const keys = Array.isArray(rawKeys) ? rawKeys.filter(Boolean) : [rawKeys].filter(Boolean);
        for (const key of keys) {
            let entry = entries.get(key);
            if (!entry) {
                if (entries.size >= maxEntries) {
                    res.set('Retry-After', String(Math.max(1, Math.ceil(windowMs / 1000))));
                    return res.status(429).json({ error: message });
                }
                entry = { count: 0, until: time + windowMs };
                entries.set(key, entry);
            }
            if (++entry.count > limit) {
                res.set('Retry-After', String(Math.max(1, Math.ceil((entry.until - time) / 1000))));
                return res.status(429).json({ error: message });
            }
        }
        return next();
    };
}

module.exports = { createApiRateLimit };
