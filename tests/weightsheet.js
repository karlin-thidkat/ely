'use strict';
/**
 * «משקלים מהדף»: הזנה מרוכזת, התאמת רשימה מודבקת, תצוגה מקדימה ושמירה.
 *   node tests/weightsheet.js            (Apps Script)
 *   RUNTIME=cf node tests/weightsheet.js (Cloudflare)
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
let admin, saleId, whole, cut, liver, station;
const cust = {}, ord = {};
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const cartons = (k) => J(g.Weights.cartons(ord[k].id)).filter((c) => !c.unit);
const ref = (k) => g.Payments.orderRef(order(k));
const credit = (k) => rows('Credits').filter((c) => c.orderId === ord[k].id).reduce((t, c) => t + c.amount, 0);
const match = (rs) => ok('admin.weightSheet.match', { saleId, rows: rs }, admin);
const preview = (rs, finish = true) => ok('admin.weightSheet.preview', { saleId, rows: rs, finish }, admin);
const apply = (pv, finish = true, checked) => ok('admin.weightSheet.apply', { saleId, finish, orders: pv.orders.filter((o) => o.save).map((o) => ({ hash: o.hash, rows: o.rows.map((r) => ({ cartonId: r.cartonId, weightKg: r.weightKg, checked: !!checked })) })) }, admin);
const row = (k, i, w, x) => Object.assign({ cartonId: cartons(k)[i].id, weightKg: w }, x || {});

console.log('Running weight-sheet tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: orders, weights open', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'שלם', cartonTypeId: ct, pricePerKg: 40, sortOrder: 1 }, admin);
  ok('admin.catalog.saveProduct', { name: 'מחולק', cartonTypeId: ct, pricePerKg: 40, sortOrder: 2 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT', unitPrice: 20, unitLabel: 'חבילה', sortOrder: 3 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); station = v.stations[0].id;
  const pid = (n) => v.products.find((p) => p.name === n).id; whole = pid('שלם'); cut = pid('מחולק'); liver = pid('כבד');
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const plan = { low: [[whole, 2]], over: [[whole, 2]], unpaid: [[whole, 2]], mix: [[whole, 1], [cut, 1], [liver, 2]], self: [[whole, 2]], late: [[whole, 2]] };
  Object.keys(plan).forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: plan[k].map((x) => ({ saleProductId: x[0], qty: x[1] })), stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    if (k !== 'unpaid') ok('admin.payments.markPaid', { orderId: ord[k].id, amount: order(k).maxTotal }, admin);
  });
  const p = preview([row('low', 0, 9)]);
  assert.strictEqual(p.totals.save, 0); assert.strictEqual(p.totals.blocked, 1, 'before the weights open nothing can be saved');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  ok('weights.save', { cartonId: cartons('self')[0].id, weightKg: 9 }, cust.self);
});

test('the list follows the label order and has no unit products', () => {
  const d = ok('admin.weightSheet.list', { saleId }, admin);
  assert.deepStrictEqual(d.rows.map((r) => r.cartonId), J(g.Labels.list(saleId)).labels.filter((l) => !l.unit).map((l) => l.key));
  assert.strictEqual(d.rows.length, 12);
  assert.ok(d.open && d.rows.every((r) => r.productName !== 'כבד'));
  fails('admin.weightSheet.list', { saleId }, cust.low, 'FORBIDDEN');
});

test('matching: by phone, order number or name; every doubt is returned with a reason', () => {
  const p = (i) => '050-000000' + i;
  const m = match([
    { phone: p(0), name: 'לקוח low', product: 'שלם', carton: 'קרטון 1 מתוך 2', weight: '8,5' },
    { phone: '500000000', carton: '2/2', weight: '9 ק"ג' },
    { ref: ref('mix'), product: 'מחולק', weight: '7.25' },
    { name: 'mix לקוח', product: 'שלם', weight: '9' },
    { phone: p(1), weight: '9' },
    { phone: p(1), name: 'מישהו אחר', carton: '1', weight: '9' },
    { phone: '050-9999999', carton: '1', weight: '9' },
    { phone: p(1), carton: '1/3', weight: '9' },
    { phone: p(1), carton: '2', weight: '9?' },
    { ref: ref('mix'), weight: '9' },
    { name: 'לקוח', carton: '1', weight: '9' },
    { phone: p(2), carton: '1', weight: '9' }, { phone: p(2), carton: '1', weight: '8' },
    { phone: p(4), carton: '1', weight: '9' }, { phone: p(4), carton: '1/2', weight: '8' },
    { weight: '9' }, { phone: p(4), carton: '7', weight: '8' }
  ]).rows;
  assert.deepStrictEqual(m.slice(0, 4).map((r) => [r.cartonId, r.weightKg, r.problem]), [[cartons('low')[0].id, 8.5, undefined], [cartons('low')[1].id, 9, undefined],
    [cartons('mix').find((c) => c.productName === 'מחולק').id, 7.25, undefined], [cartons('mix').find((c) => c.productName === 'שלם').id, 9, undefined]]);
  [/חסר מספר הקרטון/, /השם לא מתאים/, /הטלפון לא נמצא/, /ברשימה 3/, /לא ברור/, /חסר שם המוצר/, /יותר מהזמנה אחת/, /2 פעמים/, /2 פעמים/, /2 פעמים/, /2 פעמים/, /אין מספר הזמנה/, /אין קרטון מספר 7/]
    .forEach((re, i) => assert.ok(re.test(m[4 + i].problem) && !m[4 + i].cartonId, i + ': ' + JSON.stringify(m[4 + i])));
  const s = match([{ phone: p(4), carton: '1', weight: '8' }]).rows[0];
  assert.ok(/משקל אחר: 9/.test(s.problem));
  assert.strictEqual(match([{ phone: p(4), carton: '1', weight: '9' }]).rows[0].saved, 9);
});

test('preview changes nothing; unusual weights wait for an explicit check', () => {
  const before = JSON.stringify([rows('Orders'), rows('OrderCartons'), rows('Credits'), rows('EmailQueue').length]);
  const d = preview([row('low', 0, 4), row('low', 1, 12), row('over', 0, 1035), row('over', 1, ''), row('self', 0, 8)]);
  assert.deepStrictEqual(d.orders.map((o) => o.rows.map((r) => r.state)), [['CHECK', 'CHECK'], ['BLOCKED', 'BLOCKED'], ['DIFF']]);
  assert.strictEqual(d.totals.save, 0);
  assert.strictEqual(preview([row('low', 0, 4, { checked: true })]).orders[0].rows[0].state, 'OK');
  assert.strictEqual(JSON.stringify([rows('Orders'), rows('OrderCartons'), rows('Credits'), rows('EmailQueue').length]), before);
  fails('admin.weightSheet.preview', { saleId, rows: [row('low', 0, 9), row('low', 0, 9)] }, admin, 'VALIDATION');
});

test('saving: the result is exactly what the preview promised (credit, payment, payment check, partial)', () => {
  const rs = [row('low', 0, 8, { checked: true }), row('low', 1, 9, { checked: true }), row('over', 0, 10, { checked: true }), row('over', 1, 11, { checked: true }),
    row('unpaid', 0, 9, { checked: true }), row('unpaid', 1, 9, { checked: true }), row('mix', 0, 9, { checked: true }), row('mix', 1, 8, { checked: true }), row('late', 0, 7, { checked: true })];
  const d = preview(rs), by = {}; d.orders.forEach((o) => { by[o.orderId] = o; });
  assert.deepStrictEqual(['low', 'over', 'unpaid', 'mix', 'late'].map((k) => by[ord[k].id].action), ['CREDIT', 'PAY', 'PAY_CHECK', 'CREDIT', 'SAVE']);
  assert.strictEqual(by[ord.low.id].credit, 120); assert.strictEqual(by[ord.over.id].due, 40);
  assert.strictEqual(by[ord.mix.id].finalAmount, 17 * 40 + 40 + 15);
  const r = apply(d, true, true);
  assert.deepStrictEqual([r.orders, r.cartons, r.stale.length], [5, 9, 0]);
  ['low', 'over', 'unpaid', 'mix'].forEach((k) => {
    const o = order(k), p = by[o.id];
    assert.strictEqual(o.weightsStatus, 'FINISHED', k); assert.strictEqual(o.finalAmount, p.finalAmount, k);
    assert.strictEqual(credit(k), p.action === 'CREDIT' ? p.credit : 0, k);
    assert.strictEqual(J(g.Payments.dueOf(o)), p.due, k);
    assert.strictEqual(o.paymentStatus, { CREDIT: 'CHARGED', PAY: 'AWAITING_PAYMENT', PAY_CHECK: 'PAYMENT_CHECK' }[p.action], k);
  });
  assert.strictEqual(order('late').weightsStatus, 'OPEN', 'one carton is still missing');
  assert.ok(rows('AuditLog').some((a) => a.action === 'WEIGHT_SHEET_SAVED'));
});

test('sending the same request again saves nothing and credits nothing', () => {
  const d = preview([row('low', 0, 8), row('low', 1, 9)]);
  assert.deepStrictEqual([d.totals.save, d.totals.same], [0, 2]);
  const r = ok('admin.weightSheet.apply', { saleId, finish: true, orders: [{ hash: d.orders[0].hash, rows: d.orders[0].rows }] }, admin);
  assert.deepStrictEqual([r.orders, r.stale.length], [0, 1]);
  assert.strictEqual(credit('low'), 120);
});

test('an order that changed after the preview is skipped; a difference stops the confirmation', () => {
  const d = preview([row('self', 1, 9)]);
  assert.strictEqual(d.orders[0].finish, true);
  ok('weights.save', { cartonId: cartons('self')[1].id, weightKg: 8 }, cust.self);
  const r = apply(d);
  assert.deepStrictEqual([r.orders, r.stale.length], [0, 1]);
  assert.strictEqual(cartons('self')[1].weightKg, 8);
  ok('weights.save', { cartonId: cartons('self')[1].id, weightKg: '' }, cust.self);
  const e = preview([row('self', 0, 7), row('self', 1, 9)]).orders[0];
  assert.deepStrictEqual([e.save, e.finish, e.action, e.missing], [1, false, 'SAVE', 0]);
});

test('after the automatic lock: only the missing carton, and the credit matches the preview', () => {
  setNow(at(2026, 12, 13, 12, 0)); tick();
  assert.strictEqual(order('late').weightsStatus, 'DEFAULTED');
  assert.strictEqual(credit('late'), 120);
  const d = preview([row('late', 1, 8)]), p = d.orders[0];
  assert.deepStrictEqual([p.action, p.credit, p.finalAmount], ['CREDIT', 80, 15 * 40 + 15]);
  assert.strictEqual(apply(d).orders, 1);
  assert.strictEqual(credit('late'), 200); assert.strictEqual(order('late').finalAmount, 615);
  const h = preview([row('self', 1, 12, { checked: true })]).orders[0];
  assert.deepStrictEqual([h.action, h.due], ['PAY', 40]);
  const before = credit('self');
  assert.strictEqual(before, 40);
  assert.strictEqual(apply({ orders: [h] }, true, true).orders, 1);
  assert.strictEqual(credit('self'), 0); assert.strictEqual(J(g.Payments.dueOf(order('self'))), 40);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
