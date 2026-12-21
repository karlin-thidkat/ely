'use strict';
/**
 * מוצר ביחידות במחיר קבוע (למשל כבד): ללא קרטון וללא שקילה; הסכום ידוע מראש ונכלל במסגרת ובחיוב הסופי.
 *   node tests/units.js            (Apps Script)
 *   RUNTIME=cf node tests/units.js (Cloudflare)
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
const g = load({ props: { ENV: 'dev', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec' } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));
const lpFrom = (url) => /lp=([^&]+)/.exec(url)[1];

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, saleId, chicken, liver, stationId, o1;

console.log('Running unit-product tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('catalog: a product can be sold by unit at a fixed price, without a carton type', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-1234567' }).token;
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  fails('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT' }, admin, 'VALIDATION');           // price required
  const lv = ok('admin.catalog.saveProduct', { name: 'כבד עוף', soldBy: 'UNIT', unitPrice: 12.5, unitLabel: '250 גרם' }, admin);
  assert.strictEqual(lv.soldBy, 'UNIT');
  assert.ok(!lv.cartonTypeId, 'no carton type');
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
});

test('new sale copies the unit product; customer sees price per unit', () => {
  saleId = ok('admin.sales.create', { name: 'מכירת בדיקה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', distributionAt: '2026-12-11T10:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  chicken = v.products.find((p) => p.name === 'עוף שלם').id;
  liver = v.products.find((p) => p.name === 'כבד עוף');
  assert.ok(liver, 'unit product copied into the sale');
  assert.strictEqual(liver.soldBy, 'UNIT');
  assert.strictEqual(liver.unitPrice, 12.5);
  liver = liver.id;
  stationId = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const d = ok('shop.sale', { saleId }, c1);
  const p = d.products.find((x) => x.id === liver);
  assert.strictEqual(p.soldBy, 'UNIT');
  assert.strictEqual(p.unitLabel, '250 גרם');
});

test('order total: units at fixed price are included in the estimate and the hold (no weight)', () => {
  const v = ok('shop.saveDraft', { saleId, items: [{ saleProductId: chicken, qty: 1 }, { saleProductId: liver, qty: 4 }], stationId }, c1);
  o1 = v.id;
  // chicken: est 9×40=360, max 10×40=400 ; liver 4×12.5=50 ; fee 15
  assert.strictEqual(v.working.estTotal, 360 + 50 + 15);
  assert.strictEqual(v.working.maxTotal, 400 + 50 + 15);
  assert.strictEqual(v.working.cartons, 1);
  assert.strictEqual(v.working.units, 4);
  const line = v.working.lines.find((l) => l.saleProductId === liver);
  assert.strictEqual(line.unit, true);
  assert.strictEqual(line.estAmount, 50);
  const r = ok('shop.confirm', { saleId }, c1);
  assert.strictEqual(r.status, 'REDIRECT');
  assert.strictEqual(r.maxTotal, 465);
  ok('mock.complete', { lp: lpFrom(r.redirectUrl), card: '4580000000000000' });
  const o = J(g.Db.get('Orders', o1));
  assert.strictEqual(o.status, 'CONFIRMED');
  const rowsU = rows('OrderCartons').filter((c) => c.orderId === o1 && c.unit);
  assert.strictEqual(rowsU.length, 4);
  assert.ok(rowsU.every((c) => c.maxWeightKg == null && c.cartonTypeName === '250 גרם'));
  assert.ok(queued('ORDER_CONFIRMED', 'c1@example.test')[0].html.indexOf('ליחידה') >= 0);
});

test('admin orders list: units (liver) are counted apart from cartons', () => {
  const o = ok('admin.orders.list', { saleId }, admin).find((x) => x.status === 'CONFIRMED');
  assert.strictEqual(o.cartons, 1, 'only the chicken carton');
  assert.strictEqual(o.units, 4, 'liver units apart');
});

test('weights: only the cartons need a weight; units are fixed and cannot be weighed', () => {
  setNow(at(2026, 12, 9, 20, 1)); tick();
  setNow(at(2026, 12, 10, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o1 }, c1);
  assert.strictEqual(w.total, 1, 'only one carton to weigh');
  const u = w.cartons.filter((c) => c.unit);
  assert.strictEqual(u.length, 4);
  assert.ok(u.every((c) => c.amount === 12.5));
  fails('weights.save', { cartonId: u[0].id, weightKg: 0.3 }, c1, 'VALIDATION');
  const carton = w.cartons.find((c) => !c.unit);
  ok('weights.save', { cartonId: carton.id, weightKg: 9.5 }, c1);
  const done = ok('weights.finish', { orderId: o1 }, c1);
  assert.strictEqual(done.order.finalAmount, 9.5 * 40 + 50 + 15);   // 445
  assert.strictEqual(done.order.paymentStatus, 'CHARGED');
  const locked = rows('OrderCartons').filter((c) => c.orderId === o1 && c.unit);
  assert.ok(locked.every((c) => c.status === 'LOCKED' && c.finalAmount === 12.5 && c.weightSource === 'FIXED'));
  const rc = queued('CHARGE_RECEIPT', 'c1@example.test');
  assert.strictEqual(rc.length, 1);
  assert.ok(rc[0].html.indexOf('× 4') >= 0, 'units grouped into one line in the receipt');
});

test('finance summary: kg and units sold, profit by the rule (₪1/kg, ₪3/unit), supplier file compared; read-only', () => {
  fails('admin.finance.summary', { saleId }, c1, 'FORBIDDEN');
  let f = ok('admin.finance.summary', { saleId }, admin);
  const ch = f.products.find((p) => p.id === chicken), lv = f.products.find((p) => p.id === liver);
  assert.strictEqual(ch.kgSold, 9.5);
  assert.strictEqual(lv.unitsSold, 4);
  assert.strictEqual(f.totals.profit, 9.5 * 1 + 4 * 3);
  assert.strictEqual(ch.revenue, 380);
  assert.strictEqual(lv.revenue, 50);
  assert.strictEqual(f.supplier, null);
  const sug = ok('admin.finance.suggestMap', { saleId, names: ['עוף שלם', 'כבד טרי', 'פרגיות'] }, admin);
  assert.strictEqual(sug.map['עוף שלם'], chicken, 'same name matched');
  assert.strictEqual(sug.map['פרגיות'], '', 'no product – not matched');
  const before = J(g.Db.all('Orders'));
  f = ok('admin.finance.saveSupplier', { saleId, fileName: 'supplier.xlsx', map: { 'עוף שלם': chicken, 'כבד טרי': liver, 'פרגיות': '' }, lines: [
    { station: '6104', product: 'עוף שלם', cartons: 1, kg: 10.2, price: 26, amount: 265.2 },
    { station: '6104', product: 'כבד טרי', cartons: 1, kg: 1, price: 57, amount: 57 },
    { station: '6000', product: 'פרגיות', cartons: '', kg: 2, price: 81, amount: 162 }] }, admin);
  assert.strictEqual(f.supplier.kg, 13.2);
  assert.strictEqual(f.supplier.amount, 484.2);
  assert.strictEqual(f.supplier.cartonsMissing, 1);
  assert.strictEqual(f.products.find((p) => p.id === chicken).diffKg, 0.7, 'received 10.2, sold 9.5');
  assert.strictEqual(f.products.find((p) => p.id === liver).supplier.amount, 57);
  assert.deepStrictEqual(f.supplier.unmatched.map((x) => x.name), ['פרגיות']);
  assert.deepStrictEqual(J(g.Db.all('Orders')), before, 'orders untouched');
  ok('admin.settings.save', { settings: { profitPerKg: 1.5, profitPerUnit: 2 } }, admin);
  assert.strictEqual(ok('admin.finance.summary', { saleId }, admin).totals.profit, 9.5 * 1.5 + 4 * 2);
  assert.strictEqual(ok('admin.finance.clearSupplier', { saleId }, admin).supplier, null);
});

test('changing the unit price bumps the price version; switching kg↔unit after opening is blocked', () => {
  const s2 = ok('admin.sales.create', { name: 'מכירה שנייה', openAt: '2026-12-20T08:00', closeAt: '2026-12-23T20:00', distributionAt: '2026-12-25T10:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId: s2 }, admin);
  const lv = v.products.find((p) => p.name === 'כבד עוף');
  assert.strictEqual(lv.soldBy, 'UNIT', 'copied from the previous sale');
  const before = v.sale.priceVersion || 1;
  ok('admin.sales.saveProduct', { saleId: s2, id: lv.id, name: lv.name, soldBy: 'UNIT', unitPrice: 14, unitLabel: '250 גרם' }, admin);
  assert.strictEqual(ok('admin.sales.get', { saleId: s2 }, admin).sale.priceVersion, before + 1);
  ok('admin.sales.publish', { saleId: s2 }, admin);
  setNow(at(2026, 12, 20, 8, 1)); tick();
  const ct = ok('admin.sales.get', { saleId: s2 }, admin).cartonTypes[0].id;
  fails('admin.sales.saveProduct', { saleId: s2, id: lv.id, name: lv.name, soldBy: 'KG', saleCartonTypeId: ct, pricePerKg: 50 }, admin, 'LOCKED');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
