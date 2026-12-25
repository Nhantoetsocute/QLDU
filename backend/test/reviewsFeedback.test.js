require('./setup-crypto');
process.env.JWT_SECRET ||= 'review-tests-only-key-at-least-32-bytes-long';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const { sealField, openField } = require('../src/security/dataFields');
const validation = require('../src/security/validation');
const auth = require('../src/config/auth');

// The routes run against a fake pool so these tests never touch a real database.
let db;
const fakePool = {
    execute: (sql, args) => db.execute(sql, args),
    query: (sql, args) => db.execute(sql, args),
    getConnection: async () => ({
        execute: fakePool.execute,
        beginTransaction: async () => db.events.push('begin'),
        commit: async () => db.events.push('commit'),
        rollback: async () => db.events.push('rollback'),
        release() {},
    }),
};
require.cache[require.resolve('../src/config/db')] = { id: require.resolve('../src/config/db'), filename: require.resolve('../src/config/db'), loaded: true, exports: fakePool };

const COD = 1, SEPAY = 2, PREPARING = 1, SHIPPING = 2, CANCELLED = 4;
const bought = { userId: 7, foodId: 1, method: COD, status: PREPARING };

function fakeDb({ orders = [bought], names = { 7: 'Nguyễn Văn An' }, failOn, activeWhenLocked = 1 } = {}) {
    // The purchase rule runs as real SQL (SQLite), so order statuses and payment states are actually evaluated.
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`CREATE TABLE Orders (OrderId INTEGER PRIMARY KEY, UserId INTEGER, PaymentMethodId INTEGER, StatusId INTEGER);
        CREATE TABLE OrderDetails (OrderId INTEGER, FoodId INTEGER);
        CREATE TABLE PaymentTransactions (OrderId INTEGER, State TEXT);`);
    orders.forEach((o, i) => {
        sqlite.prepare('INSERT INTO Orders VALUES (?,?,?,?)').run(i + 1, o.userId, o.method, o.status);
        sqlite.prepare('INSERT INTO OrderDetails VALUES (?,?)').run(i + 1, o.foodId);
        if (o.state) sqlite.prepare('INSERT INTO PaymentTransactions VALUES (?,?)').run(i + 1, o.state);
    });
    const reviews = new Map(), feedback = new Map(), events = [];
    const mine = (userId, foodId) => reviews.get(`${userId}|${foodId}`);
    return {
        reviews, feedback, events,
        async execute(sql, args) {
            events.push(sql);
            if (failOn && sql.startsWith(failOn)) throw new Error('database failed');
            if (sql.startsWith('SELECT UserId, IsActive, PasswordHash, TokenVersion')) return [[{ UserId: Number(args[0]), IsActive: 1, PasswordHash: 'test-hash', TokenVersion: 0 }]];
            if (sql.startsWith('SELECT UserId, IsActive FROM Users')) return [[{ UserId: args[0], IsActive: activeWhenLocked }]];
            if (sql.startsWith('SELECT FoodId FROM Food')) return [Number(args[0]) === 1 ? [{ FoodId: 1 }] : []];
            if (sql.startsWith('SELECT o.OrderId')) return [sqlite.prepare(sql).all(...args)];
            if (sql.startsWith('SELECT COUNT(*)')) {
                const list = [...reviews.values()].filter(r => r.foodId === Number(args[0]));
                return [[{ total: list.length, average: list.length ? (list.reduce((sum, r) => sum + r.rating, 0) / list.length).toFixed(4) : null }]];
            }
            if (sql.startsWith('SELECT r.ReviewId')) {
                const [foodId, limit, offset] = args;
                return [[...reviews.values()].filter(r => r.foodId === Number(foodId)).reverse().slice(offset, offset + limit)
                    .map(r => ({ ReviewId: r.id, Rating: r.rating, Comment: r.comment, ReviewDate: '25/12/2026', UserId: r.userId,
                        UserName: sealField('Users', r.userId, 'UserName', names[r.userId]), Email: 'must-not-leak' }))];
            }
            if (sql.startsWith('SELECT Rating, Comment')) {
                const row = mine(args[0], args[1]);
                return [row ? [{ Rating: row.rating, Comment: row.comment }] : []];
            }
            if (sql.startsWith('INSERT INTO Reviews')) {
                const [userId, foodId, rating, comment] = args;
                reviews.set(`${userId}|${foodId}`, { id: mine(userId, foodId)?.id ?? reviews.size + 1, userId, foodId: Number(foodId), rating, comment });
                return [{ affectedRows: 1 }];
            }
            if (sql.startsWith('INSERT INTO Feedback')) {
                const insertId = feedback.size + 1;
                feedback.set(insertId, { userId: args[0], content: args[1] });
                return [{ insertId }];
            }
            if (sql.startsWith('UPDATE Feedback')) { feedback.get(args[1]).content = args[0]; return [{ affectedRows: 1 }]; }
            throw new Error(`Unexpected query: ${sql}`);
        },
    };
}

async function start(t) {
    // Fresh routers so every server gets its own rate-limit counters.
    for (const name of ['foodRoutes', 'feedbackRoutes']) delete require.cache[require.resolve(`../src/routes/${name}`)];
    const app = express();
    app.use(express.json());
    app.use('/api/feedback', require('../src/routes/feedbackRoutes'));
    app.use('/api', require('../src/routes/foodRoutes'));
    app.use(require('../src/middleware/securityErrors'));
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    return async (path, { userId, body } = {}) => {
        const response = await fetch(base + path, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                ...(body !== undefined && { 'Content-Type': 'application/json' }),
                ...(userId && { Authorization: `Bearer ${auth.signToken({ userId }, 'test-hash')}` }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: await response.json() };
    };
}
const review = { rating: 5, comment: 'Rất ngon' };

test('review and feedback input: integer 1..5, trimmed bounded text, no unknown fields', async t => {
    const { schemas } = validation;
    assert.deepEqual(schemas.review({ rating: 1, comment: '  ổn  ' }), { rating: 1, comment: 'ổn' });
    assert.equal(schemas.review({ rating: 5, comment: 'x'.repeat(500) }).comment.length, 500);
    for (const body of [{ rating: 0, comment: 'a' }, { rating: 6, comment: 'a' }, { rating: 4.5, comment: 'a' }, { rating: '5', comment: 'a' }, { comment: 'a' },
        { rating: 5 }, { rating: 5, comment: '   ' }, { rating: 5, comment: 'x'.repeat(501) }, { rating: 5, comment: 7 }, { rating: 5, comment: 'a', userId: 8 }, []]) {
        assert.throws(() => schemas.review(body), { status: 400 }, JSON.stringify(body));
    }
    assert.deepEqual(schemas.feedback({ content: '  góp ý  ' }), { content: 'góp ý' });
    assert.equal(schemas.feedback({ content: 'x'.repeat(1000) }).content.length, 1000);
    for (const body of [{}, { content: ' ' }, { content: 'x'.repeat(1001) }, { content: 'a', userId: 8 }]) assert.throws(() => schemas.feedback(body), { status: 400 });

    db = fakeDb();
    const call = await start(t);
    assert.equal((await call('/api/food/1/reviews', { userId: 7, body: { rating: 9, comment: 'a' } })).status, 400);
    assert.equal((await call('/api/feedback', { userId: 7, body: { content: '' } })).status, 400);
    for (const query of ['page=0', 'limit=51', 'sort=old', 'page=1&page=2']) assert.equal((await call(`/api/food/1/reviews?${query}`)).status, 400, query);
    assert.equal(db.events.some(sql => sql.startsWith('INSERT')), false);
});

test('only an uncancelled order holding that food allows a review, and SePay only once paid', async t => {
    const cases = [
        ['no order', [], false],
        ['COD preparing', [bought], true],
        ['COD shipping', [{ ...bought, status: SHIPPING }], true],
        ['COD cancelled', [{ ...bought, status: CANCELLED }], false],
        ['SePay pending', [{ ...bought, method: SEPAY, state: 'pending' }], false],
        ['SePay failed', [{ ...bought, method: SEPAY, state: 'failed' }], false],
        ['SePay without a payment row', [{ ...bought, method: SEPAY }], false],
        ['SePay paid', [{ ...bought, method: SEPAY, state: 'paid' }], true],
        ['SePay paid then cancelled', [{ ...bought, method: SEPAY, status: CANCELLED, state: 'paid' }], false],
        ['another account', [{ ...bought, userId: 8 }], false],
        ['another food', [{ ...bought, foodId: 2 }], false],
    ];
    for (const [name, orders, allowed] of cases) {
        db = fakeDb({ orders });
        const call = await start(t);
        assert.deepEqual((await call('/api/food/1/reviews/mine', { userId: 7 })).data, { canReview: allowed, review: null }, name);
        const posted = await call('/api/food/1/reviews', { userId: 7, body: review });
        assert.equal(posted.status, allowed ? 200 : 403, name);
        if (!allowed) assert.match(posted.data.error, /cần mua món này/);
        assert.equal(db.reviews.size, allowed ? 1 : 0, name);
    }
});

test('posting again updates the one review, under the account lock', async t => {
    db = fakeDb();
    const call = await start(t);
    await call('/api/food/1/reviews', { userId: 7, body: review });
    db.events.length = 0;
    const second = await call('/api/food/1/reviews', { userId: 7, body: { rating: 2, comment: ' nhạt ' } });
    assert.deepEqual(second.data, { success: true, review: { rating: 2, comment: 'nhạt' } });
    assert.equal(db.reviews.size, 1);
    assert.deepEqual((await call('/api/food/1/reviews/mine', { userId: 7 })).data, { canReview: true, review: { rating: 2, comment: 'nhạt' } });
    const at = part => db.events.findIndex(sql => sql.includes(part));
    assert.ok(at('FROM Users WHERE UserId = ? FOR UPDATE') >= 0);
    assert.ok(at('FROM Users WHERE UserId = ? FOR UPDATE') < at('INSERT INTO Reviews'));
    assert.ok(at('INSERT INTO Reviews') < at('commit'));
    assert.match(db.events[at('INSERT INTO Reviews')], /ON DUPLICATE KEY UPDATE/);
});

test('the public list is newest first, paged, and names authors by given name only', async t => {
    db = fakeDb({ names: { 7: 'Nguyễn Văn An', 8: '   ', 9: 'private@example.invalid', 10: '  Trần  Thị Bình ' } });
    for (const phone of ['0901.234.567', '0901-234-567', '0901 234 567', '+84901234567']) {
        const named = fakeDb({ names: { 7: phone } });
        named.reviews.set('7|1', { id: 1, userId: 7, foodId: 1, rating: 5, comment: 'c' });
        const before = db;
        db = named;
        assert.equal((await (await start(t))('/api/food/1/reviews')).data.reviews[0].name, 'Khách hàng', phone);
        db = before;
    }
    for (const userId of [7, 8, 9, 10]) db.reviews.set(`${userId}|1`, { id: userId, userId, foodId: 1, rating: userId === 7 ? 4 : 5, comment: `c${userId}` });
    const call = await start(t);
    const { status, data } = await call('/api/food/1/reviews');
    assert.equal(status, 200);
    assert.deepEqual([data.average, data.total, data.page, data.limit], [4.8, 4, 1, 10]);
    assert.deepEqual(data.reviews.map(r => r.name), ['Bình', 'Khách hàng', 'Khách hàng', 'An']);
    for (const row of data.reviews) assert.deepEqual(Object.keys(row).sort(), ['comment', 'date', 'id', 'name', 'rating']);
    assert.doesNotMatch(JSON.stringify(data), /Nguyễn|Trần|example\.invalid|UserId|Email|must-not-leak|qldu:/);
    const second = await call('/api/food/1/reviews?page=2&limit=3');
    assert.deepEqual(second.data.reviews.map(r => r.comment), ['c7']);
    assert.ok(db.events.some(sql => sql.includes('ORDER BY r.CreatedAt DESC, r.ReviewId DESC')));
    db = fakeDb();
    assert.deepEqual((await call('/api/food/1/reviews')).data, { average: null, total: 0, page: 1, limit: 10, reviews: [] });
});

test('a missing food is 404 and everything but the public list needs a login', async t => {
    db = fakeDb();
    const call = await start(t);
    assert.equal((await call('/api/food/99/reviews')).status, 404);
    assert.equal((await call('/api/food/99/reviews/mine', { userId: 7 })).status, 404);
    assert.equal((await call('/api/food/99/reviews', { userId: 7, body: review })).status, 404);
    assert.equal((await call('/api/food/1/reviews/mine')).status, 401);
    assert.equal((await call('/api/food/1/reviews', { body: review })).status, 401);
    assert.equal((await call('/api/feedback', { body: { content: 'x' } })).status, 401);
    assert.equal(db.reviews.size + db.feedback.size, 0);
});

test('feedback is stored encrypted and answered 201 only after the commit', async t => {
    db = fakeDb();
    const call = await start(t);
    const posted = await call('/api/feedback', { userId: 7, body: { content: 'Quán pha ngon' } });
    assert.equal(posted.status, 201);
    assert.deepEqual(posted.data, { success: true });
    const stored = db.feedback.get(1);
    assert.equal(stored.userId, 7);
    assert.ok(stored.content.startsWith('qldu:') && !stored.content.includes('Quán'));
    assert.equal(openField('Feedback', 1, 'Content', stored.content), 'Quán pha ngon');
    const lock = db.events.findIndex(sql => sql.includes('FOR UPDATE'));
    assert.ok(lock >= 0 && lock < db.events.findIndex(sql => sql.startsWith('INSERT INTO Feedback')));
    assert.equal(db.events.at(-1), 'commit');

    db = fakeDb({ failOn: 'UPDATE Feedback' });
    t.mock.method(console, 'error', () => {});
    assert.equal((await call('/api/feedback', { userId: 7, body: { content: 'x' } })).status, 500);
    assert.equal(db.events.at(-1), 'rollback');
});

test('an account closed while the request waited for its lock stores nothing', async t => {
    db = fakeDb({ activeWhenLocked: 0 });
    const call = await start(t);
    assert.equal((await call('/api/food/1/reviews', { userId: 7, body: review })).status, 401);
    assert.equal((await call('/api/feedback', { userId: 7, body: { content: 'x' } })).status, 401);
    assert.equal(db.reviews.size + db.feedback.size, 0);
});

test('both POSTs are rate limited per account, not per shared IP', async t => {
    for (const [path, body, limit] of [['/api/food/1/reviews', review, 10], ['/api/feedback', { content: 'x' }, 5]]) {
        db = fakeDb({ orders: [bought, { ...bought, userId: 8 }] });
        const call = await start(t);
        for (let i = 0; i < limit; i++) assert.ok((await call(path, { userId: 7, body })).status < 300, `${path} #${i + 1}`);
        assert.equal((await call(path, { userId: 7, body })).status, 429, path);
        assert.ok((await call(path, { userId: 8, body })).status < 300, `${path} second account`);
    }
});
