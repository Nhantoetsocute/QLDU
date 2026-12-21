const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET ||= 'auth-audit-fixes-test-secret-at-least-32-bytes';

const auth = require('../src/config/auth');
const createAuthRateLimit = require('../src/middleware/authRateLimit');
const { createApiRateLimit } = require('../src/middleware/apiRateLimit');
const { createChatRateLimit } = require('../src/middleware/chatRateLimit');
const { createAuthMiddleware } = require('../src/middleware/authMiddleware');
const { createTurnstileVerifier } = require('../src/middleware/captcha');
const { createLoginService } = require('../src/services/loginService');
const { createPasswordChangeService } = require('../src/services/passwordChangeService');
const { createOtpService, MAX_DAILY_ISSUES, ISSUE_WINDOW_MS } = require('../src/services/otpService');
const { createVault } = require('../src/security/cryptoVault');
const { createDataFields } = require('../src/security/dataFields');

const vault = createVault({
    version: 1,
    activeKeyId: 'audit-test',
    encryptionKeys: { 'audit-test': Buffer.alloc(32, 31).toString('base64') },
    otpKey: Buffer.alloc(32, 32).toString('base64'),
    indexKey: Buffer.alloc(32, 33).toString('base64'),
});
const fields = createDataFields(vault);

test('auth rate limit isolates (email, IP) pairs across IPs and separates login from password recovery', async (t) => {
    const email = 'victim@example.invalid';
    const userClear = { UserId: 42, UserCode: 'USR00000042', UserName: 'Victim', Email: email, PasswordHash: bcrypt.hashSync('correct long passphrase', 10), Phone: null, AvatarUrl: null, IsActive: 1 };
    const storedUser = { ...fields.protectRow('Users', userClear, { allowPlaintext: true }), EmailLookup: fields.userLookups(userClear).EmailLookup, IsActive: 1, TokenVersion: 0 };

    const dbPath = require.resolve('../src/config/db');
    const authRoutesPath = require.resolve('../src/routes/authRoutes');
    const authCtrlPath = require.resolve('../src/controllers/authController');
    const captchaPath = require.resolve('../src/middleware/captcha');
    const prevCache = new Map([dbPath, authRoutesPath, authCtrlPath, captchaPath].map(p => [p, require.cache[p]]));

    const fakeConn = {
        beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
        execute: async (sql, args) => {
            if (sql.startsWith('SELECT UserId, UserCode')) return [args[0] === storedUser.EmailLookup ? [{ ...storedUser }] : [], []];
            if (sql.startsWith('SELECT UserId, IsActive, OTPIssueCount')) return [[], []];
            if (sql.startsWith('SELECT UserId, IsActive, OTPHash')) return [[], []];
            if (sql.startsWith('SELECT NOW(3)')) return [[{ LoginNow: new Date() }], []];
            if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }, []];
            return [[], []];
        },
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getConnection: async () => fakeConn, execute: fakeConn.execute } };
    delete require.cache[authRoutesPath];
    delete require.cache[authCtrlPath];
    const captchaMod = require('../src/middleware/captcha');
    const origCreateStore = captchaMod.createCaptchaStore;
    captchaMod.createCaptchaStore = (opts) => origCreateStore({ ...opts, generateCode: () => '54321' });

    t.after(() => {
        captchaMod.createCaptchaStore = origCreateStore;
        for (const [p, entry] of prevCache) {
            if (entry) require.cache[p] = entry; else delete require.cache[p];
        }
    });

    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(express.json());
    app.use('/api/auth', require('../src/routes/authRoutes'));
    app.use(require('../src/middleware/securityErrors'));
    const srv = http.createServer(app);
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    t.after(async () => { srv.closeAllConnections(); await new Promise(resolve => srv.close(resolve)); });

    const base = `http://127.0.0.1:${srv.address().port}/api/auth`;
    const post = async (urlPath, body, ip) => {
        const r = await fetch(base + urlPath, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
            body: JSON.stringify(body),
        });
        return { status: r.status, body: await r.json() };
    };
    const solve = async (ip) => {
        const r = await fetch(base + '/captcha', { headers: { 'X-Forwarded-For': ip } });
        const data = await r.json();
        return { captchaId: data.captchaId, captcha: '54321' };
    };

    // Attacker on IP A sends 20 login POSTs targeting victim@example.invalid.
    let saw429FromA = false;
    for (let i = 0; i < 20; i++) {
        const res = await post('/login', { email, password: 'wrong' }, '10.9.0.1');
        if (res.status === 429) saw429FromA = true;
    }
    assert.equal(saw429FromA, true, 'IP A must be rate-limited after burst');

    // Victim on IP B must NOT receive 429 on login, forgot-password, verify-otp, or reset-password.
    const ipBLogin = await post('/login', { email, password: 'wrong', ...await solve('10.9.0.2') }, '10.9.0.2');
    assert.notEqual(ipBLogin.status, 429);

    const ipBForgot = await post('/forgot-password', { email, ...await solve('10.9.0.2') }, '10.9.0.2');
    assert.equal(ipBForgot.status, 200);

    const ipBVerify = await post('/verify-otp', { email, otp: '000000' }, '10.9.0.2');
    assert.equal(ipBVerify.status, 400);

    const ipBReset = await post('/reset-password', { email, otp: '000000', newPassword: 'unique long passphrase 2026' }, '10.9.0.2');
    assert.notEqual(ipBReset.status, 429);

    // Even on IP A itself, hitting /login 429 must NOT block /forgot-password or /verify-otp (isolated buckets).
    const ipAForgot = await post('/forgot-password', { email, ...await solve('10.9.0.1') }, '10.9.0.1');
    assert.equal(ipAForgot.status, 200);
    const ipAVerify = await post('/verify-otp', { email, otp: '000000' }, '10.9.0.1');
    assert.equal(ipAVerify.status, 400);
});

test('Cloudflare Turnstile verifier validates token, hostname, and fails closed on errors', async () => {
    const calls = [];
    const verifier = createTurnstileVerifier({
        secretKey: 'turnstile-secret-test',
        expectedHostname: 'api.example.com',
        fetchImpl: async (url, init) => {
            calls.push({ url, body: init.body.toString() });
            const token = new URLSearchParams(init.body.toString()).get('response');
            if (token === 'ok-token') return { ok: true, json: async () => ({ success: true, hostname: 'api.example.com' }) };
            if (token === 'wrong-host') return { ok: true, json: async () => ({ success: true, hostname: 'evil.example' }) };
            if (token === 'net-err') throw new Error('offline');
            return { ok: true, json: async () => ({ success: false }) };
        },
    });
    assert.equal(await verifier.verify(undefined, 'ok-token', '198.51.100.1'), true);
    assert.equal(await verifier.verify(undefined, 'wrong-host', '198.51.100.1'), false);
    assert.equal(await verifier.verify(undefined, 'bad-token', '198.51.100.1'), false);
    assert.equal(await verifier.verify(undefined, 'net-err', '198.51.100.1'), false);
    assert.equal(await verifier.verify(undefined, '', '198.51.100.1'), false);
    assert.ok(calls[0].body.includes('remoteip=198.51.100.1'));
});

test('otpService enforces a DB-persisted daily issue cap per account and resets after 24h', async () => {
    let time = Date.UTC(2026, 11, 21, 10, 0, 0);
    const user = { UserId: 7, IsActive: 1, OTPHash: null, OTPExpiry: null, OTPAttempts: 0, OTPIssueCount: 0, OTPIssueWindowStart: null };
    const pool = {
        getConnection: async () => ({
            beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
            execute: async (sql, args) => {
                if (sql.startsWith('SELECT UserId, IsActive, OTPIssueCount')) return [[{ ...user }]];
                if (sql.startsWith('UPDATE Users SET OTPCode = NULL')) {
                    user.OTPHash = args[0];
                    user.OTPExpiry = args[1];
                    user.OTPAttempts = 0;
                    user.OTPIssueCount = args[2];
                    user.OTPIssueWindowStart = args[3];
                    return [{ affectedRows: 1 }];
                }
                throw new Error(`Unexpected SQL: ${sql}`);
            },
        }),
    };
    const svc = createOtpService({ pool, vault, now: () => time, randomCode: () => '123456' });

    for (let i = 1; i <= MAX_DAILY_ISSUES; i++) {
        const issued = await svc.issue('user@example.invalid');
        assert.ok(issued, `issue #${i} should succeed`);
        assert.equal(user.OTPIssueCount, i);
    }
    // 6th issue within 24h must be refused (returns null so controller still gives generic message).
    assert.equal(await svc.issue('user@example.invalid'), null);
    assert.equal(user.OTPIssueCount, MAX_DAILY_ISSUES);

    // After 24h window expires, issuing is allowed again and count resets to 1.
    time += ISSUE_WINDOW_MS;
    const nextDay = await svc.issue('user@example.invalid');
    assert.ok(nextDay);
    assert.equal(user.OTPIssueCount, 1);
});

test('forgotPassword responds before SMTP finishes and still revokes OTP on send failure', async (t) => {
    const dbPath = require.resolve('../src/config/db');
    const authCtrlPath = require.resolve('../src/controllers/authController');
    const emailSvcPath = require.resolve('../src/services/emailService');
    const prevCache = new Map([dbPath, authCtrlPath, emailSvcPath].map(p => [p, require.cache[p]]));

    let revoked = false;
    const userClear = { UserId: 9, UserCode: 'USR00000009', UserName: 'A', Email: 'slow@example.invalid', PasswordHash: 'h', Phone: null, AvatarUrl: null, IsActive: 1 };
    const stored = { UserId: 9, IsActive: 1, OTPHash: null, OTPExpiry: null, OTPAttempts: 0, OTPIssueCount: 0, OTPIssueWindowStart: null };
    const fakePool = {
        execute: async (sql) => {
            if (sql.startsWith('UPDATE Users SET OTPHash = NULL')) revoked = true;
            return [{ affectedRows: 1 }];
        },
        getConnection: async () => ({
            beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
            execute: async (sql, args) => {
                if (sql.startsWith('SELECT UserId, IsActive, OTPIssueCount')) return [[{ ...stored }]];
                if (sql.startsWith('UPDATE Users SET OTPCode = NULL')) { stored.OTPHash = args[0]; return [{ affectedRows: 1 }]; }
                return [[], []];
            },
        }),
    };
    let finishSend;
    const sendPromise = new Promise(resolve => { finishSend = resolve; });
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakePool };
    require.cache[emailSvcPath] = { id: emailSvcPath, filename: emailSvcPath, loaded: true, exports: { sendOTP: () => sendPromise } };
    delete require.cache[authCtrlPath];

    t.after(() => {
        for (const [p, entry] of prevCache) {
            if (entry) require.cache[p] = entry; else delete require.cache[p];
        }
    });

    const authController = require('../src/controllers/authController');
    let responded = false;
    const res = { json() { responded = true; } };
    // Even though sendOTP has NOT resolved yet, forgotPassword must resolve and respond immediately!
    await authController.forgotPassword({ body: { email: userClear.Email } }, res, (e) => { throw e; });
    assert.equal(responded, true, 'response must not wait for SMTP');
    assert.equal(revoked, false);

    // When SMTP later fails (returns false), the issued OTP must be revoked.
    finishSend(false);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(revoked, true, 'OTP must be revoked when async SMTP fails');
});

test('loginService and passwordChangeService never hold a DB connection while running bcrypt', async () => {
    let activeConnections = 0;
    let connsDuringCompare = -1;
    let connsDuringHash = -1;

    const clear = { UserId: 7, UserCode: 'USR00000007', UserName: 'Test', Email: 'u@example.invalid', PasswordHash: 'old-hash', Phone: null, AvatarUrl: null, IsActive: 1 };
    const user = { ...fields.protectRow('Users', clear, { allowPlaintext: true }), EmailLookup: fields.userLookups(clear).EmailLookup, IsActive: 1, TokenVersion: 0, FailedLoginAttempts: 0, FirstFailedLoginAt: null, LastFailedLoginAt: null, LockedUntil: null, LoginLockDurationSeconds: 0 };

    const makePool = () => ({
        getConnection: async () => {
            activeConnections++;
            return {
                beginTransaction: async () => {},
                commit: async () => {},
                rollback: async () => {},
                release: () => { activeConnections--; },
                execute: async (sql, args) => {
                    if (sql.startsWith('SELECT UserId')) return [[{ ...user }]];
                    if (sql.startsWith('SELECT NOW(3)')) return [[{ LoginNow: new Date() }]];
                    if (sql.startsWith('UPDATE Users SET PasswordHash')) { user.PasswordHash = args[0]; return [{ affectedRows: 1 }]; }
                    return [{ affectedRows: 1 }];
                },
            };
        },
    });

    const loginSvc = createLoginService({
        pool: makePool(),
        vault,
        dummyHash: 'dummy',
        comparePassword: async (c, h) => { connsDuringCompare = activeConnections; return c === h; },
        hashPassword: async () => { connsDuringHash = activeConnections; return 'upgraded-hash'; },
        needsRehash: () => true,
    });
    const loginRes = await loginSvc.authenticate('u@example.invalid', 'old-hash');
    assert.equal(loginRes.ok, true);
    assert.equal(connsDuringCompare, 0, 'login comparePassword must run outside DB transaction');
    assert.equal(connsDuringHash, 0, 'login hashPassword must run outside DB transaction');
    assert.equal(activeConnections, 0);

    connsDuringCompare = -1;
    connsDuringHash = -1;
    const pwSvc = createPasswordChangeService({
        pool: makePool(),
        comparePassword: async (c, h) => { connsDuringCompare = activeConnections; return c === h; },
        hashPassword: async () => { connsDuringHash = activeConnections; return 'brand-new-hash'; },
        checkPassword: async () => {},
    });
    const changed = await pwSvc.change(7, 'upgraded-hash', 'a brand new unique passphrase');
    assert.equal(changed, true);
    assert.equal(connsDuringCompare, 0, 'passwordChange comparePassword must run outside DB transaction');
    assert.equal(connsDuringHash, 0, 'passwordChange hashPassword must run outside DB transaction');
    assert.equal(activeConnections, 0);
});

test('authRateLimit and apiRateLimit evict oldest key when full instead of 429-blocking new clients', () => {
    const authLim = createAuthRateLimit({ limit: 5, maxEntries: 2 });
    const apiLim = createApiRateLimit({ limit: 5, maxEntries: 2 });
    const call = (mw, ip) => {
        let status = 200;
        const res = { set() {}, status(c) { status = c; return this; }, json() {} };
        mw({ ip, body: {} }, res, () => {});
        return status;
    };
    for (const mw of [authLim, apiLim]) {
        assert.equal(call(mw, '10.0.0.1'), 200);
        assert.equal(call(mw, '10.0.0.2'), 200);
        assert.equal(call(mw, '10.0.0.3'), 200, 'new client must not be blocked when map reaches maxEntries');
    }
});

test('chatRateLimit enforces per-user daily ceiling and global daily ceiling and resets after 24h', () => {
    let time = 1000;
    const limiter = createChatRateLimit({ max: 10, windowMs: 60_000, dailyUserMax: 2, dailyGlobalMax: 3, dailyWindowMs: 86_400_000, now: () => time });
    const call = (userId) => {
        let status = 200;
        const res = { set() {}, status(c) { status = c; return this; }, json() {} };
        limiter({ ip: '127.0.0.1', user: { userId } }, res, () => {});
        return status;
    };
    assert.equal(call(1), 200);
    assert.equal(call(1), 200);
    assert.equal(call(1), 429, 'user 1 hits dailyUserMax=2');
    assert.equal(call(2), 200, 'user 2 still within global cap (3rd global message)');
    assert.equal(call(3), 429, 'user 3 hits dailyGlobalMax=3');

    time += 86_400_000;
    assert.equal(call(1), 200, 'quotas reset after 24h');
});

test('uploadAvatar removes previous own avatar file after DB update and ignores foreign paths', async (t) => {
    const avatarsDir = path.join(__dirname, '../public/avatars');
    await fs.mkdir(avatarsDir, { recursive: true });
    const oldFile = `avatar_777_old_${Date.now()}.webp`;
    const newFile = `avatar_777_new_${Date.now()}.webp`;
    const foreignFile = `avatar_888_other_${Date.now()}.webp`;
    await fs.writeFile(path.join(avatarsDir, oldFile), 'old');
    await fs.writeFile(path.join(avatarsDir, newFile), 'new');
    await fs.writeFile(path.join(avatarsDir, foreignFile), 'foreign');
    t.after(async () => {
        for (const f of [oldFile, newFile, foreignFile]) await fs.unlink(path.join(avatarsDir, f)).catch(() => {});
    });

    const dbPath = require.resolve('../src/config/db');
    const userCtrlPath = require.resolve('../src/controllers/userController');
    const prevDb = require.cache[dbPath];
    const prevCtrl = require.cache[userCtrlPath];
    let currentStored = `/avatars/${oldFile}`;
    require.cache[dbPath] = {
        id: dbPath, filename: dbPath, loaded: true,
        exports: {
            execute: async (sql, args) => {
                if (sql.startsWith('SELECT AvatarUrl')) return [[{ AvatarUrl: currentStored }]];
                if (sql.startsWith('UPDATE Users SET AvatarUrl')) { currentStored = args[0]; return [{ affectedRows: 1 }]; }
                return [[], []];
            },
        },
    };
    delete require.cache[userCtrlPath];
    t.after(() => {
        if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
        if (prevCtrl) require.cache[userCtrlPath] = prevCtrl; else delete require.cache[userCtrlPath];
    });

    const userController = require('../src/controllers/userController');
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; } };
    await userController.uploadAvatar({ user: { userId: 777 }, file: { filename: newFile }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    await assert.rejects(fs.access(path.join(avatarsDir, oldFile)), { code: 'ENOENT' });

    // Even if DB somehow held another user's avatar path, uploadAvatar must NOT delete foreign files.
    currentStored = `/avatars/${foreignFile}`;
    await userController.uploadAvatar({ user: { userId: 777 }, file: { filename: newFile }, headers: {} }, res);
    await fs.access(path.join(avatarsDir, foreignFile));
});

test('logout increments TokenVersion and immediately revokes previously issued JWTs', async () => {
    let tokenVersion = 0;
    const oldToken = auth.signToken({ userId: 7 }, 'pw-hash', tokenVersion);
    const mw = createAuthMiddleware({
        getUser: async () => ({ UserId: 7, IsActive: 1, PasswordHash: 'pw-hash', TokenVersion: tokenVersion }),
    });
    const check = async (token) => {
        let passed = false, code = 200;
        const res = { set() {}, status(c) { code = c; return this; }, json() {} };
        await mw({ headers: { authorization: `Bearer ${token}` } }, res, () => { passed = true; });
        return { passed, code };
    };

    assert.equal((await check(oldToken)).passed, true);

    // Simulate POST /api/auth/logout incrementing TokenVersion.
    tokenVersion += 1;
    const revoked = await check(oldToken);
    assert.equal(revoked.passed, false);
    assert.equal(revoked.code, 401);

    // A fresh login after logout receives a token signed with the new TokenVersion and succeeds.
    const freshToken = auth.signToken({ userId: 7 }, 'pw-hash', tokenVersion);
    assert.equal((await check(freshToken)).passed, true);
});
