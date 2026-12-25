'use strict';
/**
 * מועד אחרון לתשלום מראש: תזכורת, רשימה למנהל, ביטול (ידני / אוטומטי).
 *   node tests/unpaid.js            (Apps Script)
 *   RUNTIME=cf node tests/unpaid.js (Cloudflare)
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

function fails(a, p, t, code) { const r = call(a, p, t); assert.ok(!r.ok && r.error.code === code, a + ': ' + JSON.stringify(r)); }
let admin, sale, p1, st1;
const C = ['u1@example.test', 'u2@example.test', 'u3@example.test', 'u4@example.test'];
const tok = {}, oid = {};

setNow(at(2026, 12, 1, 10, 0));
console.log('Running unpaid-deadline tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: pay link + prepay; deadline 24h, reminder 6h before; auto-cancel off by default', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  C.forEach((e, i) => { tok[e] = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'לקוח ' + (i + 1), email: e, password: 'Passw0rd' + i, phone: '050-000000' + i }).token; });
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1', payDeadlineHours: 24, payReminderHoursBefore: 6 } }, admin);
  const s = ok('admin.settings.get', {}, admin).settings;
  assert.strictEqual(s.autoCancelUnpaid, false);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב 1' }, admin);
  sale = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-10T20:00', orderFee: 0 }, admin).id;
  const v = ok('admin.sales.get', { saleId: sale }, admin);
  p1 = v.products[0].id; st1 = v.stations[0].id;
  ok('admin.sales.publish', { saleId: sale }, admin);
  setNow(at(2026, 12, 6, 9, 0)); tick();
});

test('confirmation shows the deadline (customer page + email)', () => {
  C.forEach((e) => {
    oid[e] = ok('shop.saveDraft', { saleId: sale, items: items(p1, 1), stationId: st1 }, tok[e]).id;
    ok('shop.confirm', { saleId: sale }, tok[e]);
  });
  const o = ok('shop.sale', { saleId: sale }, tok[C[0]]).order;
  assert.ok(o.payDeadlineText, 'deadline shown to the customer');
  const m = queued('ORDER_CONFIRMED', C[0]);
  assert.ok(m.length && m[0].html.includes('יש לשלם עד') && m[0].html.includes('תבוטל'), 'deadline in the confirmation email');
  assert.ok(m[0].html.includes('תחנת החלוקה שבחרת') && m[0].html.includes('ניתן לשנות תחנה עד מועד סגירת המכירה'), 'station line in the confirmation email');
});

test('paid orders are not on the list; partial payment is not "unpaid"', () => {
  ok('admin.payments.markPaid', { orderId: oid[C[1]], amount: 400, reference: 'A1' }, admin);
  ok('admin.payments.markPaid', { orderId: oid[C[2]], amount: 100, reference: 'A2' }, admin);
  const d = ok('admin.orders.unpaid', { saleId: sale }, admin);
  assert.strictEqual(d.enabled, true);
  assert.deepStrictEqual(d.rows.map((r) => r.orderId).sort(), [oid[C[0]], oid[C[3]]].sort());
  assert.strictEqual(d.overdue, 0);
});

test('reminder 6h before the deadline, once', () => {
  setNow(at(2026, 12, 7, 2, 0)); tick();
  assert.strictEqual(queued('PAY_DEADLINE_REMINDER').length, 0, 'not yet');
  setNow(at(2026, 12, 7, 3, 30)); tick();
  const r = queued('PAY_DEADLINE_REMINDER');
  assert.strictEqual(r.length, 2);
  assert.ok(r[0].html.includes('יש לשלם עד') && r[0].html.includes('page=pay&amp;order='), 'pay button: a link that always shows the current amount');
  setNow(at(2026, 12, 7, 5, 0)); tick();
  assert.strictEqual(queued('PAY_DEADLINE_REMINDER').length, 2, 'only once per order');
});

test('after the deadline (auto off): nothing is cancelled, one admin alert; the admin cancels from the list', () => {
  setNow(at(2026, 12, 7, 9, 30)); tick(); tick();
  assert.strictEqual(status(oid[C[0]]), 'CONFIRMED');
  assert.strictEqual(rows('Alerts').filter((a) => a.kind === 'UNPAID_OVERDUE').length, 1);
  const d = ok('admin.orders.unpaid', { saleId: sale }, admin);
  assert.strictEqual(d.overdue, 2);
  // the customer paid in the meantime → not cancelled
  ok('admin.payments.markPaid', { orderId: oid[C[3]], amount: 400, reference: 'A3' }, admin);
  const r = ok('admin.orders.cancelUnpaid', { saleId: sale, orderIds: [oid[C[0]], oid[C[3]], oid[C[1]]] }, admin);
  assert.strictEqual(r.cancelled.length, 1);
  assert.strictEqual(r.skipped.length, 2);
  assert.strictEqual(status(oid[C[0]]), 'CANCELLED');
  assert.strictEqual(status(oid[C[3]]), 'CONFIRMED');
  const m = queued('ORDER_CANCELLED', C[0]);
  assert.ok(m.length === 1 && m[0].html.includes('לא התקבל עליה תשלום'), 'cancellation email explains why');
});

test('re-ordering after a cancellation starts a new deadline', () => {
  ok('shop.saveDraft', { saleId: sale, items: items(p1, 1), stationId: st1 }, tok[C[0]]);
  ok('shop.confirm', { saleId: sale }, tok[C[0]]);
  const d = ok('admin.orders.unpaid', { saleId: sale }, admin);
  const row = d.rows.find((r) => r.orderId === oid[C[0]]);
  assert.ok(row && !row.overdue, 'fresh deadline');
});

test('admin notice: pay until a chosen time; again the same day with a new time; nothing is cancelled', () => {
  const id = oid[C[0]], N = (until, ids, t) => ok('admin.orders.unpaidNotice', { saleId: sale, orderIds: ids || [id], until }, t || admin);
  const mails = () => queued('PAY_DEADLINE_REMINDER', C[0]).filter((m) => m.dedupeKey.indexOf('paynotice:') === 0);
  setNow(at(2026, 12, 7, 15, 0));
  fails('admin.orders.unpaidNotice', { saleId: sale, orderIds: [id], until: '2026-12-07T18:00' }, tok[C[0]], 'FORBIDDEN');
  fails('admin.orders.unpaidNotice', { saleId: sale, orderIds: [id], until: '2026-12-07T15:05' }, admin, 'VALIDATION');
  const r = N('2026-12-07T18:00', [id, oid[C[1]]]);
  assert.strictEqual(r.sent, 1); assert.strictEqual(r.skipped.length, 1, 'the paid order gets nothing');
  assert.strictEqual(N('2026-12-07T18:00').sent, 0, 'same time – not twice');
  assert.strictEqual(mails().length, 1);
  assert.ok(mails()[0].subject.includes('18:00') && mails()[0].html.includes('ההזמנה תבוטל') && mails()[0].html.includes('400') && mails()[0].html.includes('page=pay') && !mails()[0].html.includes('AmountLock='));
  assert.ok(!mails()[0].html.includes('הודעה אחרונה'));
  assert.ok(ok('shop.sale', { saleId: sale }, tok[C[0]]).order.payDeadlineText.includes('18:00'), 'the customer page shows the new deadline');
  setNow(at(2026, 12, 7, 18, 5)); tick();
  assert.strictEqual(status(id), 'CONFIRMED', 'nothing is cancelled');
  assert.ok(ok('admin.orders.unpaid', { saleId: sale }, admin).rows.find((x) => x.orderId === id).overdue);
  assert.strictEqual(N('2026-12-07T19:30').sent, 1);
  assert.strictEqual(mails().length, 2);
  assert.ok(mails().some((m) => m.subject.includes('הודעה אחרונה') && m.subject.includes('19:30')));
  assert.strictEqual(queued('PAY_DEADLINE_REMINDER', C[0]).length, 3, 'no extra automatic reminder');
  setNow(at(2026, 12, 7, 19, 31));
  assert.strictEqual(ok('admin.orders.cancelUnpaid', { saleId: sale, orderIds: [id] }, admin).cancelled.length, 1);
  assert.ok(queued('ORDER_CANCELLED', C[0]).some((m) => m.html.includes('19:30')), 'the cancellation email shows the deadline');
  // הזמנה מחדש אחרי הביטול – מועד רגיל חדש, לא המועד מההודעה
  ok('shop.saveDraft', { saleId: sale, items: items(p1, 1), stationId: st1 }, tok[C[0]]);
  ok('shop.confirm', { saleId: sale }, tok[C[0]]);
  const row = ok('admin.orders.unpaid', { saleId: sale }, admin).rows.find((x) => x.orderId === id);
  assert.ok(!row.overdue && !row.noticeText);
});

test('admin edit wins: unconfirmed customer changes are cleared, the page shows what the email says', () => {
  ok('shop.saveDraft', { saleId: sale, items: items(p1, 3), stationId: st1 }, tok[C[0]]);
  assert.ok(ok('shop.sale', { saleId: sale }, tok[C[0]]).order.hasPendingChanges, 'draft before the admin edit');
  ok('admin.orders.update', { orderId: oid[C[0]], items: items(p1, 2) }, admin);
  const v = ok('shop.sale', { saleId: sale }, tok[C[0]]).order;
  assert.strictEqual(v.hasPendingChanges, false, 'draft cleared');
  assert.deepStrictEqual(v.items.map((i) => i.qty), [2], 'customer sees the admin quantity');
  ok('admin.orders.update', { orderId: oid[C[0]], items: items(p1, 1) }, admin);
});

test('admin keeps unpaid orders: one mail, no deadline, never auto-cancelled; a new notice brings the deadline back', () => {
  const id = oid[C[0]], K = () => ok('admin.orders.unpaidKeep', { saleId: sale, orderIds: [id, oid[C[1]]] }, admin);
  const row = () => ok('admin.orders.unpaid', { saleId: sale }, admin).rows.find((x) => x.orderId === id);
  setNow(at(2026, 12, 8, 9, 0));
  ok('admin.orders.unpaidNotice', { saleId: sale, orderIds: [id], until: '2026-12-08T10:00' }, admin);
  fails('admin.orders.unpaidKeep', { saleId: sale, orderIds: [id] }, tok[C[0]], 'FORBIDDEN');
  setNow(at(2026, 12, 8, 9, 30));
  const r = K();
  assert.strictEqual(r.sent, 1); assert.strictEqual(r.skipped.length, 1, 'the paid order gets nothing');
  assert.strictEqual(K().sent, 0, 'not twice');
  const m = queued('ORDER_KEPT_UNPAID');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.includes('נקלטה ולא תבוטל') && m[0].html.includes('חד־פעמי') && m[0].html.includes('page=pay&amp;order=') && m[0].html.includes('להשיב למייל הזה'));
  assert.strictEqual(ok('shop.sale', { saleId: sale }, tok[C[0]]).order.payDeadlineText, '', 'no deadline on the customer page');
  const before = queued('PAY_DEADLINE_REMINDER').length;
  ok('admin.settings.save', { settings: { autoCancelUnpaid: true } }, admin);
  setNow(at(2026, 12, 8, 19, 0)); tick();
  assert.strictEqual(status(id), 'CONFIRMED', 'kept although auto-cancel is on');
  assert.ok(row().kept && !row().overdue);
  assert.strictEqual(queued('PAY_DEADLINE_REMINDER').length, before, 'no reminder that threatens to cancel');
  ok('admin.settings.save', { settings: { autoCancelUnpaid: false } }, admin);
  ok('admin.orders.unpaidNotice', { saleId: sale, orderIds: [id], until: '2026-12-08T19:30' }, admin);
  assert.ok(!row().kept && row().noticeText, 'a later notice wins');
});

test('auto-cancel on: the overdue order is cancelled by the scheduler', () => {
  ok('admin.settings.save', { settings: { autoCancelUnpaid: true } }, admin);
  setNow(at(2026, 12, 8, 20, 0)); tick();
  assert.strictEqual(status(oid[C[0]]), 'CANCELLED');
  assert.strictEqual(status(oid[C[1]]), 'CONFIRMED', 'paid order untouched');
  assert.strictEqual(status(oid[C[2]]), 'CONFIRMED', 'partly paid order untouched');
});

test('restore: orders cancelled as unpaid come back as they were; a payment recorded after the cancellation is used', () => {
  const R = (ids, t) => call('admin.orders.unpaidRestore', { saleId: sale, orderIds: ids }, t || admin);
  const active = (id) => rows('OrderCartons').filter((x) => x.orderId === id && x.status === 'ACTIVE').length;
  const id = oid[C[0]];
  setNow(at(2026, 12, 9, 9, 0));
  let d = ok('admin.orders.unpaid', { saleId: sale }, admin);
  assert.strictEqual(d.cancelled.length, 1); assert.strictEqual(d.cancelled[0].orderId, id);
  assert.ok(d.cancelled[0].auto && d.cancelled[0].itemsText === 'עוף שלם × 1' && d.cancelled[0].stationName === 'תחנה');
  assert.strictEqual(active(id), 0);
  assert.strictEqual(R([id], tok[C[0]]).ok, false, 'customers cannot');
  const kept = queued('ORDER_KEPT_UNPAID').length, conf = () => queued('ORDER_CONFIRMED', C[0]).length + queued('ORDER_UPDATED', C[0]).length, c0 = conf();
  let r = R([id, oid[C[1]]]).data;
  assert.strictEqual(r.restored, 1); assert.strictEqual(r.sent, 1); assert.strictEqual(r.skipped.length, 1, 'an order that was not cancelled is skipped');
  const o = rows('Orders').find((x) => x.id === id);
  assert.strictEqual(o.status, 'CONFIRMED'); assert.strictEqual(o.maxTotal, 400); assert.strictEqual(o.stationId, st1); assert.strictEqual(active(id), 1);
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(queued('ORDER_KEPT_UNPAID').length, kept + 1); assert.strictEqual(conf(), c0, 'one mail only');
  tick(); setNow(at(2026, 12, 10, 18, 0)); tick();
  assert.strictEqual(status(id), 'CONFIRMED', 'not cancelled again although auto-cancel is on');
  assert.strictEqual(R([id]).data.restored, 0, 'not twice');
  // בוטלה, ואז נרשם תשלום (נשמר כזיכוי) – ההחזרה מנצלת אותו
  ok('admin.orders.cancelUnpaid', { saleId: sale, orderIds: [id] }, admin);
  const pr = [{ line: 2, ref: g.Payments.orderRef(o), confirmation: '0088001', amount: '400', payer: 'משלם' }];
  assert.strictEqual(ok('admin.payments.import', { saleId: sale, rows: pr, dryRun: false }, admin).recorded, 1, 'the Nedarim import records a payment for the cancelled order');
  assert.strictEqual(g.Payments.creditBalance(o.customerId), 400);
  r = R([id]).data;
  assert.strictEqual(r.paid, 1); assert.strictEqual(r.sent, 0);
  assert.strictEqual(rows('Orders').find((x) => x.id === id).paymentStatus, 'PREPAID');
  assert.strictEqual(queued('ORDER_KEPT_UNPAID').length, kept + 1, 'who paid is not asked to pay'); assert.strictEqual(conf(), c0 + 1);
  // לקוח שביטל בעצמו לא ברשימה
  ok('admin.orders.cancel', { orderId: id }, admin);
  assert.strictEqual(ok('admin.orders.unpaid', { saleId: sale }, admin).cancelled.length, 0, 'a regular cancellation is not offered');
  if (g.Payments.creditBalance(o.customerId)) g.Db.insert('Credits', { customerId: o.customerId, amount: -g.Payments.creditBalance(o.customerId), kind: 'ADJUST', orderId: '', saleId: '', note: 'איפוס לבדיקה', actorId: 'system' });
});

test('deadline is at most 2 hours after the sale closes', () => {
  setNow(at(2026, 12, 10, 19, 30));
  ok('shop.saveDraft', { saleId: sale, items: items(p1, 1), stationId: st1 }, tok[C[0]]);
  ok('shop.confirm', { saleId: sale }, tok[C[0]]);
  const row = ok('admin.orders.unpaid', { saleId: sale }, admin).rows.find((r) => r.orderId === oid[C[0]]);
  assert.strictEqual(row.deadline, at(2026, 12, 10, 22, 0));
});

test('exemption: one order without prepayment – not on the list, not cancelled; turning it off asks for payment again', () => {
  setNow(at(2026, 12, 10, 19, 40));
  let r = ok('admin.payments.setNoPrepay', { orderId: oid[C[0]], on: true }, admin);
  assert.strictEqual(r.orders, 1);
  let o = ok('shop.sale', { saleId: sale }, tok[C[0]]).order;
  assert.strictEqual(o.paymentStatus, 'PAY_LATER'); assert.strictEqual(o.payUrl, ''); assert.strictEqual(o.payDeadlineText, '');
  assert.ok(!ok('admin.orders.unpaid', { saleId: sale }, admin).rows.some((x) => x.orderId === oid[C[0]]));
  assert.strictEqual(ok('admin.orders.get', { orderId: oid[C[0]] }, admin).noPrepay, true);
  setNow(at(2026, 12, 10, 23, 0)); tick();
  assert.strictEqual(status(oid[C[0]]), 'CONFIRMED', 'exempt order not auto-cancelled');
  ok('admin.payments.setNoPrepay', { orderId: oid[C[0]], on: false }, admin);
  o = ok('shop.sale', { saleId: sale }, tok[C[0]]).order;
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(o.due, 400);
  ok('admin.payments.setNoPrepay', { orderId: oid[C[0]], on: true }, admin);
});

test('exemption: regular customer – all their open orders and new ones pay after weighing', () => {
  const cid = ok('admin.customers.list', {}, admin).find((c) => c.email === C[3]).id;
  ok('admin.payments.setNoPrepay', { customerId: cid, on: true }, admin);
  assert.strictEqual(ok('admin.customers.list', {}, admin).find((c) => c.id === cid).noPrepay, true);
  const v = ok('admin.orders.get', { orderId: oid[C[3]] }, admin);
  assert.strictEqual(v.customerNoPrepay, true);
  assert.strictEqual(v.paymentStatus, 'PREPAID', 'already paid stays paid');
});

test('setting 0 = no deadline (no reminders, nothing cancelled)', () => {
  ok('admin.settings.save', { settings: { payDeadlineHours: 0 } }, admin);
  setNow(at(2026, 12, 11, 12, 0)); tick();
  assert.strictEqual(status(oid[C[0]]), 'CONFIRMED');
  assert.strictEqual(ok('shop.sale', { saleId: sale }, tok[C[0]]).order.payDeadlineText, '');
});

test('names: an old full name split wrongly is flagged; the admin fixes it (or confirms) and the flag goes away', () => {
  ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'שמואל מאיר שיין', email: 'u9@example.test', password: 'Passw0rd9', phone: '050-0000009' });
  const find = () => ok('admin.customers.list', {}, admin).find((c) => c.email === 'u9@example.test');
  let c = find();
  assert.strictEqual(c.displayName, 'מאיר שיין שמואל');
  assert.strictEqual(c.nameCheck, true, 'flagged');
  assert.strictEqual(ok('admin.customers.list', {}, admin).find((x) => x.email === C[0]).nameCheck, false, 'one-word last name is not flagged');
  assert.strictEqual(call('admin.customers.setName', { customerId: c.id, firstName: 'x', lastName: 'y' }, tok[C[0]]).ok, false, 'customers cannot rename');
  assert.strictEqual(call('admin.customers.setName', { customerId: c.id, firstName: 'שמואל מאיר', lastName: '' }, admin).ok, false, 'last name required');
  ok('admin.customers.setName', { customerId: c.id, firstName: 'שמואל מאיר', lastName: 'שיין' }, admin);
  c = find();
  assert.strictEqual(c.displayName, 'שיין שמואל מאיר');
  assert.strictEqual(c.nameCheck, false);
  ok('admin.customers.setName', { customerId: c.id, firstName: 'יוסף', lastName: 'בן דוד' }, admin);
  assert.strictEqual(find().nameCheck, false, 'a real double last name, confirmed by the admin, stays unflagged');
});

test('admin re-sends a password reset code: only the customer gets it; it works; at most 6 an hour', () => {
  const c = ok('admin.customers.list', {}, admin).find((x) => x.email === C[1]);
  assert.strictEqual(call('admin.customers.sendReset', { customerId: c.id }, tok[C[1]]).ok, false, 'customers cannot');
  const r = ok('admin.customers.sendReset', { customerId: c.id }, admin);
  assert.strictEqual(r.email, C[1]);
  assert.ok(!JSON.stringify(r).match(/\b\d{6}\b/), 'the code is not returned to the admin');
  const m = queued('PASSWORD_RESET', C[1]).pop();
  const code = m.html.match(/\b(\d{6})\b/)[1];
  ok('auth.resetPassword', { email: C[1], code, newPassword: 'NewPassw0rd1' });
  ok('auth.login', { email: C[1], password: 'NewPassw0rd1' });
  for (let i = 0; i < 5; i++) ok('admin.customers.sendReset', { customerId: c.id }, admin);
  const over = call('admin.customers.sendReset', { customerId: c.id }, admin);
  assert.strictEqual(over.ok, false, 'limit 6 an hour');
  assert.ok(rows('AuditLog').some((x) => x.action === 'PASSWORD_RESET_SENT_BY_ADMIN'));
});

test('phones: +972 is saved and shown as 05…; old +972 numbers are shown as 05… too', () => {
  ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'טלפון בדיקה', email: 'u8@example.test', password: 'Passw0rd8', phone: '+972 50-000-0088' });
  const row = rows('Customers').find((c) => c.email === 'u8@example.test');
  assert.strictEqual(row.phone, '0500000088', 'stored as 05');
  g.Db.update('Customers', row.id, { phone: '+972500000088', phone2: '972-50-0000089' });   // מספר ישן שנשמר לפני התיקון
  const c = ok('admin.customers.list', {}, admin).find((x) => x.email === 'u8@example.test');
  assert.strictEqual(c.phone, '0500000088');
  assert.strictEqual(c.phone2, '0500000089');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
