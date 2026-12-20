'use strict';
/**
 * מועד חלוקה לפי תחנה: תחנה יכולה לחלק כמה ימים אחרי המועד הכללי ובשעה משלה (למשל טבריה – יומיים אחרי, 19:00).
 * ההגדרה בקטלוג עוברת למכירה; הלקוח רואה במסך ובמיילים את המועד של התחנה שלו.
 *   node tests/stationdist.js            (Apps Script)
 *   RUNTIME=cf node tests/stationdist.js (Cloudflare)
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
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) { const r = call(a, p, t); assert.ok(!r.ok, a + ' should fail'); if (code) assert.strictEqual(r.error.code, code); }
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };

g.Time.setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, prodId, stMain, stTib, ssTib, ssMain;
const cust = {};

console.log('Running station distribution tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('catalog: a station can distribute days later at its own time; bad values are refused', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  stMain = ok('admin.catalog.saveStation', { name: 'ירושלים', address: 'רחוב 1' }, admin).id;
  stTib = ok('admin.catalog.saveStation', { name: 'טבריה', address: 'רחוב 2', distDelayDays: '2', distTime: '19:00' }, admin).id;
  const t = J(g.Db.get('Stations', stTib));
  assert.strictEqual(t.distDelayDays, 2);
  assert.strictEqual(t.distTime, '19:00');
  fails('admin.catalog.saveStation', { id: stTib, name: 'טבריה', distDelayDays: '30' }, admin, 'VALIDATION');
  fails('admin.catalog.saveStation', { id: stTib, name: 'טבריה', distTime: '25:00' }, admin, 'VALIDATION');
});

test('sale: the rule is copied from the catalog; each station gets its own distribution time', () => {
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-08T20:00', distributionAt: '2026-12-09T18:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  prodId = v.products[0].id;
  ssTib = v.stations.find((s) => s.name === 'טבריה');
  ssMain = v.stations.find((s) => s.name === 'ירושלים');
  assert.strictEqual(ssTib.distDelayDays, 2);
  const sale = J(g.Db.get('Sales', saleId));
  assert.strictEqual(g.Sales.stationDistributionAt(sale, J(g.Db.get('SaleStations', ssMain.id))), at(2026, 12, 9, 18, 0));
  assert.strictEqual(g.Sales.stationDistributionAt(sale, J(g.Db.get('SaleStations', ssTib.id))), at(2026, 12, 11, 19, 0));
  // רק יום, בלי שעה – אותה שעה כמו במכירה
  assert.strictEqual(g.Sales.stationDistributionAt(sale, { distDelayDays: 1, distTime: '' }), at(2026, 12, 10, 18, 0));
});

test('customers see the date of their own station – on the sale page, at home, in the sale-opened and order emails', () => {
  ok('admin.sales.publish', { saleId }, admin);
  cust.j = ok('auth.register', { firstName: 'יוסף', lastName: 'לוי', city: 'ירושלים', street: 'א 1', stationId: stMain, email: 'j@example.test', password: 'Passw0rd1', phone: '050-0000001' }).token;
  cust.t = ok('auth.register', { firstName: 'משה', lastName: 'כהן', city: 'טבריה', street: 'ב 2', stationId: stTib, email: 't@example.test', password: 'Passw0rd2', phone: '050-0000002' }).token;
  g.Time.setNow(at(2026, 12, 6, 8, 1)); tick();
  const tib = g.Time.fmtLong(at(2026, 12, 11, 19, 0)), main = g.Time.fmtLong(at(2026, 12, 9, 18, 0));
  assert.strictEqual(ok('shop.sale', { saleId }, cust.t).sale.distributionAtText, tib);
  assert.strictEqual(ok('shop.sale', { saleId }, cust.j).sale.distributionAtText, main);
  assert.strictEqual(ok('shop.home', {}, cust.t).sales[0].distributionAtText, tib);
  const open = rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED');
  const mt = open.find((r) => r.to === 't@example.test'), mj = open.find((r) => r.to === 'j@example.test');
  assert.ok(mt.html.indexOf(tib) >= 0 && /בתחנה טבריה/.test(mt.html), 'Tiberias email has its own date');
  assert.ok(mj.html.indexOf(main) >= 0 && mj.html.indexOf(tib) < 0, 'Jerusalem email has the general date');
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodId, qty: 1 }] }, cust.t);
  ok('shop.confirm', { saleId }, cust.t);
  const conf = rows('EmailQueue').filter((r) => r.type === 'ORDER_CONFIRMED' && r.to === 't@example.test').pop();
  assert.ok(conf.html.indexOf(tib) >= 0, 'order confirmation shows the station date');
});

test('the rule can be changed for one sale only', () => {
  ok('admin.sales.saveStation', { saleId, id: ssTib.id, name: 'טבריה', address: 'רחוב 2', distDelayDays: '1', distTime: '' }, admin);
  assert.strictEqual(ok('shop.sale', { saleId }, cust.t).sale.distributionAtText, g.Time.fmtLong(at(2026, 12, 10, 18, 0)));
  assert.strictEqual(J(g.Db.get('Stations', stTib)).distDelayDays, 2, 'catalog unchanged');
});

test('weights report: who entered weights and who did not', () => {
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodId, qty: 2 }] }, cust.j);
  ok('shop.confirm', { saleId }, cust.j);
  g.Time.setNow(at(2026, 12, 8, 20, 5)); tick(); g.Time.setNow(at(2026, 12, 9, 9, 0)); tick();
  const o = ok('shop.sale', { saleId }, cust.j).order;
  const w = ok('weights.get', { orderId: o.id }, cust.j);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 9.5 }, cust.j);
  const r = ok('admin.weights.report', { saleId }, admin);
  assert.strictEqual(r.totals.orders, 2);
  const j = r.rows.find((x) => x.customerName.indexOf('לוי') >= 0), t = r.rows.find((x) => x.customerName.indexOf('כהן') >= 0);
  assert.deepStrictEqual([j.state, j.cartons, j.byCustomer, j.missing], ['PARTIAL', 2, 1, 1]);
  assert.deepStrictEqual([t.state, t.cartons, t.missing], ['NONE', 1, 1]);
  assert.deepStrictEqual([r.totals.all, r.totals.partial, r.totals.none, r.totals.missingCartons], [0, 1, 1, 2]);
  assert.strictEqual(call('admin.weights.report', { saleId }, cust.j).ok, false, 'customers cannot read it');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
