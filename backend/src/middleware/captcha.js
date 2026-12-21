const { randomInt, randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { ipKey } = require('./ipKey');

const TTL_MS = 5 * 60 * 1000;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MESSAGES = {
    CAPTCHA_REQUIRED: 'Vui lòng nhập mã xác nhận.',
    CAPTCHA_INVALID: 'Mã xác nhận không đúng hoặc đã hết hạn.',
};
// Digit outlines on a 20x32 grid, drawn as paths so rendering needs no system font.
// NOTE: Built-in image CAPTCHA is only a fallback when Cloudflare Turnstile is not configured.
// Do not rely on it alone to protect login lockout or OTP issuance.
const DIGITS = [
    'M10 2C1 2 1 30 10 30C19 30 19 2 10 2Z',
    'M4 9L11 2V30',
    'M3 9C3 0 17 0 17 9C17 15 8 22 3 30H18',
    'M3 5C10-1 20 4 15 12C13 15 9 16 8 16C13 16 18 18 17 24C16 32 6 32 3 27',
    'M14 30V2L2 22H19',
    'M17 2H5L4 15C10 11 18 14 17 22C16 31 6 32 3 27',
    'M15 3C7 5 3 13 3 21C3 34 17 33 17 22C17 13 6 13 3 21',
    'M3 2H17L8 30',
    'M10 2C2 2 2 16 10 16C18 16 18 2 10 2M10 16C1 16 1 30 10 30C19 30 19 16 10 16',
    'M17 11C14 19 3 19 3 10C3-1 17-1 17 11C17 20 13 28 5 30',
];
// Matched dark palette shared by both digits and noise so simple color/luminance thresholds cannot strip noise.
const INK_PALETTE = ['#1b1b1b', '#242024', '#1e252b', '#2b1e1e', '#232820'];
const pickInk = () => INK_PALETTE[randomInt(0, INK_PALETTE.length)];

function renderCaptcha(code) {
    const digits = [...code].map((digit, i) => {
        const tx = 12 + i * 27 + randomInt(-4, 5);
        const ty = 12 + randomInt(-6, 7);
        const rot = randomInt(-22, 23);
        const sx = (randomInt(88, 114) / 100).toFixed(2);
        const sy = (randomInt(88, 114) / 100).toFixed(2);
        const skew = randomInt(-12, 13);
        const width = (randomInt(24, 37) / 10).toFixed(1);
        return `<path d="${DIGITS[digit]}" stroke="${pickInk()}" stroke-width="${width}" transform="translate(${tx} ${ty}) rotate(${rot} 10 16) skewX(${skew}) scale(${sx} ${sy})"/>`;
    });
    const darkNoise = Array.from({ length: 7 }, () =>
        `<path d="M${randomInt(0, 35)} ${randomInt(0, 56)}Q${randomInt(35, 125)} ${randomInt(-18, 74)} ${randomInt(125, 160)} ${randomInt(0, 56)}" stroke="${pickInk()}" stroke-width="${(randomInt(12, 22) / 10).toFixed(1)}" opacity="0.85"/>`
    );
    const cuts = Array.from({ length: 4 }, () =>
        `<path d="M${randomInt(0, 30)} ${randomInt(4, 52)}Q${randomInt(45, 115)} ${randomInt(-10, 66)} ${randomInt(130, 160)} ${randomInt(4, 52)}" stroke="#f4ecd8" stroke-width="1.3"/>`
    );
    const dots = Array.from({ length: 18 }, () =>
        `<circle cx="${randomInt(4, 156)}" cy="${randomInt(4, 52)}" r="${(randomInt(8, 16) / 10).toFixed(1)}" fill="${pickInk()}" opacity="0.7"/>`
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="112" viewBox="0 0 160 56" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect width="160" height="56" fill="#f4ecd8"/>${digits.join('')}${darkNoise.join('')}${cuts.join('')}${dots.join('')}</svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
}

// Optional Cloudflare Turnstile verifier (activated when CAPTCHA_PROVIDER=turnstile and TURNSTILE_SECRET_KEY is set).
function createTurnstileVerifier({
    secretKey = process.env.TURNSTILE_SECRET_KEY,
    expectedHostname = process.env.TURNSTILE_HOSTNAME,
    fetchImpl = fetch,
    timeoutMs = 5000,
} = {}) {
    return {
        provider: 'turnstile',
        async issue() {
            return { provider: 'turnstile', siteKey: process.env.TURNSTILE_SITE_KEY || '' };
        },
        async verify(_captchaId, token, remoteIp) {
            if (!secretKey || typeof token !== 'string' || !token.trim() || token.length > 2048) return false;
            try {
                const body = new URLSearchParams({ secret: secretKey, response: token.trim() });
                if (remoteIp && remoteIp !== 'unknown') body.set('remoteip', remoteIp);
                const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body,
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (!response.ok) return false;
                const data = await response.json().catch(() => null);
                if (!data || data.success !== true) return false;
                if (expectedHostname && data.hostname !== expectedHostname) return false;
                return true;
            } catch {
                return false;
            }
        },
    };
}

// In-memory, single server. Multiple replicas would need a shared store.
function createCaptchaStore({
    ttlMs = TTL_MS, maxEntries = 10000, now = Date.now,
    generateCode = () => String(randomInt(0, 100000)).padStart(5, '0'),
} = {}) {
    const entries = new Map();
    return {
        provider: 'builtin',
        async issue() {
            const time = now();
            for (const [key, value] of entries) if (value.until <= time) entries.delete(key);
            // Full: drop the oldest, so a flood cannot stop everyone else from getting a captcha.
            if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
            const captchaId = randomUUID();
            const code = generateCode();
            entries.set(captchaId, { code, until: time + ttlMs });
            return { captchaId, image: `data:image/png;base64,${(await renderCaptcha(code)).toString('base64')}` };
        },
        verify(captchaId, answer) {
            const entry = entries.get(captchaId);
            entries.delete(captchaId);
            return Boolean(entry) && entry.until > now() && entry.code === answer;
        },
    };
}

function createConfiguredCaptchaStore(options) {
    if (process.env.CAPTCHA_PROVIDER === 'turnstile' && process.env.TURNSTILE_SECRET_KEY) {
        return createTurnstileVerifier();
    }
    return createCaptchaStore(options);
}

// Failed logins per email and per IP, counted the same whether or not the account exists.
function createLoginFailureTracker({ threshold = 2, windowMs = FAILURE_WINDOW_MS, maxEntries = 10000, now = Date.now } = {}) {
    const entries = new Map();
    const keys = (email, ip) => [`email:${email}`, `ip:${ipKey(ip)}`];
    const prune = () => {
        const time = now();
        for (const [key, value] of entries) if (value.until <= time) entries.delete(key);
    };
    return {
        // A full tracker cannot record a new key, so it demands a captcha (fail closed).
        required(email, ip) {
            prune();
            return keys(email, ip).some(key => entries.has(key) ? entries.get(key).count >= threshold : entries.size >= maxEntries);
        },
        record(email, ip) {
            prune();
            for (const key of keys(email, ip)) {
                if (!entries.has(key) && entries.size >= maxEntries) continue;
                // The window runs from the first failure; later (refunded) attempts must not extend it.
                const entry = entries.get(key);
                entries.set(key, { count: (entry?.count || 0) + 1, until: entry?.until ?? now() + windowMs });
            }
        },
        // Clears the email; the IP only gets back the attempt that just succeeded.
        succeed(email, ip) {
            const [emailKey, ipKeyValue] = keys(email, ip);
            entries.delete(emailKey);
            const entry = entries.get(ipKeyValue);
            if (entry && --entry.count <= 0) entries.delete(ipKeyValue);
        },
    };
}

async function passesCaptcha(store, req, res) {
    const { captchaId, captcha } = req.body;
    const isTurnstile = store.provider === 'turnstile';
    let code;
    if ((!isTurnstile && !captchaId) || !captcha) code = 'CAPTCHA_REQUIRED';
    else if (!await store.verify(captchaId, captcha, ipKey(req.ip))) code = 'CAPTCHA_INVALID';
    if (code) res.status(400).json({ error: MESSAGES[code], code });
    return !code;
}

const requireCaptcha = (store) => async (req, res, next) => {
    try {
        if (await passesCaptcha(store, req, res)) next();
    } catch (error) { next(error); }
};

const loginCaptcha = (store, tracker) => async (req, res, next) => {
    try {
        const { email } = req.body; // lowercased by the login schema
        if (tracker.required(email, req.ip) && !await passesCaptcha(store, req, res)) return;
        // Counted before the password check so a parallel burst cannot skip the captcha; success refunds it.
        tracker.record(email, req.ip);
        req.loginAttempt = {
            captchaNeeded: () => tracker.required(email, req.ip),
            succeeded: () => tracker.succeed(email, req.ip),
        };
        next();
    } catch (error) { next(error); }
};

module.exports = {
    createCaptchaStore,
    createTurnstileVerifier,
    createConfiguredCaptchaStore,
    createLoginFailureTracker,
    requireCaptcha,
    loginCaptcha,
};
