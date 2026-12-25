'use strict';
/**
 * תיקון המשקל המרבי אחרי פתיחת המשקלים (WeightFix): תצוגה מקדימה, ביצוע באישור, מייל ללקוחות,
 * והזנת משקל בפועל ע"י הלקוח עד מועד היעד בהזמנות שכבר ננעלו.
 *   node tests/weightfix.js            (Apps Script)
 *   RUNTIME=cf node tests/weightfix.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג; מוצר A 40 ₪ לק"ג, מוצר B 30 ₪ לק"ג; דמי הזמנה 15 ₪.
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
const emails = (type) => rows('EmailQueue').filter((r) => r.type === type);

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, A, B, station;
const cust = {}, ord = {};
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const cartons = (k) => J(g.Weights.cartons(ord[k].id));
const credit = (k) => Math.round(rows('Credits').filter((c) => c.orderId === ord[k].id).reduce((t, c) => t + c.amount, 0) * 100) / 100;
const fix = (weights, extra) => Object.assign({ saleId, weights }, extra || {});
const inputAt = (ms) => g.Time.toInput(ms);

console.log('Running weight-fix tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: three prepaid orders, weights open', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כנפיים', cartonTypeId: ct, pricePerKg: 30 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  A = v.products.find((p) => p.name === 'עוף שלם').id; B = v.products.find((p) => p.name === 'כנפיים').id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const baskets = { done: [{ saleProductId: A, qty: 2 }], none: [{ saleProductId: A, qty: 2 }, { saleProductId: B, qty: 1 }], part: [{ saleProductId: A, qty: 2 }] };
  Object.keys(baskets).forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: baskets[k], stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    ok('admin.payments.markPaid', { orderId: ord[k].id, amount: order(k).maxTotal }, admin);
  });
  assert.strictEqual(order('none').maxTotal, 2 * 10 * 40 + 10 * 30 + 15);
  fails('admin.weightFix.preview', fix({ [A]: 12 }), admin, 'STATE');      // לפני פתיחת המשקלים
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  const d = cartons('done');
  ok('weights.save', { cartonId: d[0].id, weightKg: 9 }, cust.done);
  ok('weights.save', { cartonId: d[1].id, weightKg: 9 }, cust.done);
  ok('weights.finish', { orderId: ord.done.id }, cust.done);
  ok('weights.save', { cartonId: cartons('part')[0].id, weightKg: 9.5 }, cust.part);
});

let p1;
test('preview: per product, only cartons without a weight, nothing changes', () => {
  const base = ok('admin.weightFix.preview', { saleId }, admin);
  assert.deepStrictEqual(base.products.map((p) => [p.name, p.currentMaxKg]).sort(), [['כנפיים', 10], ['עוף שלם', 10]]);
  assert.strictEqual(base.orders.length, 0);
  fails('admin.weightFix.preview', fix({ [A]: 12 }), cust.none);
  fails('admin.weightFix.preview', fix({ nope: 12 }), admin, 'VALIDATION');
  fails('admin.weightFix.preview', fix({ [A]: -1 }), admin, 'VALIDATION');
  const before = J(rows('OrderCartons'));
  p1 = ok('admin.weightFix.preview', fix({ [A]: 12 }), admin);
  assert.strictEqual(p1.totals.orders, 2);
  assert.strictEqual(p1.totals.openOrders, 2);
  assert.strictEqual(p1.totals.lockedOrders, 0);
  assert.strictEqual(p1.totals.cartons, 3, 'none: 2 cartons of A; part: the one without a weight');
  assert.strictEqual(p1.needsDeadline, false);
  const byRef = {}; p1.orders.forEach((o) => { byRef[o.orderId] = o; });
  assert.ok(!byRef[ord.done.id], 'the customer who entered every weight is not touched');
  assert.strictEqual(byRef[ord.none.id].extra, 2 * 2 * 40);
  assert.strictEqual(byRef[ord.part.id].extra, 2 * 40);
  assert.strictEqual(p1.totals.extra, 240);
  assert.deepStrictEqual(rows('OrderCartons'), before, 'the preview changes nothing');
  assert.strictEqual(emails('WEIGHT_FIX').length, 0);
});

test('apply needs the current preview: a stale or missing code is refused', () => {
  fails('admin.weightFix.apply', fix({ [A]: 12 }), admin, 'STALE');
  fails('admin.weightFix.apply', fix({ [A]: 12 }, { hash: 'x' }), admin, 'STALE');
  const c = cartons('part');
  ok('weights.save', { cartonId: c[1].id, weightKg: 9 }, cust.part);       // לקוח הזין משקל אחרי התצוגה המקדימה
  fails('admin.weightFix.apply', fix({ [A]: 12 }, { hash: p1.hash }), admin, 'STALE');
  ok('weights.save', { cartonId: c[1].id, weightKg: null }, cust.part);
  fails('admin.weightFix.apply', fix({ [A]: 12 }, { hash: p1.hash }), cust.none);
  assert.strictEqual(emails('WEIGHT_FIX').length, 0);
});

test('open orders: the max weight is raised; entered weights stay; mail is queued; audit', () => {
  const p = ok('admin.weightFix.preview', fix({ [A]: 12 }), admin);
  const r = ok('admin.weightFix.apply', fix({ [A]: 12 }, { hash: p.hash }), admin);
  assert.strictEqual(r.applied, true);
  assert.deepStrictEqual(cartons('none').map((c) => c.maxWeightKg), [12, 12, 10], 'B is unchanged');
  assert.deepStrictEqual(cartons('part').map((c) => [c.weightKg, c.maxWeightKg]), [[9.5, 10], [null, 12]]);
  assert.deepStrictEqual(cartons('done').map((c) => c.maxWeightKg), [10, 10]);
  assert.strictEqual(order('none').weightsStatus, 'OPEN');
  assert.strictEqual(order('none').finalAmount, null);
  assert.strictEqual(order('none').paymentStatus, 'PREPAID', 'no payment request before the lock');
  const m = emails('WEIGHT_FIX');
  assert.strictEqual(m.length, 2);
  const mine = m.find((x) => x.to === 'none@example.test');
  assert.strictEqual(mine.subject, 'עדכון חשוב לגבי משקל הקרטונים והחיוב');
  assert.ok(/עוף שלם/.test(mine.html) && /12 ק"ג/.test(mine.html) && /page=weights/.test(mine.html) && /מתנצלים/.test(mine.html), 'content');
  assert.ok(!/nedar\.im/.test(mine.html), 'no pay link while nothing is due');
  assert.ok(!m.some((x) => x.to === 'done@example.test'));
  const sum = rows('AuditLog').filter((a) => a.action === 'WEIGHT_FIX_APPLIED');
  assert.strictEqual(sum.length, 1);
  assert.strictEqual(sum[0].details.products[0].toKg, 12);
  assert.strictEqual(rows('AuditLog').filter((a) => a.action === 'WEIGHT_FIX_ORDER').length, 2);
  assert.strictEqual(rows('WeightUpdates').filter((u) => u.kind === 'MAX_FIX').length, 3);
  const again = ok('admin.weightFix.preview', fix({ [A]: 12 }), admin);
  assert.strictEqual(again.orders.length, 0, 'applying the same weight again does nothing');
  fails('admin.weightFix.apply', fix({ [A]: 12 }, { hash: again.hash }), admin, 'VALIDATION');
  const w = ok('weights.get', { orderId: ord.none.id }, cust.none);
  assert.strictEqual(w.cartons[0].maxWeightKg, 12);
  assert.strictEqual(w.fixOpen, false);
});

test('the automatic lock charges by the new max weight', () => {
  setNow(J(g.Db.get('Sales', saleId)).defaultChargeAt + 60000); tick();
  const o = order('none');
  assert.strictEqual(o.weightsStatus, 'DEFAULTED');
  assert.strictEqual(o.finalAmount, 2 * 12 * 40 + 10 * 30 + 15);
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(g.Payments.dueOf(o), 160);
});

let reqBefore;
test('locked orders: needs a future deadline; amount, payment and mail with the pay link', () => {
  fails('admin.weightFix.preview', fix({ [A]: 13, [B]: 11 }, { deadline: inputAt(g.Time.now() - 3600000) }), admin, 'VALIDATION');
  const noDl = ok('admin.weightFix.preview', fix({ [A]: 13, [B]: 11 }), admin);
  assert.strictEqual(noDl.needsDeadline, true);
  fails('admin.weightFix.apply', fix({ [A]: 13, [B]: 11 }, { hash: noDl.hash }), admin, 'VALIDATION');
  const dl = inputAt(g.Time.now() + 2 * 86400000);
  const p = ok('admin.weightFix.preview', fix({ [A]: 13, [B]: 11 }, { deadline: dl }), admin);
  assert.strictEqual(p.totals.lockedOrders, 2);
  const none = p.orders.find((o) => o.orderId === ord.none.id);
  assert.strictEqual(none.cartons.length, 3);
  assert.strictEqual(none.extra, 2 * 40 + 30);
  assert.strictEqual(none.finalBefore, 1275);
  assert.strictEqual(none.finalAfter, 1385);
  assert.strictEqual(none.dueAfter, 1385 - 1115);
  reqBefore = emails('PAYMENT_REQUEST').length;
  ok('admin.weightFix.apply', fix({ [A]: 13, [B]: 11 }, { deadline: dl, hash: p.hash }), admin);
  const o = order('none');
  assert.strictEqual(o.finalAmount, 1385);
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(g.Payments.dueOf(o), 270);
  assert.ok(o.weightsFixUntil > g.Time.now());
  assert.deepStrictEqual(cartons('none').map((c) => [c.finalWeightKg, c.weightSource]), [[13, 'MAX_DEFAULT'], [13, 'MAX_DEFAULT'], [11, 'MAX_DEFAULT']]);
  assert.strictEqual(cartons('part')[0].finalWeightKg, 9.5, 'the customer weight is unchanged');
  assert.strictEqual(emails('PAYMENT_REQUEST').length, reqBefore, 'no separate payment-request mail');
  const m = emails('WEIGHT_FIX').filter((x) => x.to === 'none@example.test');
  assert.strictEqual(m.length, 2);
  assert.ok(/page=pay/.test(m[1].html) && !/nedar\.im/.test(m[1].html) && /270/.test(m[1].html) && /13 ק"ג/.test(m[1].html) && /11 ק"ג/.test(m[1].html), 'pay link, due and new weights');
  const log = rows('AuditLog').filter((a) => a.action === 'WEIGHT_FIX_ORDER' && a.entityId === ord.none.id).pop();
  assert.strictEqual(log.details.finalBefore, 1275);
  assert.strictEqual(log.details.finalAfter, 1385);
  assert.strictEqual(log.details.payLinkInEmail, true);
});

test('until the deadline the customer can enter real weights; amount, payment and credit follow', () => {
  let w = ok('weights.get', { orderId: ord.none.id }, cust.none);
  assert.strictEqual(w.fixOpen, true);
  assert.deepStrictEqual(w.cartons.map((c) => c.fixable), [true, true, true]);
  const c = cartons('none');
  w = ok('weights.save', { cartonId: c[0].id, weightKg: 9 }, cust.none);
  assert.strictEqual(w.order.finalAmount, 1385 - 4 * 40);
  assert.strictEqual(w.order.due, 110);
  assert.ok(w.order.payUrl.indexOf('Amount=110') > 0);
  w = ok('weights.save', { cartonId: c[2].id, weightKg: 8 }, cust.none);
  assert.strictEqual(w.order.due, 20);
  w = ok('weights.save', { cartonId: c[1].id, weightKg: 9 }, cust.none);
  assert.strictEqual(w.order.finalAmount, 18 * 40 + 8 * 30 + 15);
  assert.strictEqual(w.order.paymentStatus, 'CHARGED');
  assert.strictEqual(w.order.creditEarned, 140);
  assert.strictEqual(credit('none'), 140);
  w = ok('weights.save', { cartonId: c[1].id, weightKg: null }, cust.none);      // מחיקה → חזרה למשקל המרבי המתוקן
  assert.strictEqual(cartons('none')[1].finalWeightKg, 13);
  assert.strictEqual(w.order.due, 20);
  assert.strictEqual(credit('none'), 0);
  w = ok('weights.save', { cartonId: c[1].id, weightKg: 9 }, cust.none);
  assert.strictEqual(w.order.creditEarned, 140);
  assert.strictEqual(credit('none'), 140, 'the credit is recorded again after going back and forth');
  assert.strictEqual(cartons('none')[1].weightSource, 'CUSTOMER_FIX');
  assert.strictEqual(emails('PAYMENT_REQUEST').length, reqBefore, 'no mail on every save');
  assert.strictEqual(emails('CREDIT_EARNED').filter((x) => x.to === 'none@example.test').length, 0);
  assert.ok(rows('AuditLog').filter((a) => a.action === 'WEIGHT_FIX_CUSTOMER_ENTER').length >= 5);
  fails('weights.save', { cartonId: cartons('done')[0].id, weightKg: 5 }, cust.done, 'WINDOW_CLOSED');
  fails('weights.save', { cartonId: cartons('part')[0].id, weightKg: 5 }, cust.part, 'WINDOW_CLOSED');
  fails('weights.save', { cartonId: c[0].id, weightKg: 5 }, cust.part, 'NOT_FOUND');
});

test('after the deadline the weights are final again', () => {
  setNow(order('none').weightsFixUntil + 60000);
  const w = ok('weights.get', { orderId: ord.none.id }, cust.none);
  assert.strictEqual(w.fixOpen, false);
  assert.ok(w.cartons.every((c) => !c.fixable));
  fails('weights.save', { cartonId: cartons('none')[0].id, weightKg: 5 }, cust.none, 'WINDOW_CLOSED');
  assert.strictEqual(order('part').finalAmount, 9.5 * 40 + 13 * 40 + 15, 'no weight entered → charged by the corrected max');
});

test('report: who paid the difference after the fix', () => {
  fails('admin.weightFix.report', { saleId }, cust.none);
  let r = ok('admin.weightFix.report', { saleId }, admin);
  assert.strictEqual(r.rows.length, 2, 'only orders the fix touched');
  const none = r.rows.find((x) => x.orderId === ord.none.id), part = r.rows.find((x) => x.orderId === ord.part.id);
  assert.strictEqual(none.state, 'PAID');
  assert.strictEqual(none.extra, 160 + 110, 'the extra of both fixes');
  assert.strictEqual(none.lockedAtFix, true);
  assert.strictEqual(none.customerUpdatedCartons, 3);
  assert.strictEqual(none.paidAfterFix, 0);
  assert.strictEqual(none.creditEarned, 140);
  assert.strictEqual(part.state, 'UNPAID');
  assert.strictEqual(part.due, 100);
  assert.strictEqual(part.customerUpdatedCartons, 0);
  assert.deepStrictEqual([r.totals.orders, r.totals.paid, r.totals.unpaid, r.totals.due], [2, 1, 1, 100]);
  ok('admin.payments.markPaid', { orderId: ord.part.id, amount: 100, reference: '12345' }, admin);
  r = ok('admin.weightFix.report', { saleId }, admin);
  const p2 = r.rows.find((x) => x.orderId === ord.part.id);
  assert.strictEqual(p2.state, 'PAID');
  assert.strictEqual(p2.paidAfterFix, 100);
  assert.strictEqual(p2.due, 0);
  assert.deepStrictEqual(p2.payments.map((p) => [p.amount, p.source, p.reference]), [[100, 'סומן ידנית', '12345']]);
  assert.strictEqual(order('part').paymentStatus, 'CHARGED');
  assert.deepStrictEqual([r.totals.paid, r.totals.unpaid, r.totals.paidAfterFix], [2, 0, 100]);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
