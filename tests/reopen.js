'use strict';
/**
 * הארכת ההזמנות: מנהל פותח מחדש מכירה שנסגרה להזמנות (לפני פתיחת טבלאות המשקלים).
 *   node tests/reopen.js            (Apps Script)
 *   RUNTIME=cf node tests/reopen.js (Cloudflare)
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
let admin, c1, c2, saleId, prod, station;

console.log('Running reopen-sale tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: sale closes on time; an unconfirmed cart can no longer be confirmed', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-0000000' }).token;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ok('shop.saveDraft', { saleId, items: items(prod, 2), stationId: station }, c1);
  ok('shop.confirm', { saleId }, c1);
  ok('shop.saveDraft', { saleId, items: items(prod, 1), stationId: station }, c2);
  setNow(at(2026, 12, 9, 20, 5)); tick();
  assert.strictEqual(sale().status, 'CLOSED');
  fails('shop.confirm', { saleId }, c2);
});

test('only an admin can extend, and only to a future time', () => {
  fails('admin.sales.reopen', { saleId, closeAt: '2026-12-09T21:30' }, c1, 'FORBIDDEN');
  fails('admin.sales.reopen', { saleId, closeAt: '2026-12-09T20:00' }, admin, 'VALIDATION');
  fails('admin.sales.reopen', { saleId, closeAt: '' }, admin, 'VALIDATION');
});

test('extending by an hour: open again, carts can be confirmed, orders kept, no reminder emails', () => {
  const mails = rows('EmailQueue').length;
  const s = ok('admin.sales.reopen', { saleId, closeAt: '2026-12-09T21:05' }, admin).sale;
  assert.strictEqual(s.status, 'OPEN');
  assert.strictEqual(s.phase, 'open');
  assert.strictEqual(s.closedAtText, '');
  const o2 = ok('shop.confirm', { saleId }, c2).order;
  assert.strictEqual(o2.status, 'CONFIRMED');
  ok('shop.saveDraft', { saleId, items: items(prod, 3), stationId: station }, c1);
  assert.strictEqual(ok('shop.confirm', { saleId }, c1).order.items[0].qty, 3);
  tick();
  const sent = rows('EmailQueue').slice(mails).map((r) => r.type);
  assert.ok(sent.indexOf('CLOSING_REMINDER') < 0, 'closing reminder is not re-sent');
  assert.ok(rows('AuditLog').some((r) => r.action === 'SALE_REOPENED'), 'logged');
});

test('closes again at the new time; weights open the next day for every confirmed order', () => {
  setNow(at(2026, 12, 9, 21, 6)); tick();
  const s = sale();
  assert.strictEqual(s.status, 'CLOSED');
  fails('shop.saveDraft', { saleId, items: items(prod, 4), stationId: station }, c1);
  setNow(at(2026, 12, 10, 8, 1)); tick();
  assert.strictEqual(sale().status, 'WEIGHTS_OPEN');
  const open = rows('Orders').filter((o) => o.saleId === saleId && o.weightsStatus === 'OPEN');
  assert.strictEqual(open.length, 2);
});

test('after the weights opened the sale can no longer be extended', () => {
  fails('admin.sales.reopen', { saleId, closeAt: '2026-12-10T12:00' }, admin, 'LOCKED');
});

test('works also when the closing time passed but the scheduler has not run yet', () => {
  const id = ok('admin.sales.create', { name: 'מכירה ב', openAt: '2026-12-11T08:00', closeAt: '2026-12-12T20:00' }, admin).id;
  ok('admin.sales.publish', { saleId: id }, admin);
  setNow(at(2026, 12, 12, 20, 1));          // בלי tick – הסטטוס עדיין OPEN
  const s = ok('admin.sales.reopen', { saleId: id, closeAt: '2026-12-12T21:00' }, admin).sale;
  assert.strictEqual(s.phase, 'open');
});

test('admin creates an order for a registered customer in a closed sale; no deadline; not after weights open', () => {
  setNow(at(2026, 12, 14, 9, 0));
  const id = ok('admin.sales.create', { name: 'מכירה ג', openAt: '2026-12-14T10:00', closeAt: '2026-12-15T18:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId: id }, admin), pid = v.products[0].id, st = v.stations[0].id;
  const cid = (e) => rows('Customers').find((c) => c.email === e).id;
  const make = (e, q, t, s) => call('admin.orders.create', { saleId: id, customerId: cid(e), items: items(pid, q), stationId: s === undefined ? st : s }, t || admin);
  ok('admin.sales.publish', { saleId: id }, admin);
  ok('admin.settings.save', { settings: { payDeadlineHours: 24, autoCancelUnpaid: true } }, admin);
  assert.ok(!make('c1@example.test', 1).ok, 'not before the sale opens');
  setNow(at(2026, 12, 14, 10, 5)); tick();
  ok('shop.saveDraft', { saleId: id, items: items(pid, 5), stationId: st }, c2);
  setNow(at(2026, 12, 15, 18, 5)); tick();
  const mails = () => rows('EmailQueue').filter((m) => m.type === 'ORDER_CONFIRMED').length, m0 = mails();
  assert.strictEqual(make('c1@example.test', 2, c1).error.code, 'FORBIDDEN');
  assert.strictEqual(make('c1@example.test', 0).error.code, 'VALIDATION');
  assert.strictEqual(make('c1@example.test', 2, admin, '').error.code, 'VALIDATION');
  assert.strictEqual(rows('Orders').filter((o) => o.saleId === id && o.customerId === cid('c1@example.test')).length, 0, 'a refused order leaves nothing');
  const r = make('c1@example.test', 2); assert.ok(r.ok, JSON.stringify(r.error));
  assert.strictEqual(r.data.status, 'CONFIRMED'); assert.strictEqual(r.data.maxTotal, 815); assert.strictEqual(r.data.payDeadlineText, '');
  assert.ok(r.data.payUrl.includes('Amount=815')); assert.strictEqual(mails(), m0 + 1);
  assert.ok(!make('c1@example.test', 1).ok, 'a confirmed order is edited, not replaced');
  assert.ok(make('c2@example.test', 3).ok, 'a draft becomes the order');
  const o2 = rows('Orders').filter((o) => o.saleId === id && o.customerId === cid('c2@example.test'));
  assert.strictEqual(o2.length, 1); assert.deepStrictEqual(o2[0].items, items(pid, 3)); assert.ok(o2[0].draftItems == null);
  assert.strictEqual(JSON.stringify(g.Prep.factorySheets(id, {}).sheets[0].data[1]), JSON.stringify(['עוף שלם', 5, 'קרטון']), 'counted for the factory');
  assert.strictEqual(ok('admin.sales.get', { saleId: id }, admin).sale.status, 'CLOSED', 'the sale stays closed');
  setNow(at(2026, 12, 15, 23, 30)); tick();
  assert.strictEqual(rows('Orders').filter((o) => o.saleId === id && o.status === 'CONFIRMED').length, 2, 'not auto-cancelled');
  ok('admin.settings.save', { settings: { autoCancelUnpaid: false } }, admin);
  ok('admin.orders.cancel', { orderId: r.data.id }, admin);
  ok('admin.sales.openWeightsNow', { saleId: id }, admin);
  assert.strictEqual(make('c1@example.test', 1).error.code, 'STATE');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
