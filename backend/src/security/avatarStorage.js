const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const MAX_STORED_BYTES = 8 * 1024 * 1024;
const NAME = /^avatar_[1-9]\d{0,14}_[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/;
const avatarContext = filename => {
    if (typeof filename !== 'string' || !NAME.test(filename)) throw new Error('Invalid avatar filename');
    return `avatar:${filename}`;
};
async function secureDirectory(directory) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe avatar directory');
    await fs.chmod(directory, 0o700);
}
async function readStoredAvatar(directory, filename) {
    avatarContext(filename);
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe avatar directory');
    const target = path.join(directory, filename);
    const before = await fs.lstat(target);
    if (!before.isFile() || before.isSymbolicLink()) { const error = new Error('Invalid avatar path'); error.code = 'AVATAR_NOT_FOUND'; throw error; }
    // NONBLOCK prevents a concurrent replacement by a FIFO from hanging the process.
    const file = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) { const error=new Error('Invalid avatar path'); error.code='AVATAR_NOT_FOUND'; throw error; }
        if (stat.size > MAX_STORED_BYTES || stat.size < 1) throw new Error('Invalid avatar file');
        return await file.readFile();
    } finally { await file.close(); }
}
async function writeEncryptedAvatar(directory, filename, bytes, { sealBytes = (...args) => require('./cryptoVault').sealBytes(...args) } = {}) {
    await secureDirectory(directory);
    const encrypted = sealBytes(bytes, avatarContext(filename));
    if (!Buffer.isBuffer(encrypted) || encrypted.length > MAX_STORED_BYTES) throw new Error('Encrypted avatar too large');
    const destination = path.join(directory, filename);
    await fs.writeFile(destination, encrypted, { mode: 0o600, flag: 'wx' });
    return destination;
}
async function replaceEncryptedAvatar(directory, filename, encrypted) {
    avatarContext(filename);
    if (!Buffer.isBuffer(encrypted) || encrypted.length > MAX_STORED_BYTES) throw new Error('Encrypted avatar too large');
    await secureDirectory(directory);
    const target = path.join(directory, filename);
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe avatar target');
    const temporary = path.join(directory, `.encrypt-${randomBytes(16).toString('hex')}.tmp`);
    try {
        const handle = await fs.open(temporary, 'wx', 0o600);
        try { await handle.writeFile(encrypted); await handle.sync(); } finally { await handle.close(); }
        await fs.rename(temporary, target);
        await fs.chmod(target, 0o600);
    } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

// ---------------------------------------------------------------------------------------------
// Storage backends. Everything stored (disk or R2) is already an authenticated ciphertext sealed
// with a per-file context; the keys never leave this machine. Both backends expose:
//   write(filename, plainBytes)  seal + store
//   read(filename)               stored ciphertext, or throws code AVATAR_NOT_FOUND
//   remove(filename)             idempotent
//   list(userId)                 { names, incomplete } for that owner only
// ---------------------------------------------------------------------------------------------
const R2_VARIABLES = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
const MAX_LIST_ENTRIES = 10000;
const MAX_LIST_PAGES = 100;
const R2_TIMEOUT_MS = 15000;
const defaultDirectory = path.join(__dirname, '../../public/avatars');
// Case-insensitive on purpose for removal/listing, so odd legacy names are still cleaned up.
const OWNED_NAME = /^avatar_[1-9]\d{0,14}_[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i;
const notFound = () => { const error = new Error('Avatar not found'); error.code = 'AVATAR_NOT_FOUND'; return error; };
function ownerId(userId) {
    const owner = Number(userId);
    if (!Number.isSafeInteger(owner) || owner < 1) throw new Error('Invalid avatar owner');
    return owner;
}
const ownerPattern = owner => new RegExp(`^avatar_${owner}_[a-zA-Z0-9_-]+\\.(png|jpe?g|webp)$`, 'i');
const removableName = filename => {
    if (typeof filename !== 'string' || !OWNED_NAME.test(filename)) throw new Error('Invalid avatar filename');
    return filename;
};
const sealWith = (sealBytes, bytes, filename) => {
    const encrypted = (sealBytes || ((...args) => require('./cryptoVault').sealBytes(...args)))(bytes, avatarContext(filename));
    if (!Buffer.isBuffer(encrypted) || encrypted.length > MAX_STORED_BYTES) throw new Error('Encrypted avatar too large');
    return encrypted;
};

function createDiskAvatarStore(directory = defaultDirectory, { sealBytes } = {}) {
    return {
        kind: 'disk',
        write: async (filename, bytes) => { await writeEncryptedAvatar(directory, filename, bytes, { sealBytes }); },
        read: filename => readStoredAvatar(directory, filename),
        async remove(filename) {
            removableName(filename);
            try { await fs.unlink(path.join(directory, filename)); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
        },
        async list(userId) {
            const matches = ownerPattern(ownerId(userId));
            const names = [];
            let incomplete = false;
            try {
                // Only regular files: directories and symlinks are never listed, so never deleted.
                // The whole directory is streamed; only this owner's matches count towards the cap.
                for await (const entry of await fs.opendir(directory)) {
                    if (!entry.isFile() || !matches.test(entry.name)) continue;
                    if (names.length >= MAX_LIST_ENTRIES) { incomplete = true; break; }
                    names.push(entry.name);
                }
            } catch (error) { if (error.code !== 'ENOENT') incomplete = true; }
            return { names, incomplete };
        },
    };
}

// By error name only: a bare HTTP 404 would also match NoSuchBucket and hide a wrong R2_BUCKET as "no avatar".
const isMissingObject = error => error?.name === 'NoSuchKey' || error?.name === 'NotFound';
async function readBounded(body) {
    if (!body) throw new Error('Invalid avatar file');
    const chunks = [];
    let total = 0;
    try {
        if (typeof body[Symbol.asyncIterator] === 'function') {
            for await (const chunk of body) {
                total += chunk.length;
                if (total > MAX_STORED_BYTES) throw new Error('Invalid avatar file');
                chunks.push(Buffer.from(chunk));
            }
            return Buffer.concat(chunks);
        }
        const bytes = Buffer.from(await body.transformToByteArray());
        if (bytes.length > MAX_STORED_BYTES) throw new Error('Invalid avatar file');
        return bytes;
    } catch (error) {
        // Do not keep the socket busy with a body we refuse to read.
        body.destroy?.();
        throw error;
    }
}
// `client` only needs send(command); the command classes come from @aws-sdk/client-s3.
function createR2AvatarStore({ client, bucket, sealBytes, commands = require('@aws-sdk/client-s3'), timeoutMs = R2_TIMEOUT_MS }) {
    if (!client || typeof client.send !== 'function' || !bucket) throw new Error('R2 avatar store requires a client and bucket');
    const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command } = commands;
    // The SDK's requestTimeout only logs a warning. This deadline covers retries and, for reads, the whole body.
    const send = command => client.send(command, { abortSignal: AbortSignal.timeout(timeoutMs) });
    return {
        kind: 'r2',
        async write(filename, bytes) {
            const encrypted = sealWith(sealBytes, bytes, filename);
            await send(new PutObjectCommand({ Bucket: bucket, Key: filename, Body: encrypted, ContentLength: encrypted.length, ContentType: 'application/octet-stream' }));
        },
        async read(filename) {
            avatarContext(filename);
            let response;
            try { response = await send(new GetObjectCommand({ Bucket: bucket, Key: filename })); }
            catch (error) { if (isMissingObject(error)) throw notFound(); throw error; }
            if (response.ContentLength > MAX_STORED_BYTES) { response.Body?.destroy?.(); throw new Error('Invalid avatar file'); }
            const stored = await readBounded(response.Body);
            if (stored.length < 1 || stored.length > MAX_STORED_BYTES) throw new Error('Invalid avatar file');
            return stored;
        },
        async remove(filename) {
            removableName(filename);
            try { await send(new DeleteObjectCommand({ Bucket: bucket, Key: filename })); }
            catch (error) { if (!isMissingObject(error)) throw error; }
        },
        async list(userId) {
            const owner = ownerId(userId);
            const matches = ownerPattern(owner);
            // The trailing underscore keeps user 1 from matching avatar_12_*.
            const prefix = `avatar_${owner}_`;
            const names = [];
            let token;
            for (let page = 0; page < MAX_LIST_PAGES; page++) {
                const response = await send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
                for (const item of response.Contents || []) if (matches.test(item.Key || '')) names.push(item.Key);
                if (!response.IsTruncated) return { names, incomplete: false };
                token = response.NextContinuationToken;
                if (!token) return { names, incomplete: true };
            }
            return { names, incomplete: true };
        },
    };
}

// null = no R2 variable at all (use disk). Some but not all = startup error naming only the variables.
function avatarStorageConfig(env = process.env) {
    const values = R2_VARIABLES.map(name => [name, String(env[name] ?? '').trim()]);
    if (values.every(([, value]) => !value)) return null;
    const missing = values.filter(([, value]) => !value).map(([name]) => name);
    if (missing.length) throw new Error(`Cấu hình R2 chưa đủ, thiếu: ${missing.join(', ')}. Khai báo đủ 4 biến R2 hoặc bỏ trống cả 4 để lưu ảnh trên đĩa.`);
    const [endpoint, bucket, accessKeyId, secretAccessKey] = values.map(([, value]) => value);
    let url;
    try { url = new URL(endpoint); } catch { url = null; }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new Error('R2_ENDPOINT phải là URL https dạng https://<account-id>.r2.cloudflarestorage.com, không kèm đường dẫn hoặc khóa.');
    }
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('R2_BUCKET không hợp lệ: chỉ gồm chữ thường, số, dấu gạch ngang, dài 3–63 ký tự.');
    return { endpoint: url.origin, bucket, accessKeyId, secretAccessKey };
}
function validateAvatarStorage(env = process.env) { return avatarStorageConfig(env) ? 'r2' : 'disk'; }

function createR2Client(config) {
    const { S3Client } = require('@aws-sdk/client-s3');
    return new S3Client({
        region: 'auto', endpoint: config.endpoint, maxAttempts: 2,
        // Fail fast when R2 is unreachable; the deadline of each whole call is set in createR2AvatarStore.
        requestHandler: { connectionTimeout: 3000 },
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        // R2 does not implement the default CRC32 checksums of recent SDK versions.
        requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
}
let activeStore;
function getAvatarStore(env = process.env) {
    if (activeStore && env === process.env) return activeStore;
    const config = avatarStorageConfig(env);
    const store = config ? createR2AvatarStore({ client: createR2Client(config), bucket: config.bucket }) : createDiskAvatarStore();
    if (env === process.env) activeStore = store;
    return store;
}
const resetAvatarStore = () => { activeStore = undefined; };

module.exports = { avatarContext, secureDirectory, readStoredAvatar, writeEncryptedAvatar, replaceEncryptedAvatar, MAX_STORED_BYTES, NAME,
    createDiskAvatarStore, createR2AvatarStore, createR2Client, avatarStorageConfig, validateAvatarStorage, getAvatarStore, resetAvatarStore, R2_VARIABLES };
