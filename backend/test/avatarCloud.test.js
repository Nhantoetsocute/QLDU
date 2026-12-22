const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const express = require('express');
const sharp = require('sharp');
const { createVault } = require('../src/security/cryptoVault');
const { createR2AvatarStore, createR2Client, createDiskAvatarStore, avatarStorageConfig, validateAvatarStorage, getAvatarStore, MAX_STORED_BYTES, R2_VARIABLES } = require('../src/security/avatarStorage');
const { createAvatarController } = require('../src/controllers/avatarController');
const { createAvatarUpload } = require('../src/middleware/avatarUpload');
const { createUploadAvatar } = require('../src/controllers/userController');
const { cleanupAvatarFiles } = require('../src/services/privacyService');

const vault = createVault({ version: 1, activeKeyId: 'cloud-tests', encryptionKeys: { 'cloud-tests': Buffer.alloc(32, 21).toString('base64') }, otpKey: Buffer.alloc(32, 22).toString('base64'), indexKey: Buffer.alloc(32, 23).toString('base64') });
const SECRET_TEXT = 'private-avatar-plaintext';

// In-memory R2: a client whose send(command) never touches the network. Real SDK command classes are used so
// the test also checks which bucket/key/prefix would be sent.
function fakeR2({ pageSize = 1000, fail = {} } = {}) {
    const objects = new Map();
    const calls = [];
    return {
        objects, calls,
        async send(command) {
            const name = command.constructor.name, input = command.input;
            calls.push({ name, input });
            if (fail[name]) throw fail[name];
            assert.equal(input.Bucket, 'test-bucket');
            if (name === 'PutObjectCommand') { objects.set(input.Key, Buffer.from(input.Body)); return {}; }
            if (name === 'GetObjectCommand') {
                if (!objects.has(input.Key)) { const error = new Error('The specified key does not exist.'); error.name = 'NoSuchKey'; error.$metadata = { httpStatusCode: 404 }; throw error; }
                const body = objects.get(input.Key);
                return { ContentLength: body.length, Body: Readable.from([body]) };
            }
            if (name === 'DeleteObjectCommand') { objects.delete(input.Key); return {}; }
            if (name === 'ListObjectsV2Command') {
                const keys = [...objects.keys()].filter(key => key.startsWith(input.Prefix)).sort();
                const start = input.ContinuationToken ? Number(input.ContinuationToken) : 0;
                const slice = keys.slice(start, start + pageSize);
                const more = start + pageSize < keys.length;
                return { Contents: slice.map(Key => ({ Key })), IsTruncated: more, NextContinuationToken: more ? String(start + pageSize) : undefined };
            }
            throw new Error('Unexpected command ' + name);
        },
    };
}
const r2Store = client => createR2AvatarStore({ client, bucket: 'test-bucket', sealBytes: vault.sealBytes });
const sealed = (name, text = SECRET_TEXT) => vault.sealBytes(Buffer.from(text), 'avatar:' + name);
function response() { return { code: 200, headers: {}, set(values) { Object.assign(this.headers, values); return this; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; } }; }
const noForward = () => { throw new Error('Unexpected forwarding'); };

// ---------------------------------------------------------------- Step 1: storage layer
test('R2 store uploads only ciphertext under the file name and reads it back', async () => {
    const client = fakeR2(), store = r2Store(client), name = 'avatar_7_aaaa.webp';
    await store.write(name, Buffer.from(SECRET_TEXT));
    const put = client.calls.find(call => call.name === 'PutObjectCommand').input;
    assert.equal(put.Key, name);
    assert.ok(vault.isEncrypted(put.Body));
    assert.ok(!Buffer.from(put.Body).includes(SECRET_TEXT));
    const stored = await store.read(name);
    assert.deepEqual(vault.openBytes(stored, 'avatar:' + name), Buffer.from(SECRET_TEXT));
});

test('R2 store: missing image is AVATAR_NOT_FOUND, not a generic error', async () => {
    await assert.rejects(r2Store(fakeR2()).read('avatar_7_missing.webp'), { code: 'AVATAR_NOT_FOUND' });
    await assert.rejects(createDiskAvatarStore('/no/such/qldu-avatar-dir').read('avatar_7_missing.webp'), error => ['ENOENT', 'AVATAR_NOT_FOUND'].includes(error.code));
});

test('oversized avatars are rejected on write and read, before or after R2', async () => {
    const client = fakeR2(), name = 'avatar_7_big.webp';
    const huge = createR2AvatarStore({ client, bucket: 'test-bucket', sealBytes: () => Buffer.alloc(MAX_STORED_BYTES + 1) });
    await assert.rejects(huge.write(name, Buffer.from('x')), /too large/);
    assert.equal(client.objects.size, 0);
    client.objects.set(name, Buffer.alloc(MAX_STORED_BYTES + 1));
    await assert.rejects(r2Store(client).read(name), /Invalid avatar file/);
    // A body larger than the declared length is still cut off.
    const lying = { send: async () => ({ ContentLength: 10, Body: Readable.from([Buffer.alloc(MAX_STORED_BYTES), Buffer.alloc(2)]) }) };
    await assert.rejects(createR2AvatarStore({ client: lying, bucket: 'test-bucket' }).read(name), /Invalid avatar file/);
    await assert.rejects(r2Store(client).write('../avatar_7_x.webp', Buffer.from('x')), /Invalid avatar filename/);
});

test('listing uses the avatar_<id>_ prefix: user 1 never sees or removes user 12 files, and every page is read', async () => {
    const client = fakeR2({ pageSize: 2 }), store = r2Store(client);
    for (const name of ['avatar_1_a.webp', 'avatar_1_b.webp', 'avatar_1_c.webp', 'avatar_1_d.jpg', 'avatar_1_e.png', 'avatar_12_a.webp', 'avatar_12_b.webp']) client.objects.set(name, sealed(name));
    const listing = await store.list(1);
    assert.deepEqual(listing.names.sort(), ['avatar_1_a.webp', 'avatar_1_b.webp', 'avatar_1_c.webp', 'avatar_1_d.jpg', 'avatar_1_e.png']);
    assert.equal(listing.incomplete, false);
    assert.ok(client.calls.filter(call => call.name === 'ListObjectsV2Command').every(call => call.input.Prefix === 'avatar_1_'));
    assert.ok(client.calls.filter(call => call.name === 'ListObjectsV2Command').length >= 3);
    assert.deepEqual((await store.list(12)).names.sort(), ['avatar_12_a.webp', 'avatar_12_b.webp']);
    await assert.rejects(store.list('1/../12'));
    // Removing is by exact file name and only for avatar names.
    await assert.rejects(store.remove('avatar_1_../../x'), /Invalid avatar filename/);
    await store.remove('avatar_1_a.webp');
    await store.remove('avatar_1_a.webp');
    assert.ok(!client.objects.has('avatar_1_a.webp') && client.objects.has('avatar_12_a.webp'));
});

test('a truncated listing without a continuation token is reported as incomplete', async () => {
    const client = { send: async () => ({ Contents: [{ Key: 'avatar_1_a.webp' }], IsTruncated: true }) };
    const listing = await createR2AvatarStore({ client, bucket: 'test-bucket' }).list(1);
    assert.equal(listing.incomplete, true);
});

// ---------------------------------------------------------------- Step 3: reading through the store
test('avatar API serves an image from R2, 404 when absent, 503 when R2 fails', async () => {
    const name = 'avatar_7_serve.webp', client = fakeR2();
    client.objects.set(name, sealed(name));
    const controller = createAvatarController({ store: r2Store(client), decrypt: vault.openBytes, readAvatar: async () => '/avatars/' + name });
    let res = response(); await controller({ user: { userId: 7 } }, res, noForward);
    assert.equal(res.code, 200); assert.equal(res.headers['Content-Type'], 'image/webp'); assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.deepEqual(res.body, Buffer.from(SECRET_TEXT));

    res = response();
    await createAvatarController({ store: r2Store(fakeR2()), decrypt: vault.openBytes, readAvatar: async () => '/avatars/' + name })({ user: { userId: 7 } }, res, noForward);
    assert.equal(res.code, 404);

    const outage = Object.assign(new Error('connect ECONNRESET https://account.r2.cloudflarestorage.com/test-bucket/' + name), { name: 'TimeoutError' });
    res = response();
    await createAvatarController({ store: r2Store(fakeR2({ fail: { GetObjectCommand: outage } })), decrypt: vault.openBytes, readAvatar: async () => '/avatars/' + name })({ user: { userId: 7 } }, res, noForward);
    assert.equal(res.code, 503);
    assert.ok(!JSON.stringify(res.body).includes('r2.cloudflarestorage') && !JSON.stringify(res.body).includes(name));
});

test('R2 ciphertext moved under another owner name is refused', async () => {
    const client = fakeR2();
    client.objects.set('avatar_8_copy.webp', sealed('avatar_7_one.webp'));
    const res = response();
    await createAvatarController({ store: r2Store(client), decrypt: vault.openBytes, readAvatar: async () => '/avatars/avatar_8_copy.webp' })({ user: { userId: 8 } }, res, noForward);
    assert.equal(res.code, 503);
    assert.ok(!JSON.stringify(res.body).includes(SECRET_TEXT));
});

// ---------------------------------------------------------------- Step 2: upload and replacement
function fakeStore(events, { failRemove } = {}) {
    return {
        async write(name) { events.push('write:' + name); },
        async remove(name) { events.push('remove:' + name); if (failRemove) throw Object.assign(new Error('raw R2 failure with secret'), { code: 'AccessDenied' }); },
    };
}
function fakePool(events, { previous, affectedRows = 1, failUpdate, failSelect, failCommit } = {}) {
    return {
        async getConnection() {
            return {
                async beginTransaction() { events.push('begin'); },
                async execute(sql) {
                    if (sql.startsWith('SELECT')) { if (failSelect) throw new Error('db down'); assert.match(sql, /FOR UPDATE$/); events.push('select'); return [previous === undefined ? [] : [{ AvatarUrl: previous }]]; }
                    if (failUpdate) throw Object.assign(new Error('db down'), { code: 'ER_LOCK_DEADLOCK' });
                    events.push('update'); return [{ affectedRows }];
                },
                async commit() { events.push('commit'); if (failCommit) throw Object.assign(new Error('connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }); },
                async rollback() { events.push('rollback'); },
                release() { events.push('release'); },
            };
        },
    };
}
async function upload({ pool, store, userId = 7, file = 'avatar_7_new.webp' }) {
    const res = response();
    const req = { user: { userId }, file: { filename: file }, protocol: 'http', get: () => 'localhost:5000', headers: {} };
    await createUploadAvatar({ database: pool, getStore: () => store })(req, res);
    return res;
}
const quiet = async fn => { const original = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = original; } };

test('replacing an avatar reads the old name first and removes it only after the DB commit', async () => {
    const events = [];
    const res = await upload({ pool: fakePool(events, { previous: '/avatars/avatar_7_old.webp' }), store: fakeStore(events) });
    assert.equal(res.code, 200); assert.ok(!('avatarCleanupPending' in res.body));
    assert.deepEqual(events, ['begin', 'select', 'update', 'commit', 'release', 'remove:avatar_7_old.webp']);
});

for (const [label, previous] of [['no previous avatar', undefined], ['same file', '/avatars/avatar_7_new.webp'], ['another user\'s file', '/avatars/avatar_12_old.webp'], ['a path outside the pattern', '/avatars/../secret.webp'], ['an external URL', 'https://evil.example/avatar_7_x.webp'], ['user 70 (prefix collision)', '/avatars/avatar_70_old.webp']])
    test(`replacement never removes ${label}`, async () => {
        const events = [];
        const res = await upload({ pool: fakePool(events, { previous }), store: fakeStore(events) });
        assert.equal(res.code, 200);
        assert.ok(!events.some(event => event.startsWith('remove:')));
    });

test('a failed DB update removes the NEW avatar and keeps the old one', () => quiet(async () => {
    const events = [];
    const res = await upload({ pool: fakePool(events, { previous: '/avatars/avatar_7_old.webp', failUpdate: true }), store: fakeStore(events) });
    assert.equal(res.code, 500);
    assert.deepEqual(events.filter(event => event.startsWith('remove:')), ['remove:avatar_7_new.webp']);
    assert.ok(events.includes('rollback') && !events.includes('commit') && events.includes('release'));
}));

test('a DB error before the update also removes the new avatar', () => quiet(async () => {
    const events = [];
    const res = await upload({ pool: fakePool(events, { failSelect: true }), store: fakeStore(events) });
    assert.equal(res.code, 500);
    assert.deepEqual(events.filter(event => event.startsWith('remove:')), ['remove:avatar_7_new.webp']);
}));

test('an inactive account gets 401 and its new upload is removed', async () => {
    const events = [];
    const res = await upload({ pool: fakePool(events, { previous: '/avatars/avatar_7_old.webp', affectedRows: 0 }), store: fakeStore(events) });
    assert.equal(res.code, 401);
    assert.deepEqual(events.filter(event => event.startsWith('remove:')), ['remove:avatar_7_new.webp']);
});

test('cleanup failures are reported as avatarCleanupPending without leaking the raw error', () => quiet(async () => {
    const logs = [], original = console.error;
    console.error = (...args) => logs.push(args.join(' '));
    try {
        let events = [];
        let res = await upload({ pool: fakePool(events, { previous: '/avatars/avatar_7_old.webp' }), store: fakeStore(events, { failRemove: true }) });
        assert.equal(res.code, 200); assert.equal(res.body.avatarCleanupPending, true);
        events = [];
        res = await upload({ pool: fakePool(events, { failUpdate: true }), store: fakeStore(events, { failRemove: true }) });
        assert.equal(res.code, 500); assert.equal(res.body.avatarCleanupPending, true);
    } finally { console.error = original; }
    assert.ok(logs.length > 0 && logs.every(line => !line.includes('secret') && !line.includes('avatar_7_')));
}));

test('upload through the real middleware writes ciphertext to R2 and the image is then served by the API', async t => {
    const client = fakeR2(), store = r2Store(client), events = [];
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
    let stored;
    const app = express();
    app.use((req, res, next) => { req.user = { userId: 7 }; next(); });
    app.post('/avatar', createAvatarUpload({ getStore: () => store }), createUploadAvatar({
        database: fakePool(events, { previous: undefined }), getStore: () => store,
    }));
    app.get('/avatar', createAvatarController({ store, decrypt: vault.openBytes, readAvatar: async () => stored }));
    app.use(require('../src/middleware/securityErrors'));
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${server.address().port}/avatar`;
    const form = new FormData(); form.append('avatar', new Blob([png], { type: 'image/png' }), 'a.png');
    const posted = await fetch(base, { method: 'POST', body: form });
    assert.equal(posted.status, 200);
    const [name] = [...client.objects.keys()];
    assert.match(name, /^avatar_7_[0-9a-f]{32}\.webp$/);
    assert.ok(vault.isEncrypted(client.objects.get(name)));
    stored = '/avatars/' + name;
    const got = await fetch(base);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await got.arrayBuffer())).metadata()).format, 'webp');
});

test('a commit with unknown outcome keeps the new file (an orphan is safer than deleting the live avatar)', () => quiet(async () => {
    const events = [];
    const res = await upload({ pool: fakePool(events, { previous: '/avatars/avatar_7_old.webp', failCommit: true }), store: fakeStore(events) });
    assert.equal(res.code, 500);
    assert.ok(!events.some(event => event.startsWith('remove:')));
    assert.ok(events.includes('release'));
}));

test('R2 failure during upload answers 503 and tries to remove the possibly stored object', () => quiet(async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    const removed = [];
    const store = { write: async () => { throw Object.assign(new Error('socket hang up to https://acc.r2.cloudflarestorage.com'), { name: 'TimeoutError' }); }, remove: async name => { removed.push(name); } };
    const app = express();
    app.use((req, res, next) => { req.user = { userId: 7 }; next(); });
    app.post('/avatar', createAvatarUpload({ getStore: () => store }), (req, res) => res.json({ unexpected: true }));
    app.use(require('../src/middleware/securityErrors'));
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const form = new FormData(); form.append('avatar', new Blob([png], { type: 'image/png' }), 'a.png');
        const posted = await fetch('http://127.0.0.1:' + server.address().port + '/avatar', { method: 'POST', body: form });
        assert.equal(posted.status, 503);
        assert.ok(!(await posted.text()).includes('r2.cloudflarestorage'));
        assert.equal(removed.length, 1);
        assert.match(removed[0], /^avatar_7_[0-9a-f]{32}\.webp$/);
    } finally { server.closeAllConnections(); server.close(); }
}));

test('a wrong bucket (NoSuchBucket, HTTP 404) is an error, not "no avatar" nor a silent delete', async () => {
    const noBucket = Object.assign(new Error('The specified bucket does not exist.'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } });
    const store = r2Store(fakeR2({ fail: { GetObjectCommand: noBucket, DeleteObjectCommand: noBucket } }));
    await assert.rejects(store.read('avatar_7_a.webp'), error => error.code !== 'AVATAR_NOT_FOUND' && error.name === 'NoSuchBucket');
    await assert.rejects(store.remove('avatar_7_a.webp'), { name: 'NoSuchBucket' });
});

test('the real S3 client is built for R2: region auto, https endpoint, checksums only when required, bounded retries', async () => {
    const client = createR2Client({ endpoint: 'https://0123456789abcdef.r2.cloudflarestorage.com', bucket: 'qldu-avatars', accessKeyId: 'id', secretAccessKey: 'secret' });
    assert.equal(await client.config.region(), 'auto');
    assert.equal((await client.config.endpoint()).hostname, '0123456789abcdef.r2.cloudflarestorage.com');
    assert.equal(await client.config.requestChecksumCalculation(), 'WHEN_REQUIRED');
    assert.equal(await client.config.responseChecksumValidation(), 'WHEN_REQUIRED');
    assert.equal(await client.config.maxAttempts(), 2);
    client.destroy();
});

test('a stalled R2 aborts every operation at the deadline, including a body that stops midway', { timeout: 10000 }, async t => {
    let sendHeaders = false;
    const server = http.createServer((req, res) => {
        req.resume();
        if (sendHeaders) { res.writeHead(200, { 'Content-Length': '100' }); res.write('partial'); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const client = createR2Client({ endpoint: `http://127.0.0.1:${server.address().port}`, accessKeyId: 'id', secretAccessKey: 'secret' });
    t.after(() => { client.destroy(); server.closeAllConnections(); server.close(); });
    const store = createR2AvatarStore({ client, bucket: 'test-bucket', sealBytes: vault.sealBytes, timeoutMs: 200 });
    const name = 'avatar_7_aaaa.webp';
    const aborted = { name: 'AbortError' };
    await Promise.all([
        assert.rejects(store.read(name), aborted),
        assert.rejects(store.write(name, Buffer.from(SECRET_TEXT)), aborted),
        assert.rejects(store.remove(name), aborted),
        assert.rejects(store.list(7), aborted),
    ]);
    sendHeaders = true;
    await assert.rejects(store.read(name), { code: 'ECONNRESET' });
});
// ---------------------------------------------------------------- Step 4: closing an account
test('closing an account removes only that user\'s images from R2', async () => {
    const client = fakeR2({ pageSize: 2 }), store = r2Store(client);
    for (const name of ['avatar_7_a.webp', 'avatar_7_b.webp', 'avatar_7_c.png', 'avatar_77_a.webp', 'avatar_8_a.webp']) client.objects.set(name, sealed(name));
    assert.deepEqual(await cleanupAvatarFiles(7, undefined, { store }), { incomplete: false });
    assert.deepEqual([...client.objects.keys()].sort(), ['avatar_77_a.webp', 'avatar_8_a.webp']);
    await assert.rejects(cleanupAvatarFiles('../7', undefined, { store }));
});

test('closing an account on R2 also removes that user\'s leftover files on disk', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qldu-leftover-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    for (const name of ['avatar_7_old.webp', 'avatar_77_old.webp']) await fs.writeFile(path.join(directory, name), 'x');
    const client = fakeR2(); client.objects.set('avatar_7_a.webp', sealed('avatar_7_a.webp'));
    assert.deepEqual(await cleanupAvatarFiles(7, undefined, { store: r2Store(client), leftoverStore: createDiskAvatarStore(directory) }), { incomplete: false });
    assert.equal(client.objects.size, 0);
    assert.deepEqual(await fs.readdir(directory), ['avatar_77_old.webp']);
});

test('R2 failures are logged by SDK error name only', async () => {
    const denied = Object.assign(new Error('https://acc.r2.example/avatar_7_old.webp denied'), { name: 'AccessDenied' });
    const store = r2Store(fakeR2({ fail: { DeleteObjectCommand: denied, GetObjectCommand: denied } }));
    const logs = [], original = console.error;
    console.error = (...args) => logs.push(args.join(' '));
    try {
        const res = await upload({ pool: fakePool([], { previous: '/avatars/avatar_7_old.webp' }), store });
        assert.equal(res.body.avatarCleanupPending, true);
        const read = response();
        await createAvatarController({ store, readAvatar: async () => '/avatars/avatar_7_old.webp', decrypt: vault.openBytes })({ user: { userId: 7 } }, read, noForward);
        assert.equal(read.code, 503);
    } finally { console.error = original; }
    assert.deepEqual(logs, ['Avatar cleanup failed: AccessDenied', 'Avatar read failed: AccessDenied']);
});

test('R2 delete or list failure makes cleanup incomplete (avatarCleanupPending)', () => quiet(async () => {
    const deleteFails = fakeR2({ fail: { DeleteObjectCommand: Object.assign(new Error('denied'), { name: 'AccessDenied' }) } });
    deleteFails.objects.set('avatar_7_a.webp', sealed('avatar_7_a.webp'));
    assert.deepEqual(await cleanupAvatarFiles(7, undefined, { store: r2Store(deleteFails) }), { incomplete: true });
    assert.ok(deleteFails.objects.has('avatar_7_a.webp'));
    const listFails = fakeR2({ fail: { ListObjectsV2Command: new Error('timeout') } });
    assert.deepEqual(await cleanupAvatarFiles(7, undefined, { store: r2Store(listFails) }), { incomplete: true });
}));

// ---------------------------------------------------------------- Step 5: configuration
const fullEnv = () => ({ R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com', R2_BUCKET: 'qldu-avatars', R2_ACCESS_KEY_ID: 'AKIA-test-id', R2_SECRET_ACCESS_KEY: 'super-secret-value' });

test('no R2 variable means disk storage; all four mean R2', () => {
    assert.equal(avatarStorageConfig({}), null);
    assert.equal(avatarStorageConfig({ R2_ENDPOINT: '  ', R2_BUCKET: '' }), null);
    assert.equal(validateAvatarStorage({}), 'disk');
    assert.equal(validateAvatarStorage(fullEnv()), 'r2');
    assert.equal(getAvatarStore({}).kind, 'disk');
    assert.equal(getAvatarStore(fullEnv()).kind, 'r2');
});

for (const missing of R2_VARIABLES) test(`startup validation fails when only ${missing} is missing, naming it but never a value`, () => {
    const env = fullEnv(); delete env[missing];
    assert.throws(() => validateAvatarStorage(env), error => {
        assert.ok(error.message.includes(missing));
        for (const value of Object.values(fullEnv())) assert.ok(!error.message.includes(value));
        return true;
    });
    assert.throws(() => getAvatarStore(env));
});

for (const [label, patch] of [['http endpoint', { R2_ENDPOINT: 'http://acc.r2.cloudflarestorage.com' }], ['endpoint with bucket path', { R2_ENDPOINT: 'https://acc.r2.cloudflarestorage.com/qldu-avatars' }],
    ['endpoint with credentials', { R2_ENDPOINT: 'https://user:pw@acc.r2.cloudflarestorage.com' }], ['not a URL', { R2_ENDPOINT: 'acc.r2.cloudflarestorage.com' }], ['bad bucket name', { R2_BUCKET: 'Bad_Bucket' }]])
    test(`startup validation rejects ${label}`, () => {
        assert.throws(() => validateAvatarStorage({ ...fullEnv(), ...patch }), error => !error.message.includes('super-secret-value') && !error.message.includes('user:pw'));
    });
