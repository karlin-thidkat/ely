'use strict';
/**
 * «מה נשאר לעשות» למנהל, ו«כמו בפעם הקודמת» ללקוח.
 *   node tests/todo.js            (Apps Script)
 *   RUNTIME=cf node tests/todo.js (Cloudflare)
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
let admin, c1, c2, s1, s2, chicken, wings, liver, stA, stB;
const todo = (id) => { const o = {}; ok('admin.sales.get', { saleId: id || s1 }, admin).todo.forEach((t) => { o[t.key] = t; }); return o; };
const states = () => { const t = todo(), o = {}; Object.keys(t).forEach((k) => { o[k] = t[k].state; }); return o; };
let clock = 0;
const later = (min) => { clock += min; setNow(at(2026, 12, 10, 1, 0) + clock * 60000); };
const newSale = (name, d) => ok('admin.sales.create', { name, openAt: '2026-12-' + d[0] + 'T08:00', closeAt: '2026-12-' + d[1] + 'T20:00', distributionAt: '2026-12-' + d[2] + 'T10:00', orderFee: 0 }, admin).id;
const P = (id, n) => ok('admin.sales.get', { saleId: id }, admin).products.find((p) => p.name === n);

console.log('Running todo + reorder tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: a sale with two stations, cartons and liver', () => {
  const reg = (name, email, stationId) => ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name, email, password: 'Passw0rd1', phone: '050-1234567', stationId }).token;
  admin = reg('מנהל בדיקה', ADMIN);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כנפיים', cartonTypeId: ct, pricePerKg: 20 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT', unitPrice: 12, unitLabel: '250 גרם' }, admin);
  const a = ok('admin.catalog.saveStation', { name: 'תחנה א', address: 'רחוב 1' }, admin).id, b = ok('admin.catalog.saveStation', { name: 'תחנה ב', address: 'רחוב 2' }, admin).id;
  c1 = reg('לקוח אחד', 'c1@example.test', a); c2 = reg('לקוח שני', 'c2@example.test', b);
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1', prepayMax: true } }, admin);
  s1 = newSale('מכירה ראשונה', ['06', '09', '11']);
  const v = ok('admin.sales.get', { saleId: s1 }, admin);
  chicken = P(s1, 'עוף שלם').id; wings = P(s1, 'כנפיים').id; liver = P(s1, 'כבד').id;
  stA = v.stations.find((x) => x.name === 'תחנה א').id; stB = v.stations.find((x) => x.name === 'תחנה ב').id;
  ok('admin.sales.publish', { saleId: s1 }, admin);
  setNow(at(2026, 12, 6, 9, 0)); tick();
  assert.strictEqual(ok('shop.sale', { saleId: s1 }, c1).lastOrder, null, 'first sale: nothing to repeat');
  ok('shop.saveDraft', { saleId: s1, items: [{ saleProductId: chicken, qty: 2 }, { saleProductId: liver, qty: 3 }], stationId: stA }, c1); ok('shop.confirm', { saleId: s1 }, c1);
  ok('shop.saveDraft', { saleId: s1, items: [{ saleProductId: chicken, qty: 1 }, { saleProductId: wings, qty: 1 }], stationId: stB }, c2); ok('shop.confirm', { saleId: s1 }, c2);
  assert.deepStrictEqual(ok('admin.sales.get', { saleId: s1 }, admin).todo, [], 'no list while the sale is open');
});

test('after closing: everything that was not done is listed', () => {
  later(0); tick();
  assert.deepStrictEqual(states(), { close: 'done', factory: 'open', labels: 'open', reps: 'open', units: 'open', weights: 'wait', payments: 'open', distribution: 'wait', supplier: 'wait', complete: 'wait' });
  assert.ok(/^2 /.test(todo().payments.detail));
});

test('prints and downloads are recognised, including partial ones', () => {
  const prep = (d) => ok('admin.prep.logPrint', Object.assign({ saleId: s1 }, d), admin);
  later(1); prep({ kind: 'factory' });
  prep({ kind: 'station', station: 'תחנה א' });
  let t = todo();
  assert.strictEqual(t.factory.state, 'done');
  assert.deepStrictEqual([t.reps.state, t.reps.detail], ['open', 'נשאר: תחנה ב']);
  assert.strictEqual(t.units.state, 'open', 'a regular report is not the liver report');
  prep({ kind: 'station', station: 'תחנה ב' }); prep({ kind: 'stations-unit', product: 'כבד' });
  ok('admin.labels.logPrint', { saleId: s1, count: 4, product: 'כל הקרטונים' }, admin);
  t = todo();
  assert.deepStrictEqual([t.reps.state, t.units.state, t.labels.state, t.labels.detail], ['done', 'done', 'open', 'נשאר: כבד']);
  ok('admin.labels.logPrint', { saleId: s1, count: 1, product: 'כבד' }, admin);
  assert.strictEqual(todo().labels.state, 'done');
});

test('an order changed after printing marks only the affected steps as stale', () => {
  later(10);
  const o = rows('Orders').find((x) => x.stationId === stB);
  ok('admin.orders.update', { orderId: o.id, items: [{ saleProductId: chicken, qty: 2 }, { saleProductId: wings, qty: 1 }], stationId: stB }, admin);
  const t = todo();
  assert.deepStrictEqual([t.factory.state, t.labels.state, t.reps.state, t.units.state], ['stale', 'stale', 'stale', 'done']);
  assert.ok(/^הזמנה אחת השתנתה/.test(t.factory.detail));
});

test('manual marks: only for manual steps, only by the admin, and reversible', () => {
  later(1);
  fails('admin.sales.todoMark', { saleId: s1, key: 'payments', done: true }, admin, 'VALIDATION');
  fails('admin.sales.todoMark', { saleId: s1, key: 'factory', done: true }, c1, 'FORBIDDEN');
  ok('admin.sales.todoMark', { saleId: s1, key: 'factory', done: true }, admin);
  assert.deepStrictEqual([todo().factory.state, todo().factory.marked, todo().labels.state], ['done', true, 'stale']);
  ok('admin.sales.todoMark', { saleId: s1, key: 'factory', done: false }, admin);
  assert.deepStrictEqual([todo().factory.state, todo().factory.marked], ['stale', false]);
});

test('weights stage: missing weights are counted; the list never changes an order', () => {
  const before = JSON.stringify(rows('Orders'));
  ok('admin.sales.openWeightsNow', { saleId: s1 }, admin);
  later(36 * 60);
  const t = todo();
  assert.deepStrictEqual([t.weights.state, t.weights.filter, t.distribution.state, t.supplier.state, t.complete.state], ['open', 'MISSING_WEIGHTS', 'done', 'open', 'wait']);
  const mid = JSON.stringify(rows('Orders')); todo();
  assert.strictEqual(JSON.stringify(rows('Orders')), mid);
  assert.strictEqual(rows('Orders').length, JSON.parse(before).length);
});

test('reorder: last confirmed order is offered with the products of the new sale; nothing is saved by itself', () => {
  setNow(at(2026, 12, 14, 9, 0));
  s2 = newSale('מכירה שנייה', ['15', '20', '22']);
  const w2 = P(s2, 'כנפיים');
  ok('admin.sales.deleteProduct', { saleId: s2, id: w2.id }, admin);
  ok('admin.sales.publish', { saleId: s2 }, admin);
  setNow(at(2026, 12, 15, 9, 0)); tick();
  const d = ok('shop.sale', { saleId: s2 }, c2);
  assert.deepStrictEqual(d.lastOrder, { saleName: 'מכירה ראשונה', items: [{ saleProductId: P(s2, 'עוף שלם').id, name: 'עוף שלם', unit: false, qty: 2 }], missing: ['כנפיים'] });
  assert.strictEqual(d.order, null, 'only an offer');
  assert.deepStrictEqual(ok('shop.sale', { saleId: s2 }, c1).lastOrder.items.map((i) => i.name + ':' + i.qty), ['עוף שלם:2', 'כבד:3'], 'each customer sees only their own order');
});

test('reorder: the offer can be saved and confirmed, then disappears', () => {
  const l = ok('shop.sale', { saleId: s2 }, c1).lastOrder, st = ok('admin.sales.get', { saleId: s2 }, admin).stations[0].id;
  ok('shop.saveDraft', { saleId: s2, items: l.items.map((i) => ({ saleProductId: i.saleProductId, qty: i.qty })), stationId: st }, c1);
  ok('shop.confirm', { saleId: s2 }, c1);
  assert.strictEqual(ok('shop.sale', { saleId: s2 }, c1).lastOrder, null);
  assert.strictEqual(ok('shop.sale', { saleId: s1 }, c1).lastOrder, null, 'closed sale: no offer');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
