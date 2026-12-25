'use strict';
/**
 * «העופות הגיעו»: מייל ללקוחות של תחנה אחת, רק בלחיצת מנהל, בלי כפילויות.
 *   node tests/arrived.js  /  RUNTIME=cf node tests/arrived.js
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
let admin, saleId, prod, liver, A, B;
const cust = {}, mails = () => rows('EmailQueue').filter((r) => r.type === 'ORDER_ARRIVED');
console.log('Running arrived tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: two stations, three orders', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-0000009' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כבד עוף', soldBy: 'UNIT', unitPrice: 25, unitLabel: 'חבילה' }, admin);
  const sa = ok('admin.catalog.saveStation', { name: 'ירושלים', address: 'רחוב 1' }, admin).id, sb = ok('admin.catalog.saveStation', { name: 'טבריה', address: 'רחוב 2' }, admin).id;
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-08T20:00', distributionAt: '2026-12-09T18:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products.find((p) => p.name === 'עוף שלם').id; liver = v.products.find((p) => p.name === 'כבד עוף').id;
  A = v.stations.find((s) => s.name === 'ירושלים').id; B = v.stations.find((s) => s.name === 'טבריה').id;
  ok('admin.sales.publish', { saleId }, admin);
  [['a1', sa, 1], ['a2', sa, 2], ['b1', sb, 1]].forEach(([k, st, q], i) => {
    cust[k] = ok('auth.register', { firstName: 'לקוח', lastName: k, city: 'עיר', street: 'א 1', stationId: st, email: k + '@example.test', password: 'Passw0rd1', phone: '050-000000' + (i + 1) }).token;
  });
  g.Time.setNow(at(2026, 12, 6, 8, 1)); tick();
  [['a1', 1], ['a2', 2], ['b1', 1]].forEach(([k, q]) => { ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: q }].concat(k === 'a2' ? [{ saleProductId: liver, qty: 3 }] : []) }, cust[k]); ok('shop.confirm', { saleId }, cust[k]); });
});
const P = (x) => Object.assign({ saleId, stationId: A, when: 'היום 18:00–21:00', note: 'שורה <b>\nשנייה', expected: 2 }, x);

test('refused while the sale is open, without a time, by a customer, or with a stale list', () => {
  fails('admin.arrived.send', P(), admin, 'STATE');
  g.Time.setNow(at(2026, 12, 8, 20, 5)); tick(); g.Time.setNow(at(2026, 12, 9, 17, 0));
  fails('admin.arrived.send', P({ when: ' ' }), admin, 'VALIDATION');
  fails('admin.arrived.send', P({ expected: 5 }), admin, 'STALE');
  fails('admin.arrived.send', P(), cust.a1);
  fails('admin.arrived.preview', P(), cust.a1);
  assert.strictEqual(mails().length, 0);
});
test('preview does not send; send reaches only this station', () => {
  const p = ok('admin.arrived.preview', { saleId, stationId: A }, admin);
  assert.deepStrictEqual([p.orders, p.qty, p.emails, p.fresh, p.problem, p.noEmail.length], [2, 3, 2, 2, '', 0]);
  assert.strictEqual(mails().length, 0);
  assert.strictEqual(ok('admin.arrived.send', P(), admin).sent, 2);
  const m = mails(); assert.deepStrictEqual(m.map((x) => x.to).sort(), ['a1@example.test', 'a2@example.test']);
  assert.ok(m.every((x) => /העופות הגיעו/.test(x.subject) && x.html.indexOf('כבד עוף') < 0), 'liver is not listed as arrived');
  assert.ok(/הכבד – בחלוקה נפרדת/.test(m.find((x) => x.to === 'a2@example.test').html));
  assert.ok(!/בחלוקה נפרדת/.test(m.find((x) => x.to === 'a1@example.test').html), 'only who ordered liver');
  const h = m.find((x) => x.to === 'a2@example.test').html;
  assert.ok(/2 קרטונים/.test(h) && /ירושלים/.test(h) && /18:00–21:00/.test(h) && /&lt;b&gt;<br>שנייה/.test(h), h);
});
test('stations with orders: counted per message, grouped by city, read-only', () => {
  const cat = ok('admin.catalog', {}, admin).stations; ok('admin.catalog.saveCities', { cities: { [cat.find((s) => s.name === 'ירושלים').id]: 'ירושלים' } }, admin);
  const n = mails().length, r = ok('admin.arrived.stations', {}, admin), a = r.stations.find((s) => s.id === A), b = r.stations.find((s) => s.id === B);
  assert.strictEqual(r.saleId, saleId); assert.strictEqual(r.stations.length, 2); assert.strictEqual(r.problem, '');
  assert.deepStrictEqual([a.city, a.orders, a.kinds['']], ['ירושלים', 2, { orders: 2, qty: 3, emails: 2, fresh: 0 }]);
  assert.deepStrictEqual(a.kinds[liver], { orders: 1, qty: 3, emails: 1, fresh: 1 });
  assert.deepStrictEqual([b.city, b.orders, b.kinds[liver]], ['', 1, undefined]);
  fails('admin.arrived.stations', {}, cust.a1); fails('admin.arrived.sendMany', { saleId, stations: [] }, cust.a1);
  assert.strictEqual(mails().length, n);
});
test('several stations: nothing is sent unless every station is valid', () => {
  g.Time.setNow(at(2026, 12, 9, 17, 1));
  const n = mails().length, M = (x) => Object.assign({ saleId, when: 'היום', again: true, stations: [{ id: A, expected: 2 }, { id: B, expected: 1 }] }, x);
  fails('admin.arrived.sendMany', M({ stations: [] }), admin, 'VALIDATION');
  fails('admin.arrived.sendMany', M({ stations: [{ id: A, expected: 2 }, { id: B, expected: 9 }] }), admin, 'STALE');
  fails('admin.arrived.sendMany', M({ when: '' }), admin, 'VALIDATION');
  assert.strictEqual(mails().length, n, 'nothing partial');
  const q = g.Db.all('AuditLog').filter((x) => x.action === 'ARRIVED_NOTICE_SENT').map((x) => x.id);
  assert.deepStrictEqual(ok('admin.arrived.sendMany', M(), admin), { stations: 2, sent: 3 });
  assert.strictEqual(mails().length, n + 3);
  // מחזירים את המצב לבדיקות הבאות
  g.Db.removeWhere('AuditLog', (x) => x.action === 'ARRIVED_NOTICE_SENT' && q.indexOf(x.id) < 0);
  const keep = mails().slice(0, n).map((x) => x.id); g.Db.removeWhere('EmailQueue', (x) => x.type === 'ORDER_ARRIVED' && keep.indexOf(x.id) < 0);
});
test('no duplicates; «again» sends to everyone', () => {
  assert.strictEqual(ok('admin.arrived.preview', { saleId, stationId: A }, admin).fresh, 0);
  fails('admin.arrived.send', P({ expected: 0 }), admin, 'STATE');
  assert.strictEqual(ok('admin.arrived.preview', { saleId, stationId: B }, admin).fresh, 1, 'the other station is independent');
  g.Time.setNow(at(2026, 12, 9, 17, 30));
  assert.strictEqual(ok('admin.arrived.send', P({ again: true }), admin).sent, 2);
  assert.strictEqual(mails().length, 4);
});
test('liver has its own notice, only for those who ordered it, independent of the chickens', () => {
  assert.deepStrictEqual(ok('admin.sales.get', { saleId }, admin).arrived.map((k) => k.title), ['העופות הגיעו', 'הכבד הגיע']);
  g.Time.setNow(at(2026, 12, 10, 17, 0));
  const p = ok('admin.arrived.preview', { saleId, stationId: A, pid: liver }, admin);
  assert.deepStrictEqual([p.title, p.orders, p.qty, p.fresh, p.lastText, p.later.length], ['הכבד הגיע', 1, 3, 1, '', 0]);
  const n = mails().length;
  assert.strictEqual(ok('admin.arrived.send', P({ pid: liver, expected: 1 }), admin).sent, 1);
  const m = mails().slice(n);
  assert.deepStrictEqual(m.map((x) => x.to), ['a2@example.test']);
  assert.ok(/^הכבד הגיע/.test(m[0].subject) && /3 × חבילה/.test(m[0].html) && m[0].html.indexOf('עוף שלם') < 0 && !/קרטון/.test(m[0].html), m[0].html);
  assert.strictEqual(ok('admin.arrived.preview', { saleId, stationId: B, pid: liver }, admin).orders, 0);
  assert.strictEqual(ok('admin.arrived.preview', { saleId, stationId: A }, admin).later.length, 0, 'no longer «later» once announced');
  fails('admin.arrived.send', P({ pid: 'spr_none' }), admin, 'NOT_FOUND');
});
test('not on Shabbat, and not when the email type is off', () => {
  g.Time.setNow(at(2026, 12, 12, 10, 0));
  assert.ok(/שבת/.test(ok('admin.arrived.preview', { saleId, stationId: B }, admin).problem));
  fails('admin.arrived.send', P({ stationId: B, expected: 1 }), admin, 'STATE');
  g.Time.setNow(at(2026, 12, 13, 10, 0));
  ok('admin.settings.save', { settings: {}, toggles: { ORDER_ARRIVED: false } }, admin);
  fails('admin.arrived.send', P({ stationId: B, expected: 1 }), admin, 'STATE');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
