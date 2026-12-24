const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const load = (fetch) => {
  const module = { exports: {} };
  const source = babel.transformSync(read('src/services/feedbackService.js'), {
    configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
  }).code;
  vm.runInNewContext(source, {
    module, exports: module.exports, require: () => ({ apiUrl: (url) => url }),
    fetch, AbortController, setTimeout, clearTimeout,
  });
  return module.exports;
};
const reply = (status, data, calls = []) => async (url, options) => {
  calls.push({ url, ...options });
  return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status });
};

test('feedback counts as sent only when the server answers 201', async () => {
  const calls = [];
  await load(reply(201, { success: true }, calls)).submitFeedback('token-1', 'Ngon');
  assert.equal(calls[0].url, '/api/feedback');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer token-1');
  assert.deepEqual(JSON.parse(calls[0].body), { content: 'Ngon' });
  await assert.rejects(load(reply(200, { success: true })).submitFeedback('t', 'x'), /chưa xác nhận/);
  await assert.rejects(load(reply(429, { error: 'Bạn gửi góp ý quá nhanh.' })).submitFeedback('t', 'x'), /quá nhanh/);
  await assert.rejects(load(reply(502, '<html>Bad gateway</html>')).submitFeedback('t', 'x'), /chưa xử lý được/);
  await assert.rejects(load(async () => { throw new TypeError('Network request failed'); }).submitFeedback('t', 'x'), /Không thể kết nối/);
});

test('reviews are read and written through the API, showing the server message on refusal', async () => {
  const calls = [];
  const data = { average: 5, total: 1, reviews: [{ id: 1, name: 'An', rating: 5, comment: 'Ngon', date: '25/12/2026' }] };
  assert.equal((await load(reply(200, data, calls)).fetchReviews(3)).total, 1);
  await load(reply(200, { canReview: true, review: null }, calls)).fetchMyReview(3, 'token-1');
  await load(reply(200, { success: true }, calls)).submitReview(3, 'token-1', { rating: 4, comment: 'Ổn' });
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.headers.Authorization]), [
    ['GET', '/api/food/3/reviews?limit=20', undefined],
    ['GET', '/api/food/3/reviews/mine', 'Bearer token-1'],
    ['POST', '/api/food/3/reviews', 'Bearer token-1'],
  ]);
  assert.deepEqual(JSON.parse(calls[2].body), { rating: 4, comment: 'Ổn' });
  await assert.rejects(load(reply(403, { error: 'Bạn cần mua món này trước.' })).submitReview(3, 't', { rating: 4, comment: 'x' }), /cần mua món này/);
  await assert.rejects(load(reply(200, {})).submitReview(3, 't', { rating: 4, comment: 'x' }), /chưa xác nhận/);
  await assert.rejects(load(reply(200, {})).fetchReviews(3), /Không thể tải đánh giá/);
});

test('screens use the server and keep samples labelled', () => {
  const parse = (file) => {
    const code = read(file);
    babel.transformSync(code, {
      configFile: false, babelrc: false,
      plugins: ['@babel/plugin-syntax-jsx', '@babel/plugin-transform-modules-commonjs'],
    });
    return code;
  };
  const detail = parse('src/screens/ProductDetailScreen.js');
  assert.doesNotMatch(detail, /hasPurchased/);
  assert.match(detail, /Đánh giá mẫu/);
  assert.match(detail, /myStatus\?\.canReview/);
  assert.match(detail, /reviewSendingRef\.current\) return/);

  const help = parse('src/screens/HelpCenterScreen.js');
  assert.match(help, /await submitFeedback\(token, feedback\.trim\(\)\);\s*setFeedback\(''\)/);
  assert.match(help, /sendingRef\.current\) return/);
  assert.doesNotMatch(help, /phản hồi sớm/);
});
