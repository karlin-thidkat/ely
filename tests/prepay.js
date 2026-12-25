'use strict';
/**
 * גבייה מראש לפי משקל מרבי (תשלום בקישור נדרים פלוס) + יתרת זיכוי למכירה הבאה.
 *   node tests/prepay.js            (Apps Script)
 *   RUNTIME=cf node tests/prepay.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test, מספרים לדוגמה).
 *
 * מחירים בבדיקה: קרטון עד 10 ק"ג, 40 ₪ לק"ג → 400 ₪ לקרטון במשקל מרבי; דמי הזמנה 15 ₪.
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
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));
const amountOf = (url) => new URL(url).searchParams.get('Amount');
const credit = (tok) => ok('shop.home', {}, tok).creditBalance;

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c2, c3, c1Id, c3Id, sale1, sale2, p1, st1, p2, st2, o1, o2, o3;
const C1 = 'c1@example.test';
const items = (pid, qty) => [{ saleProductId: pid, qty }];
const order = (tok, saleId) => ok('shop.sale', { saleId }, tok).order;

console.log('Running prepay & credit tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: pay link on; charging at confirmation is the default', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  const r1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: C1, password: 'Passw0rd1', phone: '050-0000000' });
  c1 = r1.token; c1Id = r1.user.id;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  const r3 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שלוש', email: 'c3@example.test', password: 'Passw0rd3', phone: '050-1234567' });
  c3 = r3.token; c3Id = r3.user.id;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  assert.strictEqual(ok('admin.settings.get', {}, admin).settings.prepayMax, true);
  const b = ok('app.boot', {}, c1);
  assert.strictEqual(b.payByLink, true); assert.strictEqual(b.prepay, true);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  sale1 = ok('admin.sales.create', { name: 'מכירה 1', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId: sale1 }, admin);
  p1 = v.products[0].id; st1 = v.stations[0].id;
  ok('admin.sales.publish', { saleId: sale1 }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
});

test('confirmation: payment due now = max total, pay link with that amount, email with the notice and the button', () => {
  o1 = ok('shop.saveDraft', { saleId: sale1, items: items(p1, 2), stationId: st1 }, c1).id;
  const r = ok('shop.confirm', { saleId: sale1 }, c1);
  assert.strictEqual(r.status, 'CONFIRMED');
  assert.strictEqual(r.order.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(r.order.due, 815);
  assert.strictEqual(amountOf(r.order.payUrl), '815');
  const m = queued('ORDER_CONFIRMED', C1);
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.includes('אופן התשלום במכירה זו') && m[0].html.includes('ההפרש יירשם לזכותכם') &&
    m[0].html.includes('בלי להמתין למכירה הבאה') && m[0].html.includes('תתווסף לתשלום בהזמנה הבאה'), 'approved wording');
  assert.ok(m[0].html.includes('815') && m[0].html.includes('page=pay') && !m[0].html.includes('AmountLock=1'), 'pay button goes to the live page');
});

test('admin marks paid before weighing → «paid in advance»; adding a carton asks only for the difference', () => {
  let v = ok('admin.payments.markPaid', { orderId: o1, amount: 815, reference: 'T1' }, admin);
  assert.strictEqual(v.paymentStatus, 'PREPAID'); assert.strictEqual(v.due, 0); assert.strictEqual(v.payUrl, '');
  ok('shop.saveDraft', { saleId: sale1, items: items(p1, 3), stationId: st1 }, c1);
  let o = ok('shop.confirm', { saleId: sale1 }, c1).order;
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(o.due, 400); assert.strictEqual(amountOf(o.payUrl), '400');
  fails('admin.payments.markPaid', { orderId: o1, amount: 401 }, admin, 'VALIDATION');
  v = ok('admin.payments.markPaid', { orderId: o1, amount: 400 }, admin);
  assert.strictEqual(v.paymentStatus, 'PREPAID');
  // after payment the customer can only add; the admin reduces → nothing to pay, the difference is settled after weighing
  fails('shop.saveDraft', { saleId: sale1, items: items(p1, 2), stationId: st1 }, c1, 'PAID_LOCKED');
  ok('admin.orders.update', { orderId: o1, items: items(p1, 2) }, admin);
  o = order(c1, sale1);
  assert.strictEqual(o.paymentStatus, 'PREPAID'); assert.strictEqual(o.due, 0);
  assert.strictEqual(credit(c1), 0, 'no credit before weighing');
});

test('cancelling a paid order moves the payment to credit; re-confirming uses that credit', () => {
  o3 = ok('shop.saveDraft', { saleId: sale1, items: items(p1, 1), stationId: st1 }, c3).id;
  ok('shop.confirm', { saleId: sale1 }, c3);
  ok('admin.payments.markPaid', { orderId: o3, amount: 415 }, admin);
  fails('shop.cancel', { orderId: o3 }, c3, 'PAID_LOCKED');   // paid → only the admin can cancel
  ok('admin.orders.cancel', { orderId: o3 }, admin);
  assert.strictEqual(order(c3, sale1).paymentStatus, 'CREDITED');
  assert.strictEqual(credit(c3), 415);
  assert.ok(rows('Payments').filter((p) => p.orderId === o3).every((p) => p.status === 'CREDITED'), 'payment rows are not counted again');
  assert.ok(queued('ORDER_CANCELLED', 'c3@example.test')[0].html.includes('נשמרו לזכותך'));
  ok('shop.saveDraft', { saleId: sale1, items: items(p1, 1), stationId: st1 }, c3);
  const o = ok('shop.confirm', { saleId: sale1 }, c3).order;
  assert.strictEqual(o.creditApplied, 415); assert.strictEqual(o.due, 0); assert.strictEqual(o.paymentStatus, 'PREPAID');
  assert.strictEqual(credit(c3), 0);
  ok('shop.cancel', { orderId: o3 }, c3);   // used credit goes back
  assert.strictEqual(credit(c3), 415);
});

test('after weighing: the overpayment becomes credit (once), the customer gets the credit email', () => {
  o2 = ok('shop.saveDraft', { saleId: sale1, items: items(p1, 1), stationId: st1 }, c2).id;
  ok('shop.confirm', { saleId: sale1 }, c2);   // c2 never pays in advance
  setNow(at(2026, 12, 10, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o1 }, c1);
  w.cartons.forEach((c, i) => ok('weights.save', { cartonId: c.id, weightKg: [9, 8][i] }, c1));
  const done = ok('weights.finish', { orderId: o1 }, c1).order;
  assert.strictEqual(done.finalAmount, 17 * 40 + 15);   // 695
  assert.strictEqual(done.paymentStatus, 'CHARGED');
  assert.strictEqual(credit(c1), 1215 - 695);            // 520
  const ord = order(c1, sale1);
  assert.strictEqual(ord.creditEarned, 520);
  const m = queued('CREDIT_EARNED', C1);
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.includes('נשמרו לזכותך') && m[0].html.includes('וינוכו אוטומטית מההזמנה הבאה'));
  g.Util.withLock(() => g.Payments.chargeFinal(o1, g.Actor.system)); tick();
  assert.strictEqual(credit(c1), 520, 'idempotent');
  assert.strictEqual(rows('Credits').filter((r) => r.kind === 'EARNED').length, 1);
});

test('an order that was not paid in advance waits for an admin check, then asks for the final amount (not the max)', () => {
  const w = ok('weights.get', { orderId: o2 }, c2);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 9 }, c2);
  const held = ok('weights.finish', { orderId: o2 }, c2).order;
  assert.strictEqual(held.paymentStatus, 'PAYMENT_CHECK');   // לא נשלחת בקשה על כל הסכום לפני בדיקת המנהל
  assert.ok(amountOf(held.payUrl) === '375' && held.payCheck, 'on the site: the weighed price, with a do-not-pay-twice note');
  const done = ok('admin.payments.requestPayment', { orderId: o2 }, admin);
  assert.strictEqual(done.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(done.due, 375);
  assert.strictEqual(amountOf(done.payUrl), '375');
});

test('next sale: credit is deducted automatically and follows changes to the order', () => {
  sale2 = ok('admin.sales.create', { name: 'מכירה 2', openAt: '2026-12-13T08:00', closeAt: '2026-12-16T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId: sale2 }, admin);
  p2 = v.products[0].id; st2 = v.stations[0].id;
  ok('admin.sales.publish', { saleId: sale2 }, admin);
  setNow(at(2026, 12, 13, 8, 1)); tick();
  assert.strictEqual(ok('shop.sale', { saleId: sale2 }, c1).creditBalance, 520);
  ok('shop.saveDraft', { saleId: sale2, items: items(p2, 1), stationId: st2 }, c1);
  let o = ok('shop.confirm', { saleId: sale2 }, c1).order;
  assert.strictEqual(o.creditApplied, 415); assert.strictEqual(o.due, 0); assert.strictEqual(o.paymentStatus, 'PREPAID');
  assert.strictEqual(credit(c1), 105, 'the rest stays for later');
  ok('shop.saveDraft', { saleId: sale2, items: items(p2, 2), stationId: st2 }, c1);
  o = ok('shop.confirm', { saleId: sale2 }, c1).order;
  assert.strictEqual(o.creditApplied, 520); assert.strictEqual(o.due, 295); assert.strictEqual(amountOf(o.payUrl), '295');
  assert.strictEqual(credit(c1), 0);
  ok('shop.saveDraft', { saleId: sale2, items: items(p2, 1), stationId: st2 }, c1);
  o = ok('shop.confirm', { saleId: sale2 }, c1).order;
  assert.strictEqual(o.creditApplied, 415); assert.strictEqual(credit(c1), 105);
  // weight above the max: the difference is requested after weighing
  setNow(at(2026, 12, 17, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o.id }, c1);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 12 }, c1);
  const done = ok('weights.finish', { orderId: o.id }, c1).order;
  assert.strictEqual(done.finalAmount, 495);
  assert.strictEqual(done.paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(done.due, 80);
  const paid = ok('admin.payments.markPaid', { orderId: o.id, amount: 80 }, admin);
  assert.strictEqual(paid.paymentStatus, 'CHARGED');
  assert.strictEqual(credit(c1), 105);
});

test('admin: credit balance per customer; setting it (e.g. to 0 after a refund) needs a reason and is logged', () => {
  const list = ok('admin.customers.list', {}, admin);
  assert.strictEqual(list.find((c) => c.id === c1Id).creditBalance, 105);
  assert.strictEqual(list.find((c) => c.id === c3Id).creditBalance, 415);
  fails('admin.customers.setCredit', { customerId: c3Id, balance: 0 }, admin, 'VALIDATION');
  fails('admin.customers.setCredit', { customerId: c3Id, balance: -5, note: 'x' }, admin, 'VALIDATION');
  fails('admin.customers.setCredit', { customerId: c3Id, balance: 0, note: 'x' }, c3, 'FORBIDDEN');
  const r = ok('admin.customers.setCredit', { customerId: c3Id, balance: 0, note: 'הוחזר כסף בנדרים פלוס' }, admin);
  assert.strictEqual(r.balance, 0);
  const hist = ok('admin.customers.credits', { customerId: c3Id }, admin);
  assert.strictEqual(hist.rows[0].kind, 'ADJUST'); assert.strictEqual(hist.rows[0].amount, -415);
  assert.ok(rows('AuditLog').some((a) => a.action === 'CREDIT_ADJUST' && a.entityId === c3Id));
});

test('admin adds items to an order whose weights are locked: only the addition is due; actual weight can be entered after', () => {
  let before = ok('admin.orders.get', { orderId: o2 }, admin);
  assert.ok(before.canAddLocked, 'locked order offers the add card');
  assert.ok(!before.editable);
  const n0 = before.cartons.length, final0 = before.finalAmount, due0 = before.due;
  queued('PAYMENT_REQUEST', 'c2@example.test').length;
  fails('admin.orders.addLocked', { orderId: o2, items: [] }, admin, 'VALIDATION');
  fails('admin.orders.addLocked', { orderId: o2, items: items(p1, 1) }, c2, 'FORBIDDEN');
  const mails0 = queued('PAYMENT_REQUEST', 'c2@example.test').length;
  let v = ok('admin.orders.addLocked', { orderId: o2, items: items(p1, 1) }, admin);
  assert.strictEqual(v.cartons.length, n0 + 1);
  assert.strictEqual(v.finalAmount, final0 + 400, 'carton added at max weight');
  assert.strictEqual(v.due, due0 + 400, 'only the addition is added to what is due');
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(amountOf(v.payUrl), String(due0 + 400));
  const mails = queued('PAYMENT_REQUEST', 'c2@example.test');
  assert.strictEqual(mails.length, mails0 + 1, 'a new payment request is sent');
  assert.ok(mails[mails.length - 1].html.includes('נוספו פריטים להזמנה'));
  assert.ok(rows('AuditLog').some((a) => a.action === 'ADMIN_ADD_AFTER_LOCK' && a.entityId === o2));
  const added = v.cartons[v.cartons.length - 1];
  assert.ok(added.missing, 'the admin can enter its actual weight');
  v = ok('admin.weights.save', { orderId: o2, weights: [{ cartonId: added.id, weightKg: 9 }] }, admin);
  assert.strictEqual(v.finalAmount, final0 + 360);
  assert.strictEqual(v.due, due0 + 360);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT', 'a payment request that was already sent is not put back on hold');
  // a known weight (e.g. half a kilo) – one carton at that weight, no weighing needed
  v = ok('admin.orders.addLocked', { orderId: o2, weighed: [{ saleProductId: p1, weightKg: 0.5 }] }, admin);
  const half = v.cartons[v.cartons.length - 1];
  assert.strictEqual(half.finalWeightKg, 0.5); assert.ok(!half.missing);
  assert.strictEqual(v.finalAmount, final0 + 360 + 20);
  assert.strictEqual(v.due, due0 + 380);
  fails('admin.orders.addLocked', { orderId: o2, weighed: [{ saleProductId: p1, weightKg: -1 }] }, admin, 'VALIDATION');
  // added by mistake → removed; the customer gets a corrected request, even when the amount equals an earlier one
  const m1 = queued('PAYMENT_REQUEST', 'c2@example.test').length;
  const orig = v.cartons.find((c) => !c.addedAfterLock);
  fails('admin.orders.removeAdded', { orderId: o2, cartonIds: [orig.id] }, admin, 'LOCKED');
  v = ok('admin.orders.removeAdded', { orderId: o2, cartonIds: v.cartons.filter((c) => c.addedAfterLock).map((c) => c.id) }, admin);
  assert.strictEqual(v.cartons.length, n0); assert.strictEqual(v.finalAmount, final0); assert.strictEqual(v.due, due0);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(amountOf(v.payUrl), String(due0));
  const mm = queued('PAYMENT_REQUEST', 'c2@example.test');
  assert.strictEqual(mm.length, m1 + 1, 'corrected request sent');
  assert.ok(!mm[mm.length - 1].html.includes('נוספו פריטים'));
  assert.ok(rows('AuditLog').some((x) => x.action === 'ADMIN_REMOVE_ADDED' && x.entityId === o2));
  // an order whose weights are still open is edited in the regular card
  const open = rows('Orders').find((o) => o.status === 'CONFIRMED' && o.weightsStatus === 'OPEN');
  if (open) fails('admin.orders.addLocked', { orderId: open.id, items: items(open.items[0].saleProductId, 1) }, admin, 'STATE');
});

test('setting off → back to «pay after weighing» (no charge at confirmation)', () => {
  ok('admin.settings.save', { settings: { prepayMax: false } }, admin);
  assert.strictEqual(ok('app.boot', {}, c2).prepay, false);
  const s3 = ok('admin.sales.create', { name: 'מכירה 3', openAt: '2026-12-20T08:00', closeAt: '2026-12-23T20:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId: s3 }, admin);
  ok('admin.sales.publish', { saleId: s3 }, admin);
  setNow(at(2026, 12, 20, 8, 1)); tick();
  ok('shop.saveDraft', { saleId: s3, items: items(v.products[0].id, 1), stationId: v.stations[0].id }, c2);
  const o = ok('shop.confirm', { saleId: s3 }, c2).order;
  assert.strictEqual(o.paymentStatus, 'PAY_LATER'); assert.strictEqual(o.payUrl, '');
});

test('open balances from earlier orders: shown on the admin order page and in the payment-request email', () => {
  const o = rows('Orders').filter((x) => x.customerId !== c1Id && x.status === 'CONFIRMED' && x.saleId !== sale1).pop();
  const v = ok('admin.orders.get', { orderId: o.id }, admin);
  assert.ok(v.otherDebts.some((d) => d.orderId === o2 && d.due > 0 && d.payUrl), 'the unpaid order from the earlier sale is listed');
  const c = g.Db.get('Customers', o.customerId);
  const html = g.Templates.paymentRequest(c, g.Sales.get(o.saleId), g.Db.get('Orders', o.id), [], 100, 'https://nedar.im/x').html;
  assert.ok(html.includes('יתרות פתוחות נוספות') && html.includes('לתשלום היתרה'));
});

test('open debts screen: lists unpaid orders from all sales; reminder = one email per customer per day', () => {
  fails('admin.debts.list', {}, c2, 'FORBIDDEN');
  const d = ok('admin.debts.list', {}, admin);
  const r = d.rows.find((x) => x.orderId === o2);
  assert.ok(r && r.due > 0 && r.stage === 'AFTER' && r.canRemind && r.payUrl, 'unpaid weighed order listed');
  assert.ok('lastImportAt' in d && (d.lastImportAt === 0 || d.lastImportText));
  assert.strictEqual(d.totals.due, Math.round(d.rows.reduce((a, x) => a + x.due, 0) * 100) / 100);
  assert.ok(d.rows.every((x) => x.due > 0));
  const n0 = queued('DEBT_REMINDER', 'c2@example.test').length;
  const res = ok('admin.debts.remind', { orderIds: [o2] }, admin);
  assert.strictEqual(res.emails, 1);
  const m = queued('DEBT_REMINDER', 'c2@example.test');
  assert.strictEqual(m.length, n0 + 1);
  assert.ok(m[m.length - 1].html.includes('לתשלום מאובטח') && m[m.length - 1].subject.includes('תזכורת'));
  assert.ok(res.list.rows.find((x) => x.orderId === o2).remindedAt > 0);
  ok('admin.debts.remind', { orderIds: [o2] }, admin);
  assert.strictEqual(queued('DEBT_REMINDER', 'c2@example.test').length, n0 + 1, 'not twice on the same day');
  assert.ok(rows('AuditLog').some((a) => a.action === 'DEBT_REMINDER_SENT' && a.entityId === o2));
  const paid = rows('Orders').find((o) => o.paymentStatus === 'CHARGED');
  if (paid) assert.strictEqual(ok('admin.debts.remind', { orderIds: [paid.id] }, admin).skipped.length, 1);
});

test('stock on hand: adding to a closed order takes from it, blocks when short, weight fix and removal return to it', () => {
  fails('admin.stock.set', { saleId: sale1, items: [{ saleProductId: p1, qty: 15 }] }, c2, 'FORBIDDEN');
  let st = ok('admin.stock.set', { saleId: sale1, items: [{ saleProductId: p1, qty: 15 }], note: 'ספירה' }, admin);
  const sq = () => ok('admin.stock.list', { saleId: sale1 }, admin).products.find((p) => p.id === p1).stockQty;
  assert.strictEqual(sq(), 15);
  const n0 = ok('admin.orders.get', { orderId: o2 }, admin).cartons.length;
  let v = ok('admin.orders.addLocked', { orderId: o2, items: items(p1, 1) }, admin);
  assert.strictEqual(sq(), 5, 'a carton at max weight (10 kg) taken');
  assert.strictEqual(v.products.find((p) => p.id === p1).stockQty, 5);
  v = ok('admin.orders.addLocked', { orderId: o2, weighed: [{ saleProductId: p1, weightKg: 0.5 }] }, admin);
  assert.strictEqual(sq(), 4.5);
  fails('admin.orders.addLocked', { orderId: o2, items: items(p1, 1) }, admin, 'STOCK');
  assert.strictEqual(ok('admin.orders.get', { orderId: o2 }, admin).cartons.length, n0 + 2, 'nothing written when short');
  const big = v.cartons.find((c) => c.addedAfterLock && c.missing);
  v = ok('admin.weights.save', { orderId: o2, weights: [{ cartonId: big.id, weightKg: 9 }] }, admin);
  assert.strictEqual(sq(), 5.5, 'actual weight lower than max → the difference returns');
  v = ok('admin.orders.removeAdded', { orderId: o2, cartonIds: v.cartons.filter((c) => c.addedAfterLock).map((c) => c.id) }, admin);
  assert.strictEqual(sq(), 15, 'removed items return to stock');
  const h = ok('admin.stock.list', { saleId: sale1 }, admin).history;
  assert.ok(h.some((x) => x.action === 'STOCK_SET' && x.note === 'ספירה') && h.some((x) => x.action === 'STOCK_USED' && x.orderId === o2) && h.some((x) => x.action === 'STOCK_RETURNED'));
  ok('admin.stock.set', { saleId: sale1, items: [{ saleProductId: p1, qty: '' }] }, admin);
  assert.strictEqual(sq(), null, 'empty = not tracked');
  ok('admin.orders.addLocked', { orderId: o2, items: items(p1, 2) }, admin);   // no limit when not tracked
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
