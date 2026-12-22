'use strict';
/**
 * צורות לתחנות ומדבקות לקרטונים: מדבקה לכל קרטון, מיון מוצר ← תחנה ← שם משפחה, סינון הזמנות שלא שולמו.
 *   node tests/labels.js            (Apps Script)
 *   RUNTIME=cf node tests/labels.js (Cloudflare)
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
const sale = () => ok('admin.sales.get', { saleId }, admin).sale;
const items = (pid, qty) => [{ saleProductId: pid, qty }];

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, whole, parts, liver, stA, stB;
const cust = {};
const labels = (p) => ok('admin.labels.list', Object.assign({ saleId }, p || {}), admin);

console.log('Running stickers tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('stations get a unique shape automatically; a taken shape is refused', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  const s1 = ok('admin.catalog.saveStation', { name: 'ביתר – תחנה א׳', address: 'כתובת 1' }, admin);
  const s2 = ok('admin.catalog.saveStation', { name: 'אלעד', address: 'כתובת 2' }, admin);
  assert.strictEqual(s1.shape, 'circle');
  assert.strictEqual(s2.shape, 'square');
  fails('admin.catalog.saveStation', { id: s2.id, name: 'אלעד', shape: 'circle' }, admin, 'VALIDATION');
  assert.strictEqual(ok('admin.catalog.saveStation', { id: s2.id, name: 'אלעד', shape: 'star' }, admin).shape, 'star');
  fails('admin.catalog.saveStation', { name: 'תחנה ג', shape: 'nonsense' }, admin, 'VALIDATION');
  assert.ok(ok('admin.catalog', {}, admin).shapes.length >= 10);
});

test('setup: a sale with two stations, cartons and a unit product', () => {
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40, sortOrder: 1 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT', unitPrice: 12, unitLabel: '250 גרם', sortOrder: 3 }, admin);
  ok('admin.catalog.saveProduct', { name: 'חזה', cartonTypeId: ct, pricePerKg: 50, sortOrder: 2 }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  const P = (n) => v.products.find((p) => p.name === n).id;
  whole = P('עוף שלם'); parts = P('חזה'); liver = P('כבד');
  stA = v.stations.find((s) => s.name === 'ביתר – תחנה א׳'); stB = v.stations.find((s) => s.name === 'אלעד');
  assert.strictEqual(stA.shape, 'circle', 'the sale station inherits the catalog shape');
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const people = [['z', 'שרה', 'לוי', stA], ['a', 'דוד', 'אברהם', stA], ['b', 'משה', 'כהן', stB]];
  people.forEach(([k, first, last, st], i) => {
    cust[k] = ok('auth.register', { firstName: first, lastName: last, city: 'ביתר', street: 'רחוב ' + i, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i, stationId: st.stationId }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 2 }, { saleProductId: liver, qty: 3 }].concat(k === 'b' ? [{ saleProductId: parts, qty: 1 }] : []), stationId: st.id }, cust[k]);
    ok('shop.confirm', { saleId }, cust[k]);
  });
  const o = ok('shop.sale', { saleId }, cust.a).order;
  ok('admin.payments.markPaid', { orderId: o.id, amount: o.due }, admin);   // רק דוד שילם
});

test('station numbers: saved once for all sales, unique, printed instead of the name; the catalog form keeps them', () => {
  const N = (n, t) => call('admin.labels.setNumbers', { saleId, numbers: n }, t || admin);
  assert.ok(labels().labels.every((l) => l.stationNumber === ''));
  assert.strictEqual(N({ [stA.id]: '1001' }, cust.a).error.code, 'FORBIDDEN');
  assert.strictEqual(N({ [stA.id]: '1001', [stB.id]: '1001' }).error.code, 'VALIDATION', 'the same number twice');
  assert.strictEqual(N({ [stA.id]: 'אבג' }).error.code, 'VALIDATION');
  assert.ok(N({ [stA.id]: ' 1001 ', [stB.id]: '1002' }).ok);
  const d = labels(), by = (s) => d.labels.filter((l) => l.stationId === s.id).map((l) => l.stationNumber);
  assert.ok(by(stA).every((x) => x === '1001') && by(stB).every((x) => x === '1002'));
  assert.ok(d.products[0].stations.every((x) => x.stationNumber));
  ok('admin.catalog.saveStation', { id: stB.stationId, name: 'אלעד', shape: 'star' }, admin);
  assert.strictEqual(labels().stations.find((s) => s.id === stB.id).number, '1002');
  assert.ok(N({ [stB.id]: '' }).ok); assert.strictEqual(labels().stations.find((s) => s.id === stA.id).number, '1001', 'others unchanged');
});

test('one label per carton, unit products in one carton per order, sorted product → station → last name', () => {
  const d = labels();
  assert.strictEqual(d.total, 6 + 1 + 3);   // 3×2 עוף שלם, 1 חזה, 3 כבד (קרטון אחד לכל הזמנה)
  const seq = d.labels.map((l) => l.productName + '|' + l.stationName + '|' + l.lastName + '|' + l.n + '/' + l.of);
  assert.deepStrictEqual(seq, [
    'עוף שלם|אלעד|כהן|1/2', 'עוף שלם|אלעד|כהן|2/2',
    'עוף שלם|ביתר – תחנה א׳|אברהם|1/2', 'עוף שלם|ביתר – תחנה א׳|אברהם|2/2', 'עוף שלם|ביתר – תחנה א׳|לוי|1/2', 'עוף שלם|ביתר – תחנה א׳|לוי|2/2',
    'חזה|אלעד|כהן|1/1',
    'כבד|אלעד|כהן|1/1', 'כבד|ביתר – תחנה א׳|אברהם|1/1', 'כבד|ביתר – תחנה א׳|לוי|1/1'
  ]);
  const l = d.labels[2];
  assert.strictEqual(l.firstName, 'דוד');
  assert.strictEqual(l.phone, '0500000001');
  assert.strictEqual(l.shape, 'circle');
  assert.ok(/^[A-Z0-9]{8}$/.test(l.orderRef));
  assert.strictEqual(l.qtyText, '', 'no weight or carton type on a carton label');
  assert.strictEqual(d.labels[8].qtyText, '3 × 250 גרם');
  const cover = d.products.find((p) => p.productName === 'עוף שלם');
  assert.strictEqual(cover.total, 6);
  assert.deepStrictEqual(d.products.map((p) => p.productName + ':' + p.unit), ['עוף שלם:false', 'חזה:false', 'כבד:true'], 'unit products are printed in a separate file');
  assert.deepStrictEqual(cover.stations.map((x) => x.stationName + ':' + x.count), ['אלעד:2', 'ביתר – תחנה א׳:4']);
  assert.strictEqual(d.unpaidIncluded, 7);
});

test('only paid orders, when asked', () => {
  const d = labels({ onlyPaid: true });
  assert.strictEqual(d.total, 3);
  assert.strictEqual(d.skippedUnpaid, 2);
});

test('sale stations: a taken shape is refused; a station without a shape is reported; prints are logged', () => {
  fails('admin.sales.saveStation', { saleId, id: stB.id, name: 'אלעד', shape: 'circle' }, admin, 'VALIDATION');
  g.Db.update('SaleStations', stB.id, { shape: '' }); g.Db.update('Stations', stB.stationId, { shape: '' }); g.Db.reset();
  assert.deepStrictEqual(labels().missingShape, ['אלעד']);
  ok('admin.labels.logPrint', { saleId, count: 6, product: 'עוף שלם' }, admin);
  ok('admin.labels.logPrint', { saleId, count: 1, reprint: true, key: 'k1', product: 'עוף שלם' }, admin);
  const acts = rows('AuditLog').map((r) => r.action);
  assert.ok(acts.indexOf('LABELS_PRINTED') >= 0 && acts.indexOf('LABEL_REPRINTED') >= 0);
  fails('admin.labels.list', { saleId }, cust.a, 'FORBIDDEN');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
