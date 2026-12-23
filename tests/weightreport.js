'use strict';
/**
 * הלקוח בודק את המשקל שהמנהל הזין ומדווח «לא תואם»; המנהל מתקן משקל שמור או דוחה את הדיווח.
 *   node tests/weightreport.js            (Apps Script)
 *   RUNTIME=cf node tests/weightreport.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → 2 קרטונים: מרבי 815.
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
let admin, saleId, prod;
const cust = {}, ord = {};
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const cartons = (k) => J(g.Weights.cartons(ord[k].id));
const credit = (k) => rows('Credits').filter((c) => c.orderId === ord[k].id).reduce((t, c) => t + c.amount, 0);
const due = (k) => J(g.Payments.dueOf(order(k)));
const mails = (type, k) => rows('EmailQueue').filter((m) => m.type === type && m.to === k + '@example.test').length;
const report = (k, i, w, note) => ok('weights.report', { cartonId: cartons(k)[i].id, weightKg: w, note }, cust[k]);
const fix = (k, i, w, expected) => ok('admin.weights.fix', { cartonId: cartons(k)[i].id, weightKg: w, expected }, admin);
const sheet = (k, ws, finish) => {
  const p = ok('admin.weightSheet.preview', { saleId, finish, rows: ws.map((w, i) => ({ cartonId: cartons(k)[i].id, weightKg: w })) }, admin);
  ok('admin.weightSheet.apply', { saleId, finish, orders: p.orders.map((o) => ({ hash: o.hash, rows: o.rows })) }, admin);
  return p.orders[0];
};

console.log('Running weight-report tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: prepaid orders, weights open', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id;
  ok('admin.sales.publish', { saleId }, admin); setNow(at(2026, 12, 6, 8, 1)); tick();
  ['first', 'now', 'self'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 2 }], stationId: v.stations[0].id }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    ok('admin.payments.markPaid', { orderId: ord[k].id, amount: 815 }, admin);
  });
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
});

test('customer checks first: weights saved, nothing settled, one email, expected amount shown to the admin', () => {
  const p = sheet('first', [8, 9], false);
  assert.deepStrictEqual([p.action, p.expect, p.credit], ['WAIT', 'CREDIT', 120]);
  assert.strictEqual(order('first').weightsStatus, 'OPEN'); assert.strictEqual(credit('first'), 0);
  assert.strictEqual(mails('WEIGHTS_READY', 'first'), 1); assert.strictEqual(mails('CREDIT_EARNED', 'first'), 0);
  const w = ok('weights.get', { orderId: ord.first.id }, cust.first);
  assert.ok(w.cartons.every((c) => c.canReport && c.byAdmin && c.locked)); assert.strictEqual(w.cartons[0].finalWeightKg, 8);
  fails('weights.save', { cartonId: cartons('first')[0].id, weightKg: 5 }, cust.first, 'LOCKED');
});

test('a report changes no weight and no money; the admin sees it', () => {
  const w = report('first', 0, 7.5, 'שקלתי בבית');
  assert.deepStrictEqual([w.cartons[0].disputeState, w.cartons[0].disputeKg, w.cartons[0].finalWeightKg], ['OPEN', 7.5, 8]);
  assert.strictEqual(cartons('first')[0].weightKg, 8);
  const v = ok('admin.sales.get', { saleId }, admin);
  assert.strictEqual(v.counts.disputes, 1); assert.ok(/1 לקוחות דיווחו/.test(v.todo.find((t) => t.key === 'weights').detail));
  assert.strictEqual(ok('admin.orders.list', { saleId }, admin).find((o) => o.id === ord.first.id).disputes, 1);
  assert.strictEqual(rows('Alerts').filter((a) => a.kind === 'WEIGHT_DISPUTE').length, 1);
  report('first', 1, 8.5);
  assert.strictEqual(rows('Alerts').filter((a) => a.kind === 'WEIGHT_DISPUTE').length, 1, 'one alert per order');
});

test('only the owner can report, only the admin can fix, and bad values are refused', () => {
  const id = cartons('first')[0].id;
  fails('weights.report', { cartonId: id, weightKg: 7 }, cust.now, 'NOT_FOUND');
  fails('admin.weights.fix', { cartonId: id, weightKg: 7, expected: 8 }, cust.first, 'FORBIDDEN');
  fails('weights.report', { cartonId: id, weightKg: -1 }, cust.first, 'VALIDATION');
  fails('weights.report', { cartonId: id, weightKg: 8 }, cust.first, 'VALIDATION');
  fails('admin.weights.fix', { cartonId: id, weightKg: 7, expected: 9 }, admin, 'STALE');
  ok('weights.save', { cartonId: cartons('self')[0].id, weightKg: 9 }, cust.self);
  fails('weights.report', { cartonId: cartons('self')[0].id, weightKg: 7 }, cust.self, 'STATE');
});

test('accept one report, reject the other; then the customer confirms and gets the right credit', () => {
  fix('first', 0, 7.5, 8);
  const v = ok('admin.weights.fix', { cartonId: cartons('first')[1].id, reject: true }, admin);
  assert.strictEqual(v.finalAmount, null);
  assert.deepStrictEqual(cartons('first').map((c) => [c.weightKg, c.disputeState]), [[7.5, 'FIXED'], [9, 'REJECTED']]);
  assert.strictEqual(ok('admin.sales.get', { saleId }, admin).counts.disputes, 0);
  ok('weights.finish', { orderId: ord.first.id }, cust.first);
  assert.strictEqual(order('first').finalAmount, 16.5 * 40 + 15); assert.strictEqual(credit('first'), 140);
});

test('after the order is settled: fixes move the credit both ways, and turn into a payment when needed', () => {
  sheet('now', [8, 9], true);
  assert.strictEqual(mails('WEIGHTS_READY', 'now'), 0);
  assert.strictEqual(credit('now'), 120);
  report('now', 0, 7);
  assert.strictEqual(credit('now'), 120);
  fix('now', 0, 7, 8); assert.strictEqual(order('now').finalAmount, 655); assert.strictEqual(credit('now'), 160);
  fix('now', 0, 8, 7); assert.strictEqual(credit('now'), 120);
  fix('now', 0, 12, 8); assert.strictEqual(credit('now'), 0); assert.strictEqual(due('now'), 40); assert.strictEqual(order('now').paymentStatus, 'AWAITING_PAYMENT');
  fix('now', 0, 11, 12); assert.strictEqual(due('now'), 0); assert.strictEqual(credit('now'), 0); assert.strictEqual(order('now').paymentStatus, 'CHARGED');
  fix('now', 0, 8, 11); assert.strictEqual(credit('now'), 120);
  const log = rows('AuditLog').filter((a) => a.action === 'WEIGHT_CORRECTED_BY_ADMIN' && a.entityId === ord.now.id);
  assert.strictEqual(log.length, 5); assert.ok(log.every((a) => a.actorId));
});

test('a carton locked at the maximum weight can be reported too; a report can be cancelled', () => {
  setNow(at(2026, 12, 13, 12, 0)); tick();
  assert.strictEqual(order('self').weightsStatus, 'DEFAULTED');
  report('self', 1, 8); assert.strictEqual(report('self', 1, null).cartons[1].disputeState, '');
  report('self', 1, 8); fix('self', 1, 8, 10);
  assert.strictEqual(order('self').finalAmount, 17 * 40 + 15); assert.strictEqual(credit('self'), 120);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
