const bcrypt = require('bcryptjs');
const { transaction } = require('./orderSecurityService');
const { createDataFields } = require('../security/dataFields');
const cryptoVault = require('../security/cryptoVault');
const { passwordHashRounds } = require('../config/auth');

const FAILURE_LIMIT = 4;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCK_RESET_WINDOW_MS = 24 * 60 * 60 * 1000;
const LOCK_STEP_SECONDS = 30;
const LOCK_MAX_SECONDS = 3600;
const ATTEMPTS_MAX = 1000; // far past the lock cap; keeps the SMALLINT column from overflowing

// Fibonacci backoff from the 4th failure: 30, 30, 60, 90, 150 ... seconds. Mirrored in src/services/lockDelay.js.
function lockSeconds(attempts) {
    let previous = 0;
    let current = 1;
    for (let n = attempts - 3; n > 1 && current * LOCK_STEP_SECONDS < LOCK_MAX_SECONDS; n--) {
        [previous, current] = [current, previous + current];
    }
    return Math.min(LOCK_MAX_SECONDS, current * LOCK_STEP_SECONDS);
}

function asDate(value) {
    if (value instanceof Date) return value;
    if (typeof value === 'string' || typeof value === 'number') {
        const parsed = new Date(value);
        if (Number.isFinite(parsed.getTime())) return parsed;
    }
    return null;
}

const SELECT_USER_FOR_LOGIN = `SELECT UserId, UserCode, UserName, Email, PasswordHash, Phone, AvatarUrl, IsActive,
    FailedLoginAttempts, FirstFailedLoginAt, LastFailedLoginAt, LockedUntil, LoginLockDurationSeconds, TokenVersion
 FROM Users WHERE EmailLookup = ? LIMIT 1 FOR UPDATE`;

function createLoginService({
    pool,
    vault = cryptoVault,
    comparePassword = bcrypt.compare,
    hashPassword = (value) => bcrypt.hash(value, passwordHashRounds()),
    needsRehash = (hash) => bcrypt.getRounds(hash) < passwordHashRounds(),
    now = Date.now,
    dummyHash,
} = {}) {
    if (!pool) throw new Error('Login service requires a database pool.');
    const dataFields = createDataFields(vault);
    const unknownAccountHash = dummyHash || bcrypt.hashSync(require('node:crypto').randomBytes(32).toString('hex'), passwordHashRounds());

    // A solved captcha gets past the lock, so failures from another IP cannot shut the owner out.
    async function authenticate(email, password, { captchaPassed = false, retried = false } = {}) {
        const emailLookup = vault.blindIndex(email.trim().toLowerCase(), 'Users.Email');

        // Phase 1: short transaction to inspect account state & lock status, releasing the DB connection before bcrypt.
        const snapshot = await transaction(pool, async connection => {
            const [rows] = await connection.execute(SELECT_USER_FOR_LOGIN, [emailLookup]);
            const user = rows[0];
            if (!user || Number(user.IsActive) !== 1) return { eligible: false };

            const [clockRows] = await connection.execute('SELECT NOW(3) AS LoginNow');
            const currentTime = asDate(clockRows[0]?.LoginNow)?.getTime() ?? now();
            const lockedUntil = asDate(user.LockedUntil)?.getTime();
            if (!captchaPassed && lockedUntil !== undefined && lockedUntil !== null && lockedUntil > currentTime) {
                return { eligible: false };
            }
            return { eligible: true, passwordHash: user.PasswordHash };
        });

        // Phase 2: run CPU-heavy bcrypt completely outside any DB connection/transaction.
        if (!snapshot.eligible) {
            await comparePassword(password, unknownAccountHash);
            return { ok: false };
        }

        const matches = await comparePassword(password, snapshot.passwordHash);
        const upgradedHash = matches && needsRehash(snapshot.passwordHash)
            ? await hashPassword(password)
            : snapshot.passwordHash;

        // Phase 3: short transaction to re-lock row, re-verify state, and persist failure or success atomically.
        const result = await transaction(pool, async connection => {
            const [rows] = await connection.execute(SELECT_USER_FOR_LOGIN, [emailLookup]);
            const user = rows[0];
            if (!user || Number(user.IsActive) !== 1) return { ok: false };
            if (user.PasswordHash !== snapshot.passwordHash) return { ok: false, hashChanged: true };

            const [clockRows] = await connection.execute('SELECT NOW(3) AS LoginNow');
            const currentTime = asDate(clockRows[0]?.LoginNow)?.getTime() ?? now();
            const lockedUntil = asDate(user.LockedUntil)?.getTime();
            const lockActive = lockedUntil !== undefined && lockedUntil !== null && lockedUntil > currentTime;
            if (!captchaPassed && lockActive) return { ok: false };

            if (!matches) {
                const lastFailedAt = asDate(user.LastFailedLoginAt)?.getTime();
                const expiredWindow = lastFailedAt !== undefined && lastFailedAt !== null
                    && currentTime - lastFailedAt >= FAILURE_WINDOW_MS;
                const hasExpiredLock = lockedUntil !== undefined && lockedUntil !== null && lockedUntil <= currentTime;

                // After a lock expires, decay the stored counter by 1 per FAILURE_WINDOW_MS of quiet time
                // (and reset fully after LOCK_RESET_WINDOW_MS) so one old lockout never sticks forever.
                let priorAttempts = Number(user.FailedLoginAttempts || 0);
                if (hasExpiredLock) {
                    const quietAfterLockMs = Math.max(0, currentTime - lockedUntil);
                    const decaySteps = Math.floor(quietAfterLockMs / FAILURE_WINDOW_MS);
                    priorAttempts = quietAfterLockMs >= LOCK_RESET_WINDOW_MS ? 0 : Math.max(0, priorAttempts - decaySteps);
                } else if (expiredWindow && !lockActive) {
                    priorAttempts = 0;
                }

                const attempts = Math.min(ATTEMPTS_MAX, priorAttempts + 1);
                const shouldLock = attempts >= FAILURE_LIMIT;
                const lockDuration = shouldLock ? lockSeconds(attempts) : 0;
                await connection.execute(
                    `UPDATE Users SET FailedLoginAttempts = ?, FirstFailedLoginAt = IF(?, NOW(3), FirstFailedLoginAt),
                        LastFailedLoginAt = NOW(3),
                        LockedUntil = IF(?, TIMESTAMPADD(SECOND, ?, NOW(3)), NULL),
                        LoginLockDurationSeconds = ? WHERE UserId = ? AND IsActive = 1`,
                    [attempts, attempts === 1 || !user.FirstFailedLoginAt ? 1 : 0, shouldLock ? 1 : 0,
                        lockDuration, lockDuration, user.UserId],
                );
                return { ok: false, warningLevel: attempts, locked: shouldLock };
            }

            const [updated] = await connection.execute(
                `UPDATE Users SET PasswordHash = ?, FailedLoginAttempts = 0, FirstFailedLoginAt = NULL,
                    LastFailedLoginAt = NULL, LockedUntil = NULL, LoginLockDurationSeconds = 0
                 WHERE UserId = ? AND IsActive = 1`,
                [upgradedHash, user.UserId],
            );
            if (updated.affectedRows !== 1) return { ok: false };
            const profile = dataFields.revealRow('Users', { ...user, PasswordHash: upgradedHash });
            return { ok: true, user: profile };
        });
        // A parallel login may have just upgraded the same password's hash: check once against the new one.
        if (result.hashChanged && matches && !retried) return authenticate(email, password, { captchaPassed, retried: true });
        return result;
    }
    return { authenticate };
}

module.exports = {
    createLoginService,
    lockSeconds,
    FAILURE_LIMIT,
    FAILURE_WINDOW_MS,
    LOCK_RESET_WINDOW_MS,
    LOCK_STEP_SECONDS,
    LOCK_MAX_SECONDS,
};
