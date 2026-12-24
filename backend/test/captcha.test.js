const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const bcrypt = require('bcryptjs');
const sharp = require('sharp');
const captchaModule = require('../src/middleware/captcha');
const { createDataFields } = require('../src/security/dataFields');

const { createCaptchaStore, createLoginFailureTracker } = captchaModule;

test('captcha image is a PNG; wrong, expired and reused answers are rejected', async () => {
    let time = 1000;
    const store = createCaptchaStore({ ttlMs: 5000, now: () => time, generateCode: () => '01234' });
    const first = await store.issue();
    assert.match(first.image, /^data:image\/png;base64,/);
    const png = Buffer.from(first.image.split(',')[1], 'base64');
    assert.equal((await sharp(png).metadata()).format, 'png');
    const { channels } = await sharp(png).stats();
    assert.ok(channels[0].min < 100 && channels[0].max > 200, 'digits were drawn on the background');

    assert.equal(store.verify(first.captchaId, '99999'), false);
    assert.equal(store.verify(first.captchaId, '01234'), false, 'a failed attempt consumes the captcha');
    const second = await store.issue();
    assert.equal(store.verify(second.captchaId, '01234'), true);
    assert.equal(store.verify(second.captchaId, '01234'), false);
    const third = await store.issue();
    time += 5000;
    assert.equal(store.verify(third.captchaId, '01234'), false);
    assert.equal(store.verify('unknown', '01234'), false);
});

test('captcha store is bounded, drops the oldest and frees expired entries', async () => {
    let time = 0;
    const store = createCaptchaStore({ ttlMs: 10, maxEntries: 1, now: () => time });
    const first = await store.issue();
    const second = await store.issue();
    assert.equal(store.verify(first.captchaId, '01234'), false, 'the oldest entry is dropped when full');
    assert.ok(second.captchaId);
    time = 10;
    assert.ok(await store.issue());
});

test('failure tracker counts per email and IP, expires, and fails closed when full', () => {
    let time = 0;
    const tracker = createLoginFailureTracker({ windowMs: 100, maxEntries: 4, now: () => time });
    tracker.record('a@x.invalid', '1');
    assert.equal(tracker.required('a@x.invalid', '1'), false);
    tracker.record('a@x.invalid', '1');
    assert.equal(tracker.required('a@x.invalid', '2'), true);
    assert.equal(tracker.required('b@x.invalid', '1'), true);
    tracker.record('a@x.invalid', '1');
    tracker.succeed('a@x.invalid', '1');
    assert.equal(tracker.required('a@x.invalid', '2'), false, 'success clears the email');
    assert.equal(tracker.required('b@x.invalid', '1'), true, 'success keeps the earlier IP failures');
    time = 100;
    assert.equal(tracker.required('b@x.invalid', '1'), false);
    tracker.record('c@x.invalid', '3');
    tracker.record('d@x.invalid', '4');
    assert.equal(tracker.required('e@x.invalid', '5'), true);
});

test('login verifies an unasked-for captcha, and does not reject a wrong or missing one', async () => {
    const store = createCaptchaStore({ generateCode: () => '12345' });
    for (const [answer, passed] of [['12345', true], ['00000', false], [undefined, false]]) {
        const { captchaId } = await store.issue();
        const req = { ip: '1', body: { email: 'a@x.invalid', ...(answer && { captchaId, captcha: answer }) } };
        let continued = false;
        captchaModule.loginCaptcha(store, createLoginFailureTracker())(req, {}, () => { continued = true; });
        assert.deepEqual([continued, req.loginAttempt.captchaPassed], [true, passed]);
    }
});

// HTTP wiring: real router, fake database, known captcha code.
const PASSWORD = 'a correct horse passphrase';
const fields = createDataFields(require('../src/security/cryptoVault'));
const clear = { UserId: 7, UserCode: 'USR00000007', UserName: 'Test', Email: 'exists@example.invalid', PasswordHash: bcrypt.hashSync(PASSWORD, 10), Phone: null, AvatarUrl: null, IsActive: 1 };
const user = { ...fields.protectRow('Users', clear, { allowPlaintext: true }), EmailLookup: fields.userLookups(clear).EmailLookup, IsActive: 1 };
let dbCalls = 0;
const connection = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
    execute: async (sql, args) => {
        dbCalls++;
        if (sql.startsWith('SELECT UserId, UserCode')) return [args[0] === user.EmailLookup ? [{ ...user }] : [], []];
        if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }, []];
        return [[], []];
    },
};
const dbPath = require.resolve('../src/config/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getConnection: async () => connection, execute: connection.execute } };
captchaModule.createCaptchaStore = (options) => createCaptchaStore({ ...options, generateCode: () => '12345' });
process.env.JWT_SECRET ||= 'captcha-test-only-secret-at-least-32-bytes';

async function server(t) {
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(require('../src/middleware/securityHeaders'), express.json());
    app.use('/api/auth', require('../src/routes/authRoutes'));
    app.use(require('../src/middleware/securityErrors'));
    const listener = http.createServer(app);
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    t.after(async () => { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); });
    const base = `http://127.0.0.1:${listener.address().port}/api/auth`;
    const send = async (path, body, ip) => {
        const response = await fetch(base + path, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
            body: body && JSON.stringify(body),
        });
        return { status: response.status, headers: response.headers, ...await response.json() };
    };
    const solve = async (ip) => ({ captchaId: (await send('/captcha', null, ip)).captchaId, captcha: '12345' });
    return { send, solve };
}

test('HTTP captcha: required where promised, single use, and never reaching lockout when rejected', async (t) => {
    const { send, solve } = await server(t);
    const registration = { userName: 'New', email: 'new@example.invalid', password: 'another long passphrase 2026' };

    const issued = await send('/captcha', null, '10.0.0.1');
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get('cache-control'), 'no-store');

    dbCalls = 0;
    for (const [path, body] of [['/register', registration], ['/forgot-password', { email: 'exists@example.invalid' }]]) {
        let response = await send(path, body, '10.0.0.2');
        assert.deepEqual([response.status, response.code], [400, 'CAPTCHA_REQUIRED']);
        response = await send(path, { ...body, captchaId: (await solve('10.0.0.2')).captchaId, captcha: '00000' }, '10.0.0.2');
        assert.deepEqual([response.status, response.code], [400, 'CAPTCHA_INVALID']);
    }
    assert.equal(dbCalls, 0);

    const solved = await solve('10.0.0.3');
    assert.equal((await send('/forgot-password', { email: 'nobody@example.invalid', ...solved }, '10.0.0.3')).status, 200);
    assert.equal((await send('/forgot-password', { email: 'nobody@example.invalid', ...solved }, '10.0.0.3')).code, 'CAPTCHA_INVALID');

    for (const [email, ip] of [['exists@example.invalid', '10.0.1.1'], ['missing@example.invalid', '10.0.1.2']]) {
        const body = { email, password: 'wrong' };
        const first = await send('/login', body, ip);
        assert.deepEqual([first.status, first.captchaRequired], [401, undefined]);
        const second = await send('/login', body, ip);
        assert.deepEqual([second.status, second.captchaRequired], [401, true]);
        dbCalls = 0;
        const third = await send('/login', body, ip);
        assert.deepEqual([third.status, third.code], [400, 'CAPTCHA_REQUIRED']);
        assert.equal((await send('/login', { ...body, captchaId: 'nope', captcha: '12345' }, ip)).code, 'CAPTCHA_INVALID');
        assert.equal(dbCalls, 0, 'a captcha rejection never reaches loginService');
        const passed = await send('/login', { ...body, ...await solve(ip) }, ip);
        assert.equal(passed.status, 401);
        assert.ok(dbCalls > 0);
    }
});

test('HTTP captcha: a successful login clears the email counter', async (t) => {
    const { send, solve } = await server(t);
    const email = 'exists@example.invalid';
    // The previous test left failures for this email, so this login needs a captcha.
    const good = await send('/login', { email, password: PASSWORD, ...await solve('10.0.2.1') }, '10.0.2.1');
    assert.equal(good.status, 200);
    const next = await send('/login', { email, password: 'wrong' }, '10.0.2.2');
    assert.deepEqual([next.status, next.captchaRequired], [401, undefined]);
});

test('HTTP captcha endpoint is rate limited per IP', async (t) => {
    const { send } = await server(t);
    let response;
    for (let i = 0; i <= 30; i++) response = await send('/captcha', null, '10.0.3.1');
    assert.equal(response.status, 429);
});

test('refunded logins do not extend the failure window', () => {
    let time = 0;
    const tracker = createLoginFailureTracker({ windowMs: 100, now: () => time });
    tracker.record('a@x.invalid', '1');
    tracker.record('b@x.invalid', '1');
    for (time = 60; time <= 90; time += 30) { tracker.record('me@x.invalid', '1'); tracker.succeed('me@x.invalid', '1'); }
    time = 100;
    assert.equal(tracker.required('me@x.invalid', '1'), false);
});

test('IPv6 clients are limited per /64, IPv4 per address', () => {
    const { ipKey } = require('../src/middleware/ipKey');
    assert.equal(ipKey('2001:db8:1:2:aaaa::1'), ipKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    assert.notEqual(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:3::1'));
    assert.equal(ipKey('2001:db8::1'), '2001:db8:0:0::/64');
    assert.equal(ipKey('::ffff:192.0.2.7'), '::ffff:192.0.2.7');
    assert.equal(ipKey('192.0.2.7'), '192.0.2.7');
    assert.equal(ipKey(undefined), 'unknown');
});

test('registration says which field is wrong or already taken', async (t) => {
    const { send, solve } = await server(t);
    // Not in the offline common-password list; the breach lookup is stubbed so the test stays offline.
    const realFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = realFetch; });
    globalThis.fetch = (url, options) => String(url).startsWith('https://api.pwnedpasswords.com/')
        ? Promise.resolve(new Response(`${'F'.repeat(35)}:0`)) : realFetch(url, options);
    t.mock.method(console, 'error', () => {});
    const valid = { userName: 'New', email: 'new@example.invalid', password: 'another long passphrase 2026', phone: '0912345678' };
    const register = async (changes, ip) => send('/register', { ...valid, ...changes, ...await solve(ip) }, ip);

    let n = 0;
    for (const [changes, message, code] of [
        [{ password: 'short' }, /ít nhất 12 ký tự/, 'WEAK_PASSWORD'],
        [{ password: 'password123' }, /quá phổ biến/, 'WEAK_PASSWORD'],
        [{ password: 'x'.repeat(73) }, /72 byte/],
        [{ email: 'not-an-email' }, /^Email không hợp lệ/],
        [{ phone: '12' }, /^Số điện thoại không hợp lệ/],
        [{ phone: '0'.repeat(21) }, /^Số điện thoại không hợp lệ/],
        [{ userName: '   ' }, /^Họ tên không hợp lệ/],
    ]) {
        const reply = await register(changes, `10.0.2.${++n}`);
        assert.equal(reply.status, 400);
        assert.match(reply.error, message);
        assert.equal(reply.code, code);
    }

    const { execute } = connection;
    t.after(() => { connection.execute = execute; });
    for (const [index, code, message] of [
        ['UK_Users_EmailLookup', 'EMAIL_TAKEN', /^Email này đã được đăng ký/],
        ['UK_Users_PhoneLookup', 'PHONE_TAKEN', /^Số điện thoại này đã được đăng ký/],
        ['UK_Users_UserCode', undefined, /^Không thể hoàn tất đăng ký/],
    ]) {
        connection.execute = async (sql) => {
            if (sql.startsWith('INSERT')) return [{ insertId: 9 }, []];
            throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY', sqlMessage: `Duplicate entry 'secret-index-value' for key 'users.${index}'` });
        };
        const reply = await register({}, `10.0.3.${++n}`);
        assert.deepEqual([reply.status, reply.code], [400, code]);
        assert.match(reply.error, message);
        assert.doesNotMatch(JSON.stringify(reply), /secret-index-value|UK_Users/);
    }
});
