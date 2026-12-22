const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

function loadEsm(relativePath) {
  const module = { exports: {} };
  const source = babel.transformSync(fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8'), {
    configFile: false,
    babelrc: false,
    plugins: ['@babel/plugin-transform-modules-commonjs'],
  }).code;
  vm.runInNewContext(source, { module, exports: module.exports });
  return module.exports;
}

function parseJsx(relativePath) {
  const code = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
  babel.transformSync(code, {
    configFile: false,
    babelrc: false,
    plugins: ['@babel/plugin-syntax-jsx', '@babel/plugin-transform-modules-commonjs'],
  });
  return code;
}

test('orderRules detects >30-unit orders requiring SePay prepayment', () => {
  const rules = loadEsm('src/services/orderRules.js');
  assert.equal(rules.LARGE_ORDER_UNITS, 30);
  assert.equal(rules.totalOrderQuantity([{ quantity: 10 }, { quantity: 20 }]), 30);
  assert.equal(rules.requiresPrepayment(30), false);
  assert.equal(rules.requiresPrepayment(31), true);
  assert.match(rules.prepaymentNotice(31), /30 món.*SePay/i);
});

test('cancelOrderConfirmMessage warns before cancelling SePay orders but not COD orders', () => {
  const rules = loadEsm('src/services/orderRules.js');
  const sepayMsg = rules.cancelOrderConfirmMessage('QLDU123', 'SEPAY');
  assert.match(sepayMsg, /Nếu bạn đã chuyển khoản cho đơn này, đừng huỷ/);
  const sepayLower = rules.cancelOrderConfirmMessage('QLDU123', 'SePay');
  assert.match(sepayLower, /Nếu bạn đã chuyển khoản cho đơn này, đừng huỷ/);
  const codMsg = rules.cancelOrderConfirmMessage('ORD123', 'COD');
  assert.doesNotMatch(codMsg, /chuyển khoản/);
});

test('SePayScreen only creates an order when the user taps "Tạo mã thanh toán" and guards double taps', () => {
  const code = parseJsx('src/screens/SePayScreen.js');
  // Ensure create-payment is NOT called from useEffect on mount.
  assert.doesNotMatch(code, /useEffect\(\(\)\s*=>\s*\{[\s\S]*?create-payment/);
  assert.match(code, /Tạo mã thanh toán/);
  assert.match(code, /creatingRef\.current \|\| createdRef\.current/);
  assert.match(code, /isReservation/);
});

test('OrderTrackingScreen, CheckoutScreen, and ProductDetailScreen parse cleanly and wire order rules', () => {
  const tracking = parseJsx('src/screens/OrderTrackingScreen.js');
  assert.match(tracking, /cancelOrderConfirmMessage/);

  const checkout = parseJsx('src/screens/CheckoutScreen.js');
  assert.match(checkout, /requiresPrepayment/);
  assert.match(checkout, /prepaymentNotice/);

  const detail = parseJsx('src/screens/ProductDetailScreen.js');
  assert.match(detail, /requiresPrepayment/);
  assert.match(detail, /prepaymentNotice/);
});
