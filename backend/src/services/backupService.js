const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const cryptoVault = require('../security/cryptoVault');
const { databaseTlsOptions } = require('../security/transport');

const BACKEND_ROOT = path.join(__dirname, '../..');
const REPO_ROOT = path.join(BACKEND_ROOT, '..');
const CONTEXT = 'backup:db-v1';
const FILE_PATTERN = /^qldu-db-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z\.enc$/;
const KEEP = 7;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PLAIN_BYTES = 16 * 1024 * 1024; // cryptoVault's per-value limit

function backupError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

// Only a string code is safe to log; execFile puts the exit status in error.code.
const errorCode = (error) => typeof error.code === 'string' ? error.code : 'BACKUP_FAILED';

function backupDirectory(env = process.env) {
    if (!env.BACKUP_DIR) throw backupError('BACKUP_DIR_NOT_SET');
    const directory = path.resolve(BACKEND_ROOT, env.BACKUP_DIR);
    // Inside the repo a backup could be committed, or synced together with .env and the keyring.
    const inside = path.relative(REPO_ROOT, directory);
    if (!path.isAbsolute(inside) && inside.split(path.sep)[0] !== '..') throw backupError('BACKUP_DIR_INSIDE_REPO');
    return directory;
}

async function dumpDatabase(env = process.env, run = promisify(execFile)) {
    if (!env.DB_NAME || !env.DB_USER) throw backupError('BACKUP_CONFIG_INVALID');
    databaseTlsOptions(env, () => ''); // validation only: the CLI must refuse what the server refuses
    const args = ['--single-transaction', '--no-tablespaces', '--routines', '--triggers',
        `--host=${env.DB_HOST || '127.0.0.1'}`, `--user=${env.DB_USER}`];
    if (env.DB_TLS === 'true') {
        args.push('--ssl-mode=VERIFY_IDENTITY');
        if (env.DB_SSL_CA) args.push(`--ssl-ca=${env.DB_SSL_CA}`);
    }
    args.push(env.DB_NAME);
    try {
        const { stdout } = await run(env.MYSQLDUMP_PATH || 'mysqldump', args, {
            env: { ...env, MYSQL_PWD: env.DB_PASSWORD || '' }, // never on the command line
            encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60 * 1000, windowsHide: true,
        });
        return stdout;
    } catch (error) {
        if (error.code === 'ENOENT') throw backupError('MYSQLDUMP_NOT_FOUND');
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw backupError('BACKUP_TOO_LARGE');
        throw backupError('BACKUP_DUMP_FAILED');
    }
}

// Oldest first; anything that is not exactly one of our backup files is ignored.
function listBackups(directory) {
    try {
        return fs.readdirSync(directory, { withFileTypes: true })
            .filter(entry => entry.isFile() && FILE_PATTERN.test(entry.name))
            .map(entry => entry.name)
            .sort();
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
}

function isBackupDue(directory, now = Date.now()) {
    const newest = listBackups(directory).at(-1);
    if (!newest) return true;
    const [, year, month, day, hour, minute, second, ms] = FILE_PATTERN.exec(newest);
    return now - Date.UTC(year, month - 1, day, hour, minute, second, ms) > MAX_AGE_MS;
}

async function createBackup({ directory = backupDirectory(), dump = dumpDatabase, vault = cryptoVault, now = Date.now() } = {}) {
    const packed = await promisify(zlib.gzip)(await dump());
    // shortcut: the whole dump is sealed as one value (16 MB gzipped); move to chunked/streaming encryption when a backup hits BACKUP_TOO_LARGE.
    if (packed.length > MAX_PLAIN_BYTES) throw backupError('BACKUP_TOO_LARGE');
    const sealed = vault.sealBytes(packed, CONTEXT);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `qldu-db-${new Date(now).toISOString().replace(/[-:.]/g, '')}.enc`);
    const partial = `${file}.${process.pid}.partial`;
    try {
        await fs.promises.writeFile(partial, sealed, { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(partial, file);
    } catch (error) {
        fs.rmSync(partial, { force: true });
        throw error;
    }
    for (const name of listBackups(directory).slice(0, -KEEP)) fs.rmSync(path.join(directory, name));
    return file;
}

// Writes plain SQL; `wx` refuses to overwrite an existing file.
function decryptBackup(source, destination, vault = cryptoVault) {
    const sql = zlib.gunzipSync(vault.openBytes(fs.readFileSync(source), CONTEXT));
    fs.writeFileSync(destination, sql, { flag: 'wx', mode: 0o600 });
}

// Checks now and then hourly. Failures are logged by code and never stop the server.
function startBackupSchedule({ directory, backup = createBackup, everyMs = 60 * 60 * 1000 } = {}) {
    let running = false;
    const check = async () => {
        if (running) return;
        running = true;
        try {
            const target = directory || backupDirectory();
            if (isBackupDue(target)) {
                await backup({ directory: target });
                console.log('DB_BACKUP: OK');
            }
        } catch (error) {
            console.error('DB_BACKUP:', errorCode(error));
        } finally {
            running = false;
        }
    };
    const timer = setInterval(check, everyMs);
    timer.unref();
    return { check, first: check(), stop: () => clearInterval(timer) };
}

module.exports = { dumpDatabase, listBackups, isBackupDue, createBackup, decryptBackup, startBackupSchedule, backupDirectory, errorCode };
