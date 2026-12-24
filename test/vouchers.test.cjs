const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

const load = (fetch) => {
  const module = { exports: {} };
  const source = babel.transformSync(fs.readFileSync(path.join(__dirname, '../src/services/voucherService.js'), 'utf8'), {
    configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
  }).code;
  vm.runInNewContext(source, {
    module, exports: module.exports, require: () => ({ apiUrl: (url) => url }),
    fetch, AbortController, setTimeout, clearTimeout,
  });
  return module.exports;
};

// As the API sends it: DECIMAL columns are strings.
const row = {
  id: 1, code: 'WELCOME10', discount: '0.00', percentage: '10.00', minOrder: '50000.00', maxDiscount: null, expiryDate: '31/12/2026',
};

test('voucher rows become the text shown on the offers screen', () => {
  const { toVoucherItem } = load();
  const shown = (changes) => {
    const { label, title } = toVoucherItem({ ...row, ...changes });
    return [label, title];
  };
  assert.equal(toVoucherItem(row).code, 'WELCOME10');
  assert.equal(toVoucherItem(row).expiry, 'Hết hạn 31/12/2026');
  assert.deepEqual(shown({}), ['10%', 'Giảm 10% cho đơn từ 50.000đ']);
  assert.deepEqual(shown({ maxDiscount: '20000.00' }), ['10%', 'Giảm 10% (tối đa 20.000đ) cho đơn từ 50.000đ']);
  // A fixed amount wins over the percentage and is never capped, like voucherDiscount on the server.
  assert.deepEqual(shown({ discount: '20000.00', maxDiscount: '5000.00' }), ['20K', 'Giảm 20.000đ cho đơn từ 50.000đ']);
  assert.deepEqual(shown({ minOrder: '0.00' }), ['10%', 'Giảm 10%']);
});

test('fetchVouchers reads a bare array and rejects any other reply', async () => {
  const reply = (status, data) => async () => new Response(JSON.stringify(data), { status });
  const list = await load(reply(200, [row])).fetchVouchers();
  assert.equal(list[0].code, 'WELCOME10');
  await assert.rejects(load(reply(500, { error: 'Lỗi máy chủ' })).fetchVouchers(), /Không thể tải ưu đãi/);
  await assert.rejects(load(reply(500, [])).fetchVouchers(), /Không thể tải ưu đãi/);
  await assert.rejects(load(reply(200, { success: true })).fetchVouchers(), /Không thể tải ưu đãi/);
});
