const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const express = require('express');
const { productBucket, createProductImageHandler, uploadProductImages, MAX_BYTES } = require('../src/services/productImages');

// In-memory R2: send(command) never touches the network; real SDK command classes show which key is asked for.
function fakeR2({ fail } = {}) {
    const objects = new Map();
    const calls = [];
    return {
        objects, calls,
        async send(command) {
            const name = command.constructor.name, input = command.input;
            calls.push({ name, input });
            if (fail) throw fail;
            assert.equal(input.Bucket, 'test-bucket');
            if (name === 'PutObjectCommand') { objects.set(input.Key, Buffer.from(input.Body)); return {}; }
            assert.equal(name, 'GetObjectCommand');
            if (!objects.has(input.Key)) throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
            return { Body: Readable.from([objects.get(input.Key)]) };
        },
    };
}

// The same two layers as server.js, with a temporary folder as public/images.
async function start(t, options) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qldu-images-'));
    const directory = path.join(root, 'images');
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'cam.png'), 'local-cam');
    await fs.writeFile(path.join(directory, 'sua.jpg'), 'local-sua');
    const app = express();
    app.use(require('../src/middleware/securityHeaders'));
    app.use('/images', createProductImageHandler(options));
    app.use('/images', express.static(directory));
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); server.close(); await fs.rm(root, { recursive: true, force: true }); });
    // http.request sends the path as written; fetch would resolve ".." before sending.
    return (url, method = 'GET') => new Promise((resolve, reject) => {
        http.request({ host: '127.0.0.1', port: server.address().port, path: url, method }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        }).on('error', reject).end();
    });
}
const r2 = client => ({ store: { client, bucket: 'test-bucket' } });
function captureErrors(t) {
    const logs = [], original = console.error;
    console.error = (...args) => logs.push(args.join(' '));
    t.after(() => { console.error = original; });
    return logs;
}

test('serves the R2 object under products/ with its image type and a public cache header', async t => {
    const client = fakeR2();
    for (const name of ['cam.png', 'a.jpg', 'b.jpeg', 'c.webp']) client.objects.set('products/' + name, Buffer.from('cloud-' + name));
    const get = await start(t, r2(client));
    for (const [name, type] of [['cam.png', 'image/png'], ['a.jpg', 'image/jpeg'], ['b.jpeg', 'image/jpeg'], ['c.webp', 'image/webp']]) {
        const res = await get('/images/' + name);
        assert.equal(res.status, 200);
        assert.equal(res.body, 'cloud-' + name);
        assert.equal(res.headers['content-type'], type);
        assert.equal(res.headers['cache-control'], 'public, max-age=86400');
    }
    const head = await get('/images/cam.png', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-length'], String('cloud-cam.png'.length));
});

test('a missing object falls back to the local file without a log or a pause', async t => {
    const logs = captureErrors(t), client = fakeR2();
    const get = await start(t, r2(client));
    assert.equal((await get('/images/cam.png')).body, 'local-cam');
    assert.equal((await get('/images/sua.jpg')).body, 'local-sua');
    assert.equal((await get('/images/nothing.png')).status, 404);
    assert.equal(client.calls.length, 3);
    assert.deepEqual(logs, []);
});

test('an R2 error falls back, is logged by name only and pauses R2 until the cooldown ends', async t => {
    const logs = captureErrors(t);
    const client = fakeR2({ fail: Object.assign(new Error('https://acc.r2.example/products/cam.png denied'), { name: 'AccessDenied' }) });
    const get = await start(t, { ...r2(client), cooldownMs: 100 });
    assert.equal((await get('/images/cam.png')).body, 'local-cam');
    assert.equal((await get('/images/sua.jpg')).body, 'local-sua');
    assert.equal(client.calls.length, 1);
    assert.deepEqual(logs, ['Product image R2 read failed: AccessDenied']);
    await new Promise(resolve => setTimeout(resolve, 150));
    await get('/images/cam.png');
    assert.equal(client.calls.length, 2);
});

test('a stalled, oversized or broken R2 body falls back to the local file', { timeout: 10000 }, async t => {
    captureErrors(t);
    const stalled = { send: (command, { abortSignal }) => new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5000);
        abortSignal.addEventListener('abort', () => { clearTimeout(timer); reject(abortSignal.reason); });
    }) };
    const broken = async function* () { yield Buffer.from('half'); throw new Error('socket hang up'); };
    for (const client of [
        stalled,
        { send: async () => ({ Body: Readable.from([Buffer.alloc(MAX_BYTES), Buffer.alloc(1)]) }) },
        { send: async () => ({ Body: Readable.from(broken()) }) },
    ]) {
        const get = await start(t, { ...r2(client), timeoutMs: 100 });
        const res = await get('/images/cam.png');
        assert.equal(res.status, 200);
        assert.equal(res.body, 'local-cam');
    }
});

test('without R2 configuration the local file is served', async t => {
    assert.equal(productBucket({}), null);
    const get = await start(t, { store: productBucket({}) });
    assert.equal((await get('/images/cam.png')).body, 'local-cam');
});

test('no request can ask R2 for a key outside products/', async t => {
    const client = fakeR2();
    client.objects.set('avatar_1_x.webp', Buffer.from('private-avatar'));
    const get = await start(t, r2(client));
    for (const url of ['/images/../avatar_1_x.webp', '/images/%2e%2e%2favatar_1_x.webp', '/images/..%2favatar_1_x.webp', '/images/%2e%2e/avatar_1_x.webp',
        '/images/..\\avatar_1_x.webp', '/images//avatar_1_x.webp', '/images/products/cam.png', '/images/.env', '/images/.png', '/images/cam.png.enc', '/images/cam.svg', '/images/']) {
        assert.ok(!(await get(url)).body.includes('private-avatar'), url);
    }
    assert.equal((await get('/images/cam.png', 'POST')).status, 404);
    assert.equal(client.calls.length, 0);
    // A valid file name is only ever looked up under products/, never as the bare avatar key.
    const res = await get('/images/avatar_1_x.webp');
    assert.equal(res.status, 404);
    assert.deepEqual(client.calls.map(call => call.input.Key), ['products/avatar_1_x.webp']);
});

test('upload sends every product image once with its key, type and length, and can be repeated', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qldu-upload-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    for (const name of ['b.jpg', 'a.png', 'c.webp', 'd.jpeg', 'notes.txt', '.env']) await fs.writeFile(path.join(directory, name), 'bytes-' + name);
    await fs.mkdir(path.join(directory, 'folder.png'));
    const client = fakeR2(), uploaded = [];
    const names = await uploadProductImages({ client, bucket: 'test-bucket', directory, onUploaded: name => uploaded.push(name) });
    assert.deepEqual(names, ['a.png', 'b.jpg', 'c.webp', 'd.jpeg']);
    assert.deepEqual(uploaded, names);
    assert.deepEqual(client.calls.map(({ input }) => [input.Key, input.ContentType, input.ContentLength]), [
        ['products/a.png', 'image/png', 11], ['products/b.jpg', 'image/jpeg', 11], ['products/c.webp', 'image/webp', 12], ['products/d.jpeg', 'image/jpeg', 12],
    ]);
    await uploadProductImages({ client, bucket: 'test-bucket', directory });
    assert.equal(client.objects.size, 4);
});

test('upload stops with an error on an R2 failure or a file too large to be served', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qldu-upload-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await fs.writeFile(path.join(directory, 'a.png'), 'x');
    const denied = Object.assign(new Error('denied'), { name: 'AccessDenied' });
    await assert.rejects(uploadProductImages({ client: fakeR2({ fail: denied }), bucket: 'test-bucket', directory }), { name: 'AccessDenied' });
    await fs.writeFile(path.join(directory, 'a.png'), Buffer.alloc(MAX_BYTES + 1));
    const client = fakeR2();
    await assert.rejects(uploadProductImages({ client, bucket: 'test-bucket', directory }), { code: 'PRODUCT_IMAGE_TOO_LARGE' });
    assert.equal(client.calls.length, 0);
});
