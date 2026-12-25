'use strict';
/**
 * תזכורת משקלים חוזרת (המנהל, מדף המכירה): תצוגה מקדימה, שליחה רק עם קוד התצוגה, פעם אחת ביום לכל הזמנה.
 *   node tests/remind.js            (Apps Script)
 *   RUNTIME=cf node tests/remind.js (Cloudflare)
 * כל הנתונים סינתטיים.
 */
const assert = require('assert');
const CF = process.env.RUNTIME === 'cf';
const { load } = require(CF ? './harness-cf' : './harness');

let passed = 0, failed = 0;
const results = [];
function test(name, fn) {
  try { fn(); passed++; results.push('  ✓ ' + name); }
  catch (e) { failed++; results.push('  ✗ ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e)); }
}
const J = (x) => JSON.parse(JSON.stringify(x));
const ADMIN = 'admin@example.test';
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/' } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail' + (code ? ' with ' + code : ''));
  if (code) assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, prod, station;
const cust = {}, ord = {};
const preview = () => ok('admin.weights.remindPreview', { saleId }, admin);
const send = (hash) => ok('admin.weights.remindSend', { saleId, hash }, admin);
const reminders = () => rows('EmailQueue').filter((m) => m.type === 'WEIGHTS_REMINDER');
const stateOf = (r, k) => r.orders.find((o) => o.orderId === ord[k].id).state;
function finishAll(k) {
  ok('weights.get', { orderId: ord[k].id }, cust[k]).cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: 9 }, cust[k]));
  ok('weights.finish', { orderId: ord[k].id }, cust[k]);
}

console.log('Running weights-reminder resend tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup; before the weights stage there is nothing to send', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ['part', 'none', 'done', 'nomail', 'late'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 2 }], stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    ok('admin.payments.markPaid', { orderId: ord[k].id, amount: 815 }, admin);
  });
  const r = preview();
  assert.ok(r.problems.some((p) => /לא פתוחות/.test(p)), JSON.stringify(r.problems));
  fails('admin.weights.remindSend', { saleId, hash: r.hash }, admin, 'STATE');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  ok('weights.save', { cartonId: ok('weights.get', { orderId: ord.part.id }, cust.part).cartons[0].id, weightKg: 9 }, cust.part);
  finishAll('done');
  g.Db.update('Customers', g.Db.get('Orders', ord.nomail.id).customerId, { email: '' });
});

test('preview lists every order still waiting for weights and changes nothing', () => {
  const before = rows('EmailQueue').length;
  const r = preview();
  assert.deepStrictEqual(r.problems, []);
  assert.deepStrictEqual(r.totals, { send: 3, sentToday: 0, noEmail: 1 });
  assert.ok(!r.orders.some((o) => o.orderId === ord.done.id), 'a finished order is not listed');
  const part = r.orders.find((o) => o.orderId === ord.part.id);
  assert.strictEqual(part.entered, 1); assert.strictEqual(part.cartons, 2);
  assert.strictEqual(stateOf(r, 'nomail'), 'NO_EMAIL');
  assert.ok(r.deadlineText, 'the automatic charge time is shown');
  assert.strictEqual(rows('EmailQueue').length, before);
});

test('send needs the preview code; queues one reminder per order and logs it', () => {
  fails('admin.weights.remindSend', { saleId, hash: 'x'.repeat(64) }, admin, 'STALE');
  fails('admin.weights.remindSend', { saleId, hash: preview().hash }, cust.part, 'FORBIDDEN');
  const r = send(preview().hash);
  assert.strictEqual(r.queued, 3);
  const m = reminders();
  assert.strictEqual(m.length, 3);
  assert.ok(m.every((x) => /^wrem:.+:2026-12-10$/.test(x.dedupeKey)), m.map((x) => x.dedupeKey).join());
  assert.deepStrictEqual(m.map((x) => x.to).sort(), ['late@example.test', 'none@example.test', 'part@example.test']);
  assert.ok(/השלמת עדכון משקלים/.test(m[0].subject), m[0].subject);
  assert.ok(rows('AuditLog').some((a) => a.action === 'WEIGHTS_REMINDER_RESENT' && a.details.queued === 3));
});

test('one order from the list: only that customer gets the mail, once a day', () => {
  setNow(at(2026, 12, 10, 9, 0));
  const one = (orderId) => ok('admin.weights.remindPreview', { saleId, orderId }, admin);
  assert.deepStrictEqual(one(ord.done.id).orders, [], 'weights already approved');
  assert.strictEqual(one(ord.part.id).totals.sentToday, 1);
  g.Db.removeWhere('EmailQueue', (m) => m.type === 'WEIGHTS_REMINDER' && m.to === 'part@example.test');
  const r = one(ord.part.id);
  assert.deepStrictEqual(r.orders.map((o) => o.orderId), [ord.part.id]);
  assert.strictEqual(ok('admin.weights.remindSend', { saleId, orderId: ord.part.id, hash: r.hash }, admin).queued, 1);
  assert.strictEqual(reminders().filter((m) => m.to === 'part@example.test').length, 1);
  assert.strictEqual(reminders().length, 3, 'nobody else got another mail');
  fails('admin.weights.remindSend', { saleId, orderId: ord.part.id, hash: one(ord.part.id).hash }, admin, 'VALIDATION');
});

test('a second click the same day sends nothing again', () => {
  const old = preview();
  assert.deepStrictEqual(old.totals, { send: 0, sentToday: 3, noEmail: 1 });
  fails('admin.weights.remindSend', { saleId, hash: old.hash }, admin, 'VALIDATION');
  tick();
  assert.strictEqual(reminders().length, 3);
});

test('next day: another round; if the list changed since the preview, send is refused', () => {
  setNow(at(2026, 12, 11, 9, 0));
  const r = preview();
  assert.strictEqual(r.totals.send, 3);
  finishAll('late');
  fails('admin.weights.remindSend', { saleId, hash: r.hash }, admin, 'STALE');
  const r2 = preview();
  assert.strictEqual(r2.totals.send, 2);
  assert.strictEqual(send(r2.hash).queued, 2);
  assert.strictEqual(reminders().filter((m) => /:2026-12-11$/.test(m.dedupeKey)).length, 2);
});

test('the automatic day-3 reminder counts as today\'s reminder', () => {
  setNow(at(2026, 12, 12, 21, 35)); tick();
  const auto = reminders().filter((m) => /^wrem:[^:]+$/.test(m.dedupeKey));
  assert.strictEqual(auto.length, 2, 'the automatic reminder went to the two open orders with an email');
  const r = preview();
  assert.deepStrictEqual(r.totals, { send: 0, sentToday: 2, noEmail: 1 });
});

test('blocked while weights are paused, the email type is off, or the automatic charge time has passed', () => {
  setNow(at(2026, 12, 13, 8, 0));
  ok('admin.settings.save', { settings: { weightsPauseUntil: '2026-12-13T09:00' } }, admin);
  assert.ok(preview().problems.some((p) => /חסום/.test(p)));
  fails('admin.weights.remindSend', { saleId, hash: preview().hash }, admin, 'STATE');
  ok('admin.settings.save', { settings: { weightsPauseUntil: '' } }, admin);
  ok('admin.settings.save', { toggles: { WEIGHTS_REMINDER: false } }, admin);
  assert.ok(preview().problems.some((p) => /כבוי/.test(p)));
  ok('admin.settings.save', { toggles: { WEIGHTS_REMINDER: true } }, admin);
  assert.deepStrictEqual(preview().problems, []);
  setNow(g.Weights.defaultChargeAt(g.Db.get('Sales', saleId)) + 60000);
  assert.ok(preview().problems.some((p) => /עבר/.test(p)));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
