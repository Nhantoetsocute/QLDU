// Checks a published backend from outside: node scripts/check-public-security.js https://<name>.trycloudflare.com
// Run it only against your own server; the last check deliberately exhausts the rate limit.
const { randomBytes } = require('node:crypto');

const EXPECTED_HEADERS = {
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
};

async function runChecks(baseUrl, { request = fetch, log = console.log } = {}) {
    const base = new URL(baseUrl);
    let failures = 0;
    const send = async (path, { body, headers, ...options } = {}, origin = base.origin) => {
        const response = await request(origin + path, {
            redirect: 'manual',
            signal: AbortSignal.timeout(15_000),
            ...options,
            ...(body !== undefined && { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
            headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
        });
        const data = await response.json().catch(() => ({}));
        return { status: response.status, headers: response.headers, code: data.code, captchaRequired: data.captchaRequired };
    };
    // Each check returns null on success, or a short reason.
    const check = async (name, run) => {
        let reason;
        try { reason = await run(); }
        catch (error) { reason = error.cause?.code || error.code || error.name; }
        if (reason) failures++;
        log(reason ? `FAIL  ${name} (${reason})` : `PASS  ${name}`);
    };
    const expectStatus = (name, status, path, options) => check(name, async () => {
        const response = await send(path, options);
        return response.status === status ? null : `HTTP ${response.status}`;
    });

    let health;
    await check('Health trả 200 qua HTTPS', async () => {
        health = await send('/api/health');
        if (base.protocol !== 'https:') return 'URL không phải https';
        return health.status === 200 ? null : `HTTP ${health.status}`;
    });
    await check('HTTP thường không được phục vụ', async () => {
        try {
            const { status } = await send('/api/health', {}, `http://${base.host}`);
            return status === 426 || (status >= 300 && status < 400) ? null : `HTTP ${status}`;
        } catch (error) {
            if (error.cause?.code === 'ECONNREFUSED') return null;
            throw error;
        }
    });
    await check('Đủ security header, không lộ X-Powered-By', async () => {
        if (!health) return 'không có phản hồi health';
        const wrong = Object.entries(EXPECTED_HEADERS).filter(([name, value]) => health.headers.get(name) !== value).map(([name]) => name);
        if (!health.headers.get('strict-transport-security')) wrong.push('strict-transport-security');
        if (!health.headers.get('cache-control')?.includes('no-store')) wrong.push('cache-control');
        if (health.headers.get('x-powered-by')) wrong.push('x-powered-by');
        return wrong.length ? wrong.join(', ') : null;
    });
    await expectStatus('Route riêng tư không token trả 401', 401, '/api/user/profile');
    await expectStatus('GET /.env trả 404', 404, '/.env');
    await expectStatus('POST không phải JSON trả 415', 415, '/api/cart', { body: 'x', headers: { 'Content-Type': 'text/plain' } });
    await expectStatus('Body quá 64 KB trả 413', 413, '/api/cart', { body: { padding: 'x'.repeat(70 * 1024) } });

    const email = `check-${randomBytes(8).toString('hex')}@example.invalid`;
    const password = randomBytes(18).toString('base64url');
    await check('Đăng ký thiếu captcha bị từ chối', async () => {
        const { status, code } = await send('/api/auth/register', { body: { userName: 'Security check', email, password } });
        return code === 'CAPTCHA_REQUIRED' ? null : `HTTP ${status} ${code || ''}`.trim();
    });
    await check('Đăng nhập sai 2 lần thì bị yêu cầu captcha', async () => {
        const responses = [];
        for (let i = 0; i < 3; i++) responses.push(await send('/api/auth/login', { body: { email, password } }));
        const demanded = response => response.code === 'CAPTCHA_REQUIRED';
        // Earlier attempts may already be refused when this IP failed recently.
        return demanded(responses[2]) && responses.slice(0, 2).every(r => r.status === 401 || demanded(r))
            ? null : `HTTP ${responses.map(r => r.status).join(', ')}`;
    });
    // Last on purpose: it uses up this IP's request budget for a minute.
    await check('Giới hạn tần suất không bị né bằng X-Forwarded-For giả', async () => {
        for (let batch = 0; batch < 10; batch++) {
            const responses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
                send('/api/health', { headers: { 'X-Forwarded-For': `198.51.100.${batch * 20 + i + 1}` } })));
            if (responses.some(response => response.status === 429)) return null;
        }
        return 'không gặp 429 sau 200 request';
    });
    return failures;
}

if (require.main === module) {
    const [url] = process.argv.slice(2);
    if (!url || !URL.canParse(url)) {
        console.error('Cách dùng: node scripts/check-public-security.js <base-url>');
        process.exitCode = 2;
    } else {
        runChecks(url).then(failures => {
            console.log(failures ? `\n${failures} kiểm tra không đạt.` : '\nTất cả kiểm tra đều đạt.');
            process.exitCode = failures ? 1 : 0;
        });
    }
}

module.exports = { runChecks };
