// SePay bank-transfer flow without a public server: the app shows a VietQR for the merchant's own bank account
// with a unique transfer content <prefix><16 hex>; the backend periodically pulls new incoming transactions from
// the SePay API (outbound only, no webhook) and matches them to orders.
// Env: SEPAY_BANK (vietqr.app code, e.g. MBBank), SEPAY_ACCOUNT_NUMBER, SEPAY_ACCOUNT_NAME (optional),
//      SEPAY_API_TOKEN (my.sepay.vn → Cấu hình công ty → API Access), SEPAY_PAYMENT_PREFIX (2–5 letters, default QLDU).
const { randomBytes } = require('node:crypto');

const PAYMENT_EXPIRE_MINUTES = 30;
const API_URL = 'https://my.sepay.vn/userapi/transactions/list';

function config(env = process.env) {
    return {
        bank: String(env.SEPAY_BANK || '').trim(),
        account: String(env.SEPAY_ACCOUNT_NUMBER || '').trim(),
        holder: String(env.SEPAY_ACCOUNT_NAME || '').trim(),
        token: String(env.SEPAY_API_TOKEN || '').trim(),
        // Keyword in the transfer content; also the "Đồng bộ giao dịch theo từ khóa" value on my.sepay.vn.
        prefix: String(env.SEPAY_PAYMENT_PREFIX || 'QLDU').trim().toUpperCase(),
    };
}
function isConfigured(env = process.env) {
    const c = config(env);
    return /^[A-Za-z0-9]{2,20}$/.test(c.bank) && /^\d{4,30}$/.test(c.account) && /^[!-~]{16,256}$/.test(c.token)
        && /^[A-Z]{2,5}$/.test(c.prefix) && /^[A-Za-z ]{0,60}$/.test(c.holder);
}
// Random, not guessable; only letters/digits so banks cannot mangle it.
const paymentCode = (env = process.env) => config(env).prefix + randomBytes(8).toString('hex').toUpperCase();

// Finds our code anywhere in the bank content, ignoring case, spaces and punctuation that banks/customers add.
function findPaymentCode(content, env = process.env) {
    const { prefix } = config(env);
    const match = String(content ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').match(new RegExp(`${prefix}([0-9A-F]{16})`));
    return match ? prefix + match[1] : null;
}

function qrUrl(code, amount, env = process.env) {
    const c = config(env);
    const params = new URLSearchParams({ acc: c.account, bank: c.bank, amount: String(amount), des: code, template: 'compact' });
    if (c.holder) params.set('holder', c.holder);
    return `https://vietqr.app/img?${params}`;
}
function transferInfo(order, receivedAmount = 0, env = process.env) {
    const c = config(env);
    const remaining = Math.max(0, Math.round(Number(order.totalAmount)) - Number(receivedAmount));
    return {
        bank: c.bank, accountNumber: c.account, accountName: c.holder, content: order.orderCode,
        amount: remaining, qrUrl: qrUrl(order.orderCode, remaining, env), expiresInMinutes: PAYMENT_EXPIRE_MINUTES,
    };
}

// SePay API row → the shape handleSepayTransaction expects. Amounts arrive as "50000.00" strings, ids as strings.
function toTransaction(row) {
    const amountIn = Number(row?.amount_in), amountOut = Number(row?.amount_out);
    return {
        id: /^\d{1,15}$/.test(String(row?.id ?? '')) ? Number(row.id) : NaN,
        transferType: amountIn > 0 ? 'in' : amountOut > 0 ? 'out' : 'none',
        transferAmount: Number.isFinite(amountIn) && Number.isInteger(amountIn) ? amountIn : NaN,
        content: row?.transaction_content ?? '',
        code: row?.code ?? null,
        referenceCode: row?.reference_number ?? null,
    };
}

/**
 * New transactions of our account, oldest first. since_id is inclusive (>=) in the SePay API.
 * Throws { retryAfterMs } on HTTP 429 so the caller can back off.
 */
async function fetchTransactions({ sinceId, dateMin }, env = process.env, fetchImpl = fetch) {
    const c = config(env);
    // No limit: SePay returns the most recent rows first, a small limit could skip older unseen ones.
    const params = new URLSearchParams({ account_number: c.account });
    if (sinceId) params.set('since_id', String(sinceId));
    else params.set('transaction_date_min', dateMin);
    const response = await fetchImpl(`${API_URL}?${params}`, {
        headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
    });
    if (response.status === 429) {
        const error = new Error('SEPAY_RATE_LIMITED');
        error.retryAfterMs = Math.min(60, Math.max(1, Number(response.headers.get('x-sepay-userapi-retry-after')) || 5)) * 1000;
        throw error;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body?.transactions)) throw new Error(`SEPAY_API_${response.status}`);
    return body.transactions
        .filter(row => String(row?.account_number ?? '') === c.account)
        .map(toTransaction)
        .filter(tx => Number.isSafeInteger(tx.id) && (!sinceId || tx.id >= sinceId))
        .sort((a, b) => a.id - b.id);
}

module.exports = { PAYMENT_EXPIRE_MINUTES, config, isConfigured, paymentCode, findPaymentCode, qrUrl, transferInfo, toTransaction, fetchTransactions };
