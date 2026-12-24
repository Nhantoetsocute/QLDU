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

const money = (value) => `${value.toLocaleString('vi-VN')}đ`;

// Same precedence as the server's voucherDiscount: a fixed amount wins, the cap applies to percentages only.
export const toVoucherItem = ({ id, code, discount, percentage, minOrder, maxDiscount, expiryDate }) => {
  const fixed = Number(discount);
  const value = fixed > 0 ? money(fixed) : `${Number(percentage)}%`;
  const cap = fixed > 0 || maxDiscount == null ? '' : ` (tối đa ${money(Number(maxDiscount))})`;
  const minimum = Number(minOrder) > 0 ? ` cho đơn từ ${money(Number(minOrder))}` : '';
  return {
    id: String(id),
    code,
    label: fixed > 0 ? `${(fixed / 1000).toLocaleString('vi-VN')}K` : value,
    title: `Giảm ${value}${cap}${minimum}`,
    expiry: `Hết hạn ${expiryDate}`,
  };
};

/** Vouchers that can still be used. This endpoint replies with a bare array, not { success }. */
export async function fetchVouchers({ signal } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 12000);
  try {
    const res = await fetch(apiUrl('/api/vouchers'), { signal: controller.signal });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) throw new Error();
    return data.map(toVoucherItem);
  } catch {
    throw new Error('Không thể tải ưu đãi. Vui lòng kiểm tra mạng và thử lại.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
