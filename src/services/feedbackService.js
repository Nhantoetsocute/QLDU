import { apiUrl } from '../config/api';

// Product reviews and help-center feedback. Every error carries a Vietnamese message, the server's own when it answered.
async function call(path, { token, body, signal } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 12000);
  let res;
  let data;
  try {
    res = await fetch(apiUrl(path), {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body && JSON.stringify(body),
      signal: controller.signal,
    });
    data = await res.json().catch(() => null);
  } catch {
    // The server may have saved it before the timeout, so do not claim it was not sent.
    if (body && controller.signal.aborted) throw new Error('Máy chủ phản hồi quá lâu nên chưa rõ nội dung đã được lưu hay chưa. Vui lòng thử lại sau.');
    throw new Error('Không thể kết nối máy chủ. Vui lòng kiểm tra mạng và thử lại.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
  if (!res.ok || !data) throw new Error(data?.error || 'Máy chủ chưa xử lý được yêu cầu. Vui lòng thử lại.');
  return { status: res.status, data };
}

const reviewsPath = (foodId) => `/api/food/${encodeURIComponent(foodId)}/reviews`;
const unconfirmed = () => new Error('Máy chủ chưa xác nhận yêu cầu. Vui lòng thử lại.');

export async function fetchReviews(foodId, { signal } = {}) {
  // shortcut: only the newest 20 are listed (the total still counts all); add "load more" when a product outgrows that.
  const { data } = await call(`${reviewsPath(foodId)}?limit=20`, { signal });
  if (!Array.isArray(data.reviews)) throw new Error('Không thể tải đánh giá. Vui lòng thử lại.');
  return data;
}

export async function fetchMyReview(foodId, token, { signal } = {}) {
  return (await call(`${reviewsPath(foodId)}/mine`, { token, signal })).data;
}

export async function submitReview(foodId, token, { rating, comment }) {
  const { data } = await call(reviewsPath(foodId), { token, body: { rating, comment } });
  if (data.success !== true) throw unconfirmed();
}

export async function submitFeedback(token, content) {
  const { status } = await call('/api/feedback', { token, body: { content } });
  if (status !== 201) throw unconfirmed();
}
