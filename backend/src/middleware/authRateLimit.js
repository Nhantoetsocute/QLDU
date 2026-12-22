// IP and (email, IP) pair protection for a single server. Use a shared gateway limit for multiple replicas.
// Never rate-limit by email alone across all IPs, or an attacker from IP A could 429 a victim on IP B.
const { ipKey } = require('./ipKey');

module.exports = function createAuthRateLimit({
    limit = 20,
    pairLimit = limit,
    windowMs = 15 * 60 * 1000,
    maxEntries = 10000,
    now = Date.now,
} = {}) {
    const entries = new Map();
    return (req, res, next) => {
        const time = now();
        for (const [key, value] of entries) if (value.until <= time) entries.delete(key);
        const ip = ipKey(req.ip);
        const checks = [[`ip:${ip}`, limit]];
        if (typeof req.body?.email === 'string' && req.body.email.length <= 190) {
            const email = req.body.email.trim().toLowerCase();
            if (email) checks.push([`pair:${ip}:${email}`, pairLimit]);
        }
        const counted = [];
        for (const [key, keyLimit] of checks) {
            let entry = entries.get(key);
            if (!entry) {
                // Full: evict the oldest entry so a flood cannot 429 all new legitimate clients.
                while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
                entry = { count: 0, until: time + windowMs };
                entries.set(key, entry);
            }
            if (++entry.count > keyLimit) {
                // A refused request must not use up the IP's allowance shared with other accounts.
                for (const earlier of counted) earlier.count--;
                res.set('Retry-After', String(Math.max(1, Math.ceil((entry.until - time) / 1000))));
                return res.status(429).json({ error: 'Quá nhiều yêu cầu xác thực. Vui lòng thử lại sau.' });
            }
            counted.push(entry);
        }
        // Lets the handler give this request back; the last limiter on a route wins.
        // It holds the entries themselves, so a newer window is never touched.
        req.refundRateLimit = () => { for (const entry of counted.splice(0)) entry.count--; };
        return next();
    };
};
