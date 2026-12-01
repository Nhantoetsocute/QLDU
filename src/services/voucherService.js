import { apiUrl } from '../config/api';

/**
 * Asks the server whether a voucher code applies to this goods subtotal (before shipping).
 * The server computes the discount the same way it will when the order is created.
 * @returns {Promise<{ id: number, code: string, discount: number }>} throws Error with a user-facing message.
 */
export async function checkVoucher(code, subtotal) {
  const trimmed = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,50}$/.test(trimmed)) throw new Error('Mã voucher không hợp lệ.');
  const res = await fetch(apiUrl('/api/vouchers/validate'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: trimmed, orderAmount: subtotal }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.valid || !Number.isSafeInteger(Number(data.voucher?.id))) {
    throw new Error(data?.error || 'Không thể kiểm tra voucher. Hãy thử lại sau.');
  }
  return { id: Number(data.voucher.id), code: trimmed, discount: Number(data.discountAmount) || 0 };
}
