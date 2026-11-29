'use strict';
/**
 * האתר הישן ב-Apps Script אחרי הכיבוי (src/Retired.gs): התזמונים מוחקים את עצמם, האתר וה-API מפנים לכתובת החדשה,
 * ושליח הדוא"ל עבור Cloudflare (?hook=mail) ממשיך לעבוד.
 *   node tests/retired.js
 */
const assert = require('assert');
const { load } = require('./harness');
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e)); }
}
const g = load({ retired: true, props: { ENV: 'dev', ADMIN_EMAILS: 'admin@example.test', WEBAPP_URL: 'https://app.test/exec' } });
const store = g.__store;
const post = (parameter, body) => JSON.parse(g.doPost({ parameter, postData: { contents: body } }).getContent());

console.log('Running retired-site tests…');
test('the next scheduled run deletes all triggers and does nothing else', () => {
  g.setup();
  assert.strictEqual(store.triggers.length, 2);
  const mailsBefore = store.mails.length;
  g.tick();
  assert.strictEqual(store.triggers.length, 0);
  assert.strictEqual(store.mails.length, mailsBefore);
  g.dailyMaintenance();   // safe when nothing is left
});
test('API calls get a clear "moved" answer with the new address', () => {
  const r = post({}, JSON.stringify({ a: 'app.boot', p: {} }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'MOVED');
  assert.ok(r.error.message.indexOf('orders.karlin-ofot.workers.dev') >= 0);
});
test('the mail relay for Cloudflare is still routed (not "moved")', () => {
  const r = post({ hook: 'mail' }, JSON.stringify({ ts: 1, to: 'x@example.test', subject: 's', html: 'h', sig: 'bad' }));
  assert.notStrictEqual((r.error || {}).code, 'MOVED');
  assert.ok(r.error === 'disabled' || r.error === 'forbidden', 'relay answered: ' + JSON.stringify(r));
});
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
