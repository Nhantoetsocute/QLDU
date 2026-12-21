const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createApiRateLimit } = require('../src/middleware/apiRateLimit');
const { createChatRateLimit } = require('../src/middleware/chatRateLimit');
const { foodQuery } = require('../src/security/validation');

test('apiRateLimit blocks bursts, returns Retry-After, supports multi-key and resets after window', () => {
    let time = 1000;
    const limiter = createApiRateLimit({
        limit: 2,
        windowMs: 5000,
        keyFn: (req) => [`ip:${req.ip}`, req.user ? `user:${req.user.userId}` : null],
        now: () => time,
    });
    const run = (ip, userId) => {
        let passed = false, status = 200, retryAfter = null;
        const res = {
            set(k, v) { if (k === 'Retry-After') retryAfter = v; },
            status(code) { status = code; return this; },
            json() {},
        };
        limiter({ ip, user: userId ? { userId } : undefined }, res, () => { passed = true; });
        return { passed, status, retryAfter };
    };

    assert.equal(run('1.1.1.1', 7).passed, true);
    assert.equal(run('2.2.2.2', 7).passed, true);
    // Same user from a third IP is blocked by the per-user key.
    const blocked = run('3.3.3.3', 7);
    assert.equal(blocked.passed, false);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAfter, '5');

    // Different user & IP still passes.
    assert.equal(run('4.4.4.4', 8).passed, true);

    // After window expires, user 7 is allowed again.
    time += 5001;
    assert.equal(run('3.3.3.3', 7).passed, true);
});

test('apiRateLimit and chatRateLimit bound memory with maxEntries by evicting the oldest entry instead of 429-blocking new clients', () => {
    const apiLimit = createApiRateLimit({ limit: 5, maxEntries: 2 });
    const chatLimit = createChatRateLimit({ max: 5, maxEntries: 2 });
    const call = (mw, ip) => {
        let status = 200;
        const res = { set() {}, status(c) { status = c; return this; }, json() {} };
        mw({ ip }, res, () => {});
        return status;
    };
    assert.equal(call(apiLimit, 'a'), 200);
    assert.equal(call(apiLimit, 'b'), 200);
    assert.equal(call(apiLimit, 'c'), 200);

    assert.equal(call(chatLimit, 'a'), 200);
    assert.equal(call(chatLimit, 'b'), 200);
    assert.equal(call(chatLimit, 'c'), 200);
});

test('Express 5 foodQuery preserves canonicalized query on req.validatedQuery and foodController escapes LIKE wildcards', async (t) => {
    const captured = [];
    const fakePool = {
        query: async (sql, params) => {
            captured.push({ sql, params });
            return [[]];
        },
        execute: async () => [[]],
    };
    const dbPath = require.resolve('../src/config/db');
    const prevDb = require.cache[dbPath];
    const foodCtrlPath = require.resolve('../src/controllers/foodController');
    const prevCtrl = require.cache[foodCtrlPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakePool };
    delete require.cache[foodCtrlPath];
    t.after(() => {
        if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
        if (prevCtrl) require.cache[foodCtrlPath] = prevCtrl; else delete require.cache[foodCtrlPath];
    });

    const foodController = require('../src/controllers/foodController');
    const app = express();
    app.get('/api/food', foodQuery, foodController.getFoods);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });

    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/food?page=2&limit=10&categoryId=3&search=%20100%25_a%5Cb%20`);
    assert.equal(res.status, 200);
    assert.equal(captured.length, 1);
    assert.match(captured[0].sql, /LIKE \? ESCAPE '\\\\'/);
    assert.deepEqual(captured[0].params, [3, '%100\\%\\_a\\\\b%', 10, 10]);
});
