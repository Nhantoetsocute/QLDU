const security = require('../services/orderSecurityService');
const sepay = require('../services/sepayService');
const pool = require('../config/db');

const unavailable = res => res.status(503).json({ error: 'Thanh toán SePay tạm thời không khả dụng. Vui lòng chọn phương thức khác.' });
const paymentView = row => {
    const received = Number(row.received), total = Math.round(Number(row.TotalAmount));
    return {
        orderId: row.OrderId, orderCode: row.OrderCode, totalAmount: total, received,
        paymentStatus: row.State, orderStatusId: Number(row.StatusId),
        transfer: row.State === 'pending' && Number(row.StatusId) === 1 ? sepay.transferInfo({ orderCode: row.OrderCode, totalAmount: total }, received) : null,
    };
};

// POST /api/sepay/create-payment — create the pending order and return the bank-transfer QR.
exports.createPayment = async (req, res, next) => {
    try {
        if (!sepay.isConfigured()) return unavailable(res);
        const order = await security.transaction(pool, c => security.createOrder(c, req.user.userId, req.body));
        res.status(201).json(paymentView({ OrderId: order.orderId, OrderCode: order.orderCode, TotalAmount: order.totalAmount, State: 'pending', StatusId: 1, received: 0 }));
    } catch (error) { next(error); }
};

// GET /api/sepay/orders/:id — owner polls payment state (and the remaining amount when partly paid).
exports.status = async (req, res, next) => {
    try {
        if (!sepay.isConfigured()) return unavailable(res);
        // Opportunistic, throttled sync so the customer sees the result quickly; a SePay outage must not break status.
        await exports.syncTransactions().catch(error => console.error('SEPAY_SYNC:', error.message));
        res.json(paymentView(await security.transaction(pool, c => security.sepayPaymentStatus(c, req.user.userId, req.params.id))));
    } catch (error) { next(error); }
};

// Before a customer cancels: pull pending transfers, so money already sent refuses the cancel instead of needing a refund.
// Same rule as tick(): without a successful sync, do not cancel.
exports.syncBeforeCancel = async (userId, orderId) => {
    let order;
    try { order = await security.transaction(pool, c => security.sepayPaymentStatus(c, userId, orderId)); }
    catch (error) { if (error.status === 404) return; throw error; } // not this user's SePay order: the cancel itself answers
    if (order.State !== 'pending' || Number(order.StatusId) !== 1 || order.received > 0) return;
    // A sync already running may have asked SePay before this transfer arrived: let it finish, then ask again.
    // Forced calls stay CANCEL_SYNC_GAP_MS apart so repeated cancels cannot push the shared token into 429.
    if (syncing) await syncing.catch(() => {});
    const wait = lastSyncAt + CANCEL_SYNC_GAP_MS - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    const synced = await exports.syncTransactions({ force: true }).catch(error => { console.error('SEPAY_SYNC:', error.message); return null; });
    if (synced === null) throw Object.assign(new Error('Chưa kiểm tra được giao dịch SePay. Vui lòng thử hủy lại sau ít phút.'), { status: 409 });
};

// POST /api/sepay/orders/:id/cancel — owner cancels before paying; refused once any money arrived.
exports.cancel = async (req, res, next) => {
    try {
        await exports.syncBeforeCancel(req.user.userId, req.params.id);
        res.json(await security.transaction(pool, c => security.cancelSepayOrder(c, req.user.userId, req.params.id)));
    } catch (error) { next(error); }
};

// ---- Pull new bank transactions from SePay (no public webhook needed) ----
const CANCEL_SYNC_GAP_MS = 1000;
const SYNC_MIN_INTERVAL_MS = 5000; // app polls every few seconds; SePay allows ~2 requests/second per token
let syncing = null, lastSyncAt = 0, blockedUntil = 0;

/**
 * Matches new incoming transfers to orders. Single-flight and throttled.
 * @returns number of processed transactions, or null when it did not run (not configured, throttled, rate-limited).
 */
exports.syncTransactions = ({ force = false } = {}) => {
    if (!sepay.isConfigured()) return Promise.resolve(null);
    if (syncing) return syncing;
    const now = Date.now();
    if (now < blockedUntil || (!force && now - lastSyncAt < SYNC_MIN_INTERVAL_MS)) return Promise.resolve(null);
    lastSyncAt = now;
    syncing = (async () => {
        const cursor = await security.transaction(pool, c => security.sepaySyncCursor(c));
        if (!cursor) return 0;
        let transactions;
        try { transactions = await sepay.fetchTransactions(cursor); }
        catch (error) { if (error.retryAfterMs) blockedUntil = Date.now() + error.retryAfterMs; throw error; }
        for (const tx of transactions) {
            const result = await security.transaction(pool, c => security.handleSepayTransaction(c, tx, content => sepay.findPaymentCode(content)));
            if (result !== 'duplicate' && result !== 'ignored') console.log(`SEPAY_SYNC: id=${tx.id} result=${result}`);
        }
        return transactions.length;
    })().finally(() => { syncing = null; });
    return syncing;
};

// Background job: sync first, then expire. Never expire without a successful sync, or a just-paid order could be cancelled.
exports.tick = async () => {
    if (await exports.syncTransactions({ force: true }) === null) return 0;
    return security.expireStalePayments(pool, sepay.PAYMENT_EXPIRE_MINUTES);
};
