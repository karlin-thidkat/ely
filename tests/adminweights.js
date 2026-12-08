'use strict';
/**
 * הזנת משקל בפועל ע"י המנהל להזמנה שהלקוח לא הזין בה משקל – גם אחרי סגירת חלון ההזנה.
 *   node tests/adminweights.js            (Apps Script)
 *   RUNTIME=cf node tests/adminweights.js (Cloudflare)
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
let admin, saleId, prod, station;
const cust = {}, ord = {};
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const cartons = (k) => J(g.Weights.cartons(ord[k].id));
const adminSave = (k, weights, extra) => ok('admin.weights.save', Object.assign({ orderId: ord[k].id, weights }, extra || {}), admin);
const missingOf = () => { const m = {}; ok('admin.orders.list', { saleId }, admin).forEach((o) => { m[o.id] = o.missingWeights; }); return m; };
const credit = (k) => rows('Credits').filter((c) => c.orderId === ord[k].id).reduce((t, c) => t + c.amount, 0);

console.log('Running admin weight-entry tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: four prepaid orders, weights open', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ['part', 'none', 'late', 'heavy'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 2 }], stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    ok('admin.payments.markPaid', { orderId: ord[k].id, amount: 815 }, admin);
  });
  assert.deepStrictEqual(Object.values(missingOf()), [0, 0, 0, 0], 'no markers before the weights stage');
  fails('admin.weights.save', { orderId: ord.none.id, weights: [{ cartonId: cartons('none')[0].id, weightKg: 9 }] }, admin, 'STATE');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  const c = cartons('part');
  ok('weights.save', { cartonId: c[0].id, weightKg: 9 }, cust.part);      // הלקוח הזין קרטון אחד מתוך שניים
});

test('the admin sees which orders and cartons are missing a weight', () => {
  const m = missingOf();
  assert.strictEqual(m[ord.part.id], 1);
  assert.strictEqual(m[ord.none.id], 2);
  assert.strictEqual(ok('admin.sales.get', { saleId }, admin).counts.missingWeights, 4);
  const v = ok('admin.orders.get', { orderId: ord.part.id }, admin);
  assert.strictEqual(v.missingWeights, 1);
  assert.deepStrictEqual(v.cartons.map((c) => c.missing), [false, true]);
  assert.strictEqual(v.cartons[0].weightSourceLabel, 'הוזן ע"י הלקוח');
});

test('only an admin, and never over a weight the customer already saved', () => {
  const c = cartons('part');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[1].id, weightKg: 8 }] }, cust.part, 'FORBIDDEN');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[0].id, weightKg: 5 }] }, admin, 'LOCKED');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: cartons('none')[0].id, weightKg: 5 }] }, admin, 'NOT_FOUND');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[1].id, weightKg: 0 }] }, admin, 'VALIDATION');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[1].id, weightKg: 500 }] }, admin, 'VALIDATION');
  assert.strictEqual(cartons('part')[0].weightKg, 9, 'the customer weight is unchanged');
});

test('while the window is open: the admin weight is final – the customer cannot change it', () => {
  const c = cartons('none');
  fails('admin.weights.save', { orderId: ord.none.id, weights: [{ cartonId: c[0].id, weightKg: 9 }], finish: true }, admin, 'MISSING_WEIGHTS');
  assert.strictEqual(cartons('none')[0].weightKg, null, 'nothing saved when the confirmation is refused');
  const v = adminSave('none', [{ cartonId: c[0].id, weightKg: 9 }]);
  assert.strictEqual(v.missingWeights, 1);
  assert.strictEqual(v.cartons[0].weightSourceLabel, 'הוזן ע"י המנהל');
  assert.strictEqual(v.cartons[0].weightByName, 'מנהל בדיקה');
  fails('weights.save', { cartonId: c[0].id, weightKg: 7 }, cust.none, 'LOCKED');
  fails('admin.weights.save', { orderId: ord.none.id, weights: [{ cartonId: c[0].id, weightKg: 7 }] }, admin, 'LOCKED');
  const w = ok('weights.get', { orderId: ord.none.id }, cust.none);
  assert.strictEqual(w.cartons[0].locked, true);
  assert.strictEqual(w.cartons[0].finalWeightKg, 9);
  assert.strictEqual(w.entered, 1);
  const log = rows('AuditLog').filter((a) => a.action === 'WEIGHTS_ENTERED_BY_ADMIN' && a.entityId === ord.none.id);
  assert.strictEqual(log.length, 1);
  assert.ok(log[0].actorId && log[0].actorRole === 'admin' && log[0].ts > 0, 'who and when');
  assert.strictEqual(rows('WeightUpdates').filter((u) => u.kind === 'ADMIN_ENTER').length, 1);
});

test('the admin completes the weights and confirms for the customer; payment continues (credit)', () => {
  const c = cartons('none');
  const v = adminSave('none', [{ cartonId: c[1].id, weightKg: 8 }], { finish: true });
  assert.strictEqual(v.weightsStatus, 'FINISHED');
  assert.strictEqual(v.finalAmount, 17 * 40 + 15);
  assert.strictEqual(v.paymentStatus, 'CHARGED');
  assert.strictEqual(v.creditEarned, 120);
  assert.deepStrictEqual(cartons('none').map((x) => x.weightSource), ['ADMIN', 'ADMIN']);
  assert.ok(rows('AuditLog').some((a) => a.action === 'WEIGHTS_CONFIRMED_BY_ADMIN' && a.entityId === ord.none.id));
});

test('after the window closed (locked at the max weight): the admin enters the real weight; credit follows', () => {
  setNow(at(2026, 12, 13, 12, 0)); tick();
  let o = order('part');
  assert.strictEqual(o.weightsStatus, 'DEFAULTED');
  assert.strictEqual(o.finalAmount, 19 * 40 + 15);
  assert.strictEqual(o.paymentStatus, 'CHARGED');
  assert.strictEqual(credit('part'), 40);
  assert.strictEqual(missingOf()[ord.part.id], 1, 'the max-weight carton is still marked');
  const c = cartons('part');
  assert.strictEqual(c[1].weightSource, 'MAX_DEFAULT');
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[0].id, weightKg: 5 }] }, admin, 'LOCKED');
  fails('weights.save', { cartonId: c[1].id, weightKg: 8 }, cust.part);
  const v = adminSave('part', [{ cartonId: c[1].id, weightKg: 8 }]);
  assert.strictEqual(v.finalAmount, 17 * 40 + 15);
  assert.strictEqual(v.paymentStatus, 'CHARGED');
  assert.strictEqual(v.creditEarned, 120);
  assert.strictEqual(credit('part'), 120);
  assert.strictEqual(v.missingWeights, 0);
  assert.strictEqual(cartons('part')[1].finalWeightKg, 8);
  fails('admin.weights.save', { orderId: ord.part.id, weights: [{ cartonId: c[1].id, weightKg: 7 }] }, admin, 'LOCKED');
  const log = rows('AuditLog').filter((a) => a.action === 'WEIGHTS_ENTERED_BY_ADMIN' && a.entityId === ord.part.id)[0];
  assert.strictEqual(log.details.afterLock, true);
  assert.strictEqual(log.details.finalBefore, 775);
  assert.strictEqual(log.details.finalAfter, 695);
});

test('after the window closed, a weight above the max: the customer is asked for the difference only', () => {
  const c = cartons('heavy');
  assert.strictEqual(order('heavy').paymentStatus, 'CHARGED');
  const v = adminSave('heavy', [{ cartonId: c[0].id, weightKg: 11 }, { cartonId: c[1].id, weightKg: 10.5 }]);
  assert.strictEqual(v.finalAmount, 21.5 * 40 + 15);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(v.due, 60);
  assert.ok(rows('EmailQueue').some((r) => r.type === 'PAYMENT_REQUEST' && r.dedupeKey.indexOf('payreq:' + ord.heavy.id) === 0));
});

test('a partly entered order: one carton now, the other later', () => {
  const c = cartons('late');
  let v = adminSave('late', [{ cartonId: c[0].id, weightKg: 9 }]);
  assert.strictEqual(v.missingWeights, 1);
  assert.strictEqual(v.finalAmount, 19 * 40 + 15);
  v = adminSave('late', [{ cartonId: c[1].id, weightKg: 9 }]);
  assert.strictEqual(v.finalAmount, 18 * 40 + 15);
  assert.strictEqual(v.creditEarned, 80);
  assert.strictEqual(credit('late'), 80);
  assert.strictEqual(ok('admin.sales.get', { saleId }, admin).counts.missingWeights, 0);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
