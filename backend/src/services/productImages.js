const fs = require('node:fs/promises');
const path = require('node:path');
const { avatarStorageConfig, createR2Client } = require('../security/avatarStorage');

// Product images are public: same R2 bucket as the avatars, under products/, not encrypted.
const PREFIX = 'products/';
// One plain file name, so a request can never reach avatar objects or any other key.
const NAME = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const MAX_BYTES = 5 * 1024 * 1024;
const imageDirectory = path.join(__dirname, '../../public/images');

// null = R2 not configured.
function productBucket(env = process.env) {
    const config = avatarStorageConfig(env);
    return config ? { client: createR2Client(config), bucket: config.bucket } : null;
}

async function readBounded(body) {
    const chunks = [];
    let total = 0;
    for await (const chunk of body) {
        total += chunk.length;
        if (total > MAX_BYTES) throw new Error('Product image too large');
        chunks.push(chunk);
    }
    if (!total) throw new Error('Empty product image');
    return Buffer.concat(chunks);
}

// Mounted on /images before express.static: every next() falls back to the local file.
function createProductImageHandler({ store = productBucket(), timeoutMs = 2500, cooldownMs = 60000 } = {}) {
    let skipUntil = 0;
    return async (req, res, next) => {
        const name = req.path.slice(1);
        if (!store || !['GET', 'HEAD'].includes(req.method) || !NAME.test(name) || Date.now() < skipUntil) return next();
        let bytes;
        try {
            const { GetObjectCommand } = require('@aws-sdk/client-s3');
            const response = await store.client.send(new GetObjectCommand({ Bucket: store.bucket, Key: PREFIX + name }),
                { abortSignal: AbortSignal.timeout(timeoutMs) });
            bytes = await readBounded(response.Body);
        } catch (error) {
            if (error?.name !== 'NoSuchKey' && error?.name !== 'NotFound') {
                // With R2 down, later images must not each wait out the deadline.
                // Parallel requests fail together: log the outage once.
                if (Date.now() >= skipUntil) console.error('Product image R2 read failed:', error?.name);
                skipUntil = Date.now() + cooldownMs;
            }
            return next();
        }
        res.set({ 'Content-Type': TYPES[path.extname(name)], 'Cache-Control': 'public, max-age=86400' }).send(bytes);
    };
}

async function uploadProductImages({ client, bucket, directory = imageDirectory, onUploaded = () => {} }) {
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const names = entries.filter(entry => entry.isFile() && NAME.test(entry.name)).map(entry => entry.name).sort();
    for (const name of names) {
        const bytes = await fs.readFile(path.join(directory, name));
        // The handler would refuse it, so fail here instead of silently serving the local file.
        if (bytes.length > MAX_BYTES) throw Object.assign(new Error(`Ảnh ${name} lớn hơn 5 MB.`), { code: 'PRODUCT_IMAGE_TOO_LARGE' });
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: PREFIX + name, Body: bytes, ContentLength: bytes.length, ContentType: TYPES[path.extname(name)] }),
            { abortSignal: AbortSignal.timeout(15000) });
        onUploaded(name);
    }
    return names;
}

module.exports = { productBucket, createProductImageHandler, uploadProductImages, MAX_BYTES };
