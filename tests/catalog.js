'use strict';
/**
 * קטלוג ומחיקות: מכירה חדשה נבנית מהקטלוג, מחיקת מוצר (קטלוג/מכירה), טעינה מחדש מהקטלוג, מחיקת הזמנה.
 *   node tests/catalog.js            (Apps Script)
 *   RUNTIME=cf node tests/catalog.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test, שמות כלליים).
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
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec' } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const names = (v) => v.products.map((p) => p.name).sort();

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c2, ct, chicken, wings, oldProd, sale1, sale2;

console.log('Running catalog & delete tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: catalog, first sale', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-1234567' }).token;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1', defaultOrderFee: 10 } }, admin);
  ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  chicken = ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin).id;
  wings = ok('admin.catalog.saveProduct', { name: 'כנפיים', cartonTypeId: ct, pricePerKg: 20 }, admin).id;
  oldProd = ok('admin.catalog.saveProduct', { name: 'מוצר ישן', cartonTypeId: ct, pricePerKg: 30 }, admin).id;
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  sale1 = ok('admin.sales.create', { name: 'מכירה 1', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  assert.deepStrictEqual(names(ok('admin.sales.get', { saleId: sale1 }, admin)), ['כנפיים', 'מוצר ישן', 'עוף שלם']);
});

test('catalog: a product can be deleted; existing sales keep their copy', () => {
  ok('admin.catalog.deleteProduct', { id: oldProd }, admin);
  assert.ok(!ok('admin.catalog', {}, admin).products.some((p) => p.id === oldProd));
  assert.ok(names(ok('admin.sales.get', { saleId: sale1 }, admin)).includes('מוצר ישן'), 'sale 1 untouched');
  fails('admin.catalog.deleteProduct', { id: oldProd }, admin, 'NOT_FOUND');
  fails('admin.catalog.deleteProduct', { id: chicken }, c1, 'FORBIDDEN');
});

test('new sale is built from the catalog (not from the last sale): current prices, no deleted/inactive products, default fee', () => {
  ok('admin.catalog.saveProduct', { id: chicken, name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 42 }, admin);
  ok('admin.catalog.saveProduct', { id: wings, name: 'כנפיים', cartonTypeId: ct, pricePerKg: 20, active: false }, admin);
  // a change made only in sale 1 must not leak into the new sale
  const p1 = ok('admin.sales.get', { saleId: sale1 }, admin).products.find((p) => p.name === 'עוף שלם');
  ok('admin.sales.saveProduct', Object.assign({}, p1, { saleId: sale1, pricePerKg: 99 }), admin);
  sale2 = ok('admin.sales.create', { name: 'מכירה 2', openAt: '2026-12-13T08:00', closeAt: '2026-12-16T20:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId: sale2 }, admin);
  assert.deepStrictEqual(names(v), ['עוף שלם']);
  assert.strictEqual(v.products[0].pricePerKg, 42);
  assert.strictEqual(v.sale.orderFee, 10, 'fee from settings, not from the last sale (15)');
  assert.strictEqual(v.stations.length, 1);
  // copying from a chosen sale is still possible
  const s3 = ok('admin.sales.create', { name: 'מכירה 3', openAt: '2026-12-20T08:00', closeAt: '2026-12-23T20:00', copyFromSaleId: sale1 }, admin).id;
  const v3 = ok('admin.sales.get', { saleId: s3 }, admin);
  assert.strictEqual(v3.products.find((p) => p.name === 'עוף שלם').pricePerKg, 99);
  assert.strictEqual(v3.sale.orderFee, 15);
});

test('reload from catalog: replaces a not-yet-open sale\'s products; blocked once there are orders', () => {
  ok('admin.catalog.saveProduct', { id: wings, name: 'כנפיים', cartonTypeId: ct, pricePerKg: 21, active: true }, admin);
  let v = ok('admin.sales.reloadFromCatalog', { saleId: sale1 }, admin);
  assert.deepStrictEqual(names(v), ['כנפיים', 'עוף שלם']);
  assert.strictEqual(v.products.find((p) => p.name === 'עוף שלם').pricePerKg, 42);
  ok('admin.sales.publish', { saleId: sale1 }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const stationId = v.stations[0].id;
  ok('shop.saveDraft', { saleId: sale1, items: [{ saleProductId: v.products.find((p) => p.name === 'עוף שלם').id, qty: 1 }], stationId }, c1);
  fails('admin.sales.reloadFromCatalog', { saleId: sale1 }, admin, 'LOCKED');
});

test('sale product: deletable while nobody has it in a cart; otherwise blocked with a hint', () => {
  const v = ok('admin.sales.get', { saleId: sale1 }, admin);
  const ch = v.products.find((p) => p.name === 'עוף שלם'), wi = v.products.find((p) => p.name === 'כנפיים');
  const e = fails('admin.sales.deleteProduct', { saleId: sale1, id: ch.id }, admin, 'LOCKED');
  assert.ok(/זמין להזמנה/.test(e.message));
  const after = ok('admin.sales.deleteProduct', { saleId: sale1, id: wi.id }, admin);
  assert.deepStrictEqual(names(after), ['עוף שלם']);
  fails('admin.sales.deleteProduct', { saleId: sale2, id: ch.id }, admin, 'FORBIDDEN');
});

test('order delete: a draft and an unpaid confirmed order are removed with their cartons', () => {
  const v = ok('admin.sales.get', { saleId: sale1 }, admin);
  const stationId = v.stations[0].id, ch = v.products[0].id;
  const draftId = rows('Orders').find((o) => o.saleId === sale1 && o.customerId).id;
  ok('admin.orders.delete', { orderId: draftId }, admin);
  assert.ok(!rows('Orders').some((o) => o.id === draftId));
  ok('shop.saveDraft', { saleId: sale1, items: [{ saleProductId: ch, qty: 2 }], stationId }, c2);
  const o2 = ok('shop.confirm', { saleId: sale1 }, c2).order;
  assert.strictEqual(o2.status, 'CONFIRMED');
  setNow(at(2026, 12, 10, 8, 3)); tick();   // weights open: cartons exist
  assert.ok(rows('OrderCartons').some((c) => c.orderId === o2.id));
  fails('admin.orders.delete', { orderId: o2.id }, c2, 'FORBIDDEN');
  const r = ok('admin.orders.delete', { orderId: o2.id }, admin);
  assert.strictEqual(r.saleId, sale1);
  assert.ok(!rows('Orders').some((o) => o.id === o2.id));
  assert.ok(!rows('OrderCartons').some((c) => c.orderId === o2.id), 'cartons removed');
  assert.ok(rows('AuditLog').some((a) => a.action === 'ORDER_DELETED' && a.entityId === o2.id), 'deletion is logged');
  assert.strictEqual(ok('admin.orders.list', { saleId: sale1 }, admin).length, 0);
});

test('order delete: blocked when a payment is recorded', () => {
  setNow(at(2026, 12, 13, 8, 1));
  ok('admin.sales.publish', { saleId: sale2 }, admin); tick();
  const v = ok('admin.sales.get', { saleId: sale2 }, admin);
  ok('shop.saveDraft', { saleId: sale2, items: [{ saleProductId: v.products[0].id, qty: 1 }], stationId: v.stations[0].id }, c1);
  const o = ok('shop.confirm', { saleId: sale2 }, c1).order;
  setNow(at(2026, 12, 17, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o.id }, c1);
  w.cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: 9 }, c1));
  const fin = ok('weights.finish', { orderId: o.id }, c1).order;
  ok('admin.payments.markPaid', { orderId: o.id, amount: fin.finalAmount }, admin);
  const e = fails('admin.orders.delete', { orderId: o.id }, admin, 'LOCKED');
  assert.ok(/תשלום/.test(e.message));
  assert.ok(rows('Orders').some((x) => x.id === o.id));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
