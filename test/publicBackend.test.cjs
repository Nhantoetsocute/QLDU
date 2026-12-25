const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const { findTunnelUrl, findPublicUrl } = require('../scripts/public-backend');
const { runChecks } = require('../scripts/check-public-security');

test('app lock countdown follows the server Fibonacci sequence', () => {
  const module = { exports: {} };
  const source = babel.transformSync(fs.readFileSync(path.join(__dirname, '../src/services/lockDelay.js'), 'utf8'), {
    configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
  }).code;
  vm.runInNewContext(source, { module, exports: module.exports });
  const delays = Array.from({ length: 13 }, (_, i) => module.exports.lockSeconds(i + 4));
  assert.deepEqual(delays, [30, 30, 60, 90, 150, 240, 390, 630, 1020, 1650, 2670, 3600, 3600]);
});

test('tunnel URL is read from cloudflared output, not from its API error messages', () => {
  assert.equal(findTunnelUrl('2026 INF |  https://odd-words-here.trycloudflare.com  |'), 'https://odd-words-here.trycloudflare.com');
  assert.equal(findTunnelUrl('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel"'), null);
});

test('a token tunnel uses the configured URL, only after cloudflared connects', () => {
  const env = { TUNNEL_TOKEN: 'token', TUNNEL_PUBLIC_URL: 'https://api.example.invalid' };
  assert.equal(findPublicUrl('INF Starting tunnel', env), null);
  assert.equal(findPublicUrl('INF Registered tunnel connection connIndex=0', env), 'https://api.example.invalid');
  assert.equal(findPublicUrl('INF |  https://odd-words-here.trycloudflare.com  |', {}), 'https://odd-words-here.trycloudflare.com');
});

test('security check passes a hardened server and fails an open one', async () => {
  const reply = (status, data = {}, headers = {}) => new Response(JSON.stringify(data), { status, headers });
  const secureHeaders = {
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'strict-transport-security': 'max-age=31536000', 'cache-control': 'no-store',
  };
  let logins = 0;
  let health = 0;
  const hardened = async (url, { headers, body }) => {
    const { protocol, pathname } = new URL(url);
    if (protocol === 'http:') return reply(426);
    if (pathname === '/api/health') return ++health > 5 ? reply(429) : reply(200, {}, secureHeaders);
    if (pathname === '/api/user/profile') return reply(401);
    if (pathname === '/api/auth/register') return reply(400, { code: 'CAPTCHA_REQUIRED' });
    if (pathname === '/api/auth/login') return ++logins > 2 ? reply(400, { code: 'CAPTCHA_REQUIRED' }) : reply(401);
    if (pathname === '/api/cart') return reply(headers['Content-Type'] === 'text/plain' ? 415 : body.length > 65536 ? 413 : 401);
    return reply(404);
  };
  const lines = [];
  assert.equal(await runChecks('https://shop.example.invalid', { request: hardened, log: line => lines.push(line) }), 0, lines.join('\n'));
  assert.equal(lines.length, 10);
  const open = async () => reply(200, {}, { 'x-powered-by': 'Express' });
  assert.equal(await runChecks('https://shop.example.invalid', { request: open, log: () => {} }), 9); // only the health check passes
});
