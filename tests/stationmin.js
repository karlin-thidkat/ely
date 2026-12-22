'use strict';
/**
 * מינימום קרטונים לתחנה: אזהרה, בדיקה, ביטול באישור המנהל / אוטומטי.
 *   node tests/stationmin.js            (Apps Script)
 *   RUNTIME=cf node tests/stationmin.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test).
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
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));
const items = (pid, qty) => [{ saleProductId: pid, qty }];
const status = (id) => rows('Orders').find((o) => o.id === id).status;

function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': ' + JSON.stringify(r.error));
}
let admin;
const tok = [];
const stationRow = (id) => rows('SaleStations').find((s) => s.id === id);

setNow(at(2026, 12, 1, 10, 0));
console.log('Running station-minimum tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

/** הלקוח בוחר תחנה בפרופיל (חובה לפני הזמנה). */
function setStation(c, st) {
  ok('profile.update', { firstName: 'לקוח', lastName: 'מספר ' + c, phone: '050-000000' + c, street: 'רחוב 1', city: 'עיר', stationId: st.stationId }, tok[c]);
}
/** מכירה חדשה א'–ה' (closeAt 20:00). qty: [לקוח, תחנה (0/1), קרטונים, כבד]. */
function makeSale(name, from, day, list) {
  const sale = ok('admin.sales.create', { name, openAt: '2026-12-' + from + 'T08:00', closeAt: '2026-12-' + day + 'T20:00', orderFee: 0, copyFromSaleId: undefined }, admin).id;
  const v = ok('admin.sales.get', { saleId: sale }, admin);
  const chicken = v.products.find((p) => p.name === 'עוף שלם').id, liver = v.products.find((p) => p.name === 'כבד').id;
  const far = v.stations.find((s) => s.name === 'רחוקה'), near = v.stations.find((s) => s.name === 'קרובה');
  ok('admin.sales.publish', { saleId: sale }, admin);
  setNow(at(2026, 12, Number(from), 8, 1)); tick();
  const ids = list.map(([c, st, q, l]) => {
    setStation(c, st ? near : far);
    const it = [{ saleProductId: chicken, qty: q }]; if (l) it.push({ saleProductId: liver, qty: l });
    ok('shop.saveDraft', { saleId: sale, items: it, stationId: (st ? near : far).id }, tok[c]);
    return ok('shop.confirm', { saleId: sale }, tok[c]).order.id;
  });
  return { sale, chicken, liver, far, near, ids };
}
let A, B, D;

test('setup: minimum is set on the station and copied into the sale', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  for (let i = 0; i < 4; i++) tok.push(ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'לקוח ' + i, email: 'm' + i + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token);
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  assert.strictEqual(ok('admin.settings.get', {}, admin).settings.autoCancelStations, false, 'auto is off by default');
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT', unitPrice: 12 }, admin);
  fails('admin.catalog.saveStation', { name: 'רחוקה', minCartons: 2.5 }, admin, 'VALIDATION');
  ok('admin.catalog.saveStation', { name: 'רחוקה', address: 'רחוב 1', minCartons: 10 }, admin);
  ok('admin.catalog.saveStation', { name: 'קרובה', address: 'רחוב 2' }, admin);
  A = makeSale('ראשונה', '06', '10', [[0, 0, 4, 6], [1, 0, 3], [2, 1, 1]]);
  // המתג כבוי (ברירת המחדל): המינימום רשום אבל לא משפיע
  assert.strictEqual(ok('admin.settings.get', {}, admin).settings.stationMinEnabled, false);
  const off = ok('admin.sales.get', { saleId: A.sale }, admin).stations.find((x) => x.id === A.far.id);
  assert.deepStrictEqual([off.minCartons, off.minActive, off.missing, off.cartons], [10, 0, 0, 7]);
  assert.strictEqual(ok('shop.sale', { saleId: A.sale }, tok[3]).stations.find((x) => x.id === A.far.id).minCartons, 0);
  assert.ok(!queued('ORDER_CONFIRMED', 'm0@example.test')[0].html.includes('מינימום של'));
  fails('admin.stations.cancelUnderMin', { saleId: A.sale, stationId: A.far.id, dryRun: true }, admin, 'STATE');
  setNow(at(2026, 12, 9, 20, 1)); tick();
  assert.strictEqual(queued('STATION_MIN_WARNING').length, 0, 'off – no warnings');
  setNow(at(2026, 12, 6, 9, 0));
  ok('admin.settings.save', { settings: { stationMinEnabled: true } }, admin);
  const s = ok('admin.sales.get', { saleId: A.sale }, admin).stations;
  const far = s.find((x) => x.id === A.far.id), near = s.find((x) => x.id === A.near.id);
  assert.deepStrictEqual([far.minCartons, far.cartons, far.orders, far.missing], [10, 7, 2, 3], 'liver is not a carton');
  assert.deepStrictEqual([near.cartons, near.missing], [1, 0], 'no minimum – nothing missing');
  assert.strictEqual(ok('shop.sale', { saleId: A.sale }, tok[3]).stations.find((x) => x.id === A.far.id).minCartons, 10);
  assert.ok(!queued('ORDER_CONFIRMED', 'm2@example.test')[0].html.includes('מינימום של'));
});

test('warning 24h before closing: only customers of the short station, once', () => {
  setNow(at(2026, 12, 9, 19, 0)); tick();
  assert.strictEqual(queued('STATION_MIN_WARNING').length, 0);
  setNow(at(2026, 12, 9, 20, 5)); tick(); tick();
  const m = queued('STATION_MIN_WARNING');
  assert.deepStrictEqual(m.map((x) => x.to).sort(), ['m0@example.test', 'm1@example.test']);
  assert.ok(m[0].html.includes('<b>7</b>') && m[0].html.includes('<b>10</b>'));
});

test('2h before closing, auto off: one alert, nothing is cancelled', () => {
  setNow(at(2026, 12, 10, 18, 5)); tick(); tick();
  assert.deepStrictEqual(A.ids.map(status), ['CONFIRMED', 'CONFIRMED', 'CONFIRMED']);
  const al = rows('Alerts').filter((a) => a.kind === 'STATION_MIN');
  assert.strictEqual(al.length, 1);
  assert.ok(al[0].message.includes('7 מתוך 10') && al[0].message.includes('שום הזמנה לא בוטלה'));
});

test('admin cancels: preview changes nothing; stale list and customers are refused; paid money becomes credit; station closes', () => {
  ok('admin.payments.markPaid', { orderId: A.ids[0], amount: 1672, reference: 'S1' }, admin);
  const q = { saleId: A.sale, stationId: A.far.id };
  fails('admin.stations.cancelUnderMin', q, tok[0], 'FORBIDDEN');
  const pre = ok('admin.stations.cancelUnderMin', Object.assign({ dryRun: true }, q), admin);
  assert.strictEqual(pre.orders.length, 2); assert.strictEqual(pre.paidTotal, 1672);
  assert.strictEqual(status(A.ids[0]), 'CONFIRMED');
  fails('admin.stations.cancelUnderMin', Object.assign({ orderIds: [A.ids[0]] }, q), admin, 'STALE');
  fails('admin.stations.cancelUnderMin', { saleId: A.sale, stationId: A.near.id, orderIds: [A.ids[2]] }, admin, 'STATE');
  ok('admin.stations.cancelUnderMin', Object.assign({ orderIds: pre.orders.map((o) => o.orderId) }, q), admin);
  assert.deepStrictEqual(A.ids.map(status), ['CANCELLED', 'CANCELLED', 'CONFIRMED'], 'the other station is untouched');
  assert.strictEqual(ok('shop.sale', { saleId: A.sale }, tok[0]).creditBalance, 1672);
  const m = queued('ORDER_CANCELLED', 'm0@example.test');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.includes('לא הושלם המינימום') && m[0].html.includes('נשמרו לזכותך') && m[0].html.includes('בתחנה אחרת'));
  assert.ok(queued('ORDER_CANCELLED', 'm1@example.test')[0].html.includes('אם כבר שילמת'));
  assert.strictEqual(stationRow(A.far.id).active, false);
  setStation(3, A.far);
  fails('shop.saveDraft', { saleId: A.sale, items: items(A.chicken, 1), stationId: A.far.id }, tok[3], 'STATION_NOT_IN_SALE');
});

test('the customer can order again at another station and the credit is used', () => {
  fails('shop.saveDraft', { saleId: A.sale, items: items(A.chicken, 4), stationId: A.near.id }, tok[0], 'STATION_NOT_IN_SALE');
  setStation(0, A.near);
  ok('shop.saveDraft', { saleId: A.sale, items: items(A.chicken, 4), stationId: A.near.id }, tok[0]);
  const o = ok('shop.confirm', { saleId: A.sale }, tok[0]).order;
  assert.strictEqual(o.status, 'CONFIRMED');
  assert.strictEqual(o.creditApplied, 1600);
  assert.strictEqual(o.due, 0);
});

test('next sale: the station is back, with its minimum; auto cancel closes only the short station', () => {
  setNow(at(2026, 12, 10, 20, 5)); tick();
  ok('admin.settings.save', { settings: { autoCancelStations: true } }, admin);
  B = makeSale('שנייה', '13', '17', [[1, 0, 9], [2, 1, 1]]);
  assert.ok(queued('ORDER_CONFIRMED', 'm1@example.test').some((m) => m.html.includes('מינימום של 10')), 'minimum in the confirmation email when on');
  assert.strictEqual(B.far.active, true, 'active again in the new sale');
  assert.strictEqual(B.far.minCartons, 10);
  setNow(at(2026, 12, 16, 20, 5)); tick();
  assert.strictEqual(queued('STATION_MIN_WARNING', 'm1@example.test').length, 2);
  setNow(at(2026, 12, 17, 18, 5)); tick(); tick();
  assert.deepStrictEqual(B.ids.map(status), ['CANCELLED', 'CONFIRMED']);
  assert.strictEqual(stationRow(B.far.id).active, false);
  assert.ok(rows('Alerts').some((a) => a.kind === 'STATION_MIN' && a.saleId === B.sale && a.message.includes('בוטלו אוטומטית')));
  // המנהל פותח מחדש את התחנה – והבדיקה לא חוזרת
  ok('admin.sales.saveStation', { saleId: B.sale, id: B.far.id, name: 'רחוקה', active: true, minCartons: 10 }, admin);
  assert.ok(!stationRow(B.far.id).minClosedAt);
  setNow(at(2026, 12, 17, 18, 15)); tick();
  assert.strictEqual(stationRow(B.far.id).active, true);
});

test('auto on: a station that reached the minimum stays; closing moved up without a warning – only an alert', () => {
  setNow(at(2026, 12, 17, 20, 5)); tick();
  D = makeSale('שלישית', '20', '24', [[0, 0, 6], [1, 0, 4]]);
  setNow(at(2026, 12, 23, 20, 5)); tick();
  setNow(at(2026, 12, 24, 18, 5)); tick();
  assert.deepStrictEqual(D.ids.map(status), ['CONFIRMED', 'CONFIRMED']);
  setNow(at(2026, 12, 24, 20, 5)); tick();
  const E = makeSale('רביעית', '27', '31', [[2, 0, 2]]);
  ok('admin.sales.update', { saleId: E.sale, closeAt: '2026-12-27T09:30' }, admin);
  tick();
  assert.deepStrictEqual(E.ids.map(status), ['CONFIRMED'], 'not cancelled without a warning');
  assert.ok(rows('Alerts').some((a) => a.kind === 'STATION_MIN' && a.saleId === E.sale && a.message.includes('שום הזמנה לא בוטלה')));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
