const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { dumpDatabase, listBackups, isBackupDue, createBackup, decryptBackup, startBackupSchedule } = require('../src/services/backupService');

const SQL = Buffer.from("CREATE TABLE t (name VARCHAR(20));\nINSERT INTO t VALUES ('Trà đào');\n");
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const name = (day) => `qldu-db-202612${String(day).padStart(2, '0')}T000000000Z.enc`;

function tempDirectory(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qldu-backup-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
}

test('backup is encrypted, decrypts to the same SQL and never overwrites on restore', async (t) => {
    const directory = tempDirectory(t);
    const file = await createBackup({ directory, dump: async () => SQL, now: NOW });
    assert.equal(path.basename(file), 'qldu-db-20261220T120000000Z.enc');
    assert.equal(fs.readFileSync(file).includes('CREATE TABLE'), false);
    const out = path.join(directory, 'restore.sql');
    decryptBackup(file, out);
    assert.deepEqual(fs.readFileSync(out), SQL);
    fs.writeFileSync(out, 'keep me');
    assert.throws(() => decryptBackup(file, out), { code: 'EEXIST' });
    assert.equal(fs.readFileSync(out, 'utf8'), 'keep me');
});

test('pruning keeps the newest 7 backups and touches nothing else', async (t) => {
    const directory = tempDirectory(t);
    const foreign = ['notes.txt', 'qldu-db-old.enc', `${name(1)}.bak`];
    for (const file of [...foreign, ...[1, 2, 3, 4, 5, 6, 7, 8].map(name)]) fs.writeFileSync(path.join(directory, file), 'x');
    await createBackup({ directory, dump: async () => SQL, now: NOW });
    assert.deepEqual(listBackups(directory), [...[3, 4, 5, 6, 7, 8].map(name), 'qldu-db-20261220T120000000Z.enc']);
    for (const file of foreign) assert.ok(fs.existsSync(path.join(directory, file)), file);
});

test('a failed or oversized dump leaves old backups untouched and no partial file', async (t) => {
    const directory = tempDirectory(t);
    const old = [1, 2, 3, 4, 5, 6, 7, 8].map(name);
    for (const file of old) fs.writeFileSync(path.join(directory, file), 'x');
    await assert.rejects(createBackup({ directory, dump: async () => { throw new Error('boom'); } }), /boom/);
    await assert.rejects(createBackup({ directory, dump: async () => randomBytes(17 * 1024 * 1024) }), { code: 'BACKUP_TOO_LARGE' });
    assert.deepEqual(fs.readdirSync(directory).sort(), old);
});

test('a backup is due when none exists or the newest is older than 24 hours', (t) => {
    const directory = tempDirectory(t);
    assert.equal(isBackupDue(path.join(directory, 'missing'), NOW), true);
    assert.equal(isBackupDue(directory, NOW), true);
    fs.writeFileSync(path.join(directory, name(20)), 'x'); // 12 hours before NOW
    assert.equal(isBackupDue(directory, NOW), false);
    assert.equal(isBackupDue(directory, NOW + 13 * HOUR), true);
});

test('schedule never runs two backups at once, and survives a failure', async (t) => {
    const directory = tempDirectory(t);
    const logged = [];
    t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
    let runs = 0;
    let fail;
    const schedule = startBackupSchedule({ directory, backup: () => { runs++; return new Promise((_, reject) => { fail = reject; }); } });
    t.after(schedule.stop);
    await schedule.check();
    assert.equal(runs, 1);
    fail(Object.assign(new Error('secret detail'), { code: 'BACKUP_DUMP_FAILED' }));
    await schedule.first;
    assert.deepEqual(logged, ['DB_BACKUP: BACKUP_DUMP_FAILED']);
    const again = schedule.check();
    assert.equal(runs, 2);
    fail(new Error('again'));
    await again;
});

test('mysqldump gets the password through MYSQL_PWD only, with TLS flags when enabled', async () => {
    let call;
    const run = async (command, args, options) => { call = { command, args, options }; return { stdout: SQL }; };
    const env = { DB_NAME: 'shop', DB_USER: 'app', DB_PASSWORD: 'db-pass-value', DB_HOST: 'db.example.invalid', DB_TLS: 'true', DB_SSL_CA: 'ca.pem' };
    assert.deepEqual(await dumpDatabase(env, run), SQL);
    assert.equal(call.command, 'mysqldump');
    assert.equal(call.args.join(' ').includes('db-pass-value'), false);
    assert.equal(call.options.env.MYSQL_PWD, 'db-pass-value');
    for (const flag of ['--single-transaction', '--no-tablespaces', '--routines', '--triggers', '--ssl-mode=VERIFY_IDENTITY', '--ssl-ca=ca.pem']) assert.ok(call.args.includes(flag), flag);
    assert.equal(call.args.at(-1), 'shop');
    await dumpDatabase({ ...env, DB_TLS: 'false' }, run);
    assert.equal(call.args.some(arg => arg.startsWith('--ssl')), false);
    await assert.rejects(dumpDatabase(env, async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }), { code: 'MYSQLDUMP_NOT_FOUND' });
    await assert.rejects(dumpDatabase(env, async () => { throw Object.assign(new Error('x'), { code: 2 }); }), { code: 'BACKUP_DUMP_FAILED' });
});

test('a backup folder inside the repository is refused', () => {
    const { backupDirectory } = require('../src/services/backupService');
    for (const value of ['.', 'backups', '.private', '..']) {
        assert.throws(() => backupDirectory({ BACKUP_DIR: value }), { code: 'BACKUP_DIR_INSIDE_REPO' }, value);
    }
    const outside = path.join(os.tmpdir(), 'qldu-backups');
    assert.equal(backupDirectory({ BACKUP_DIR: outside }), outside);
});
