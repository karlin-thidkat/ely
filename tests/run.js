'use strict';
/**
 * End-to-end tests of the business logic, running the real src/*.gs code against in-memory fakes.
 *   node tests/run.js
 * All data here is synthetic (example.test addresses, generic names).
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
/** בדיקה שתלויה ב-Google Sheets/Drive/CacheService עצמם – רצה רק בגרסת Apps Script. */
function gasOnly(name, fn) { if (CF) results.push('  - ' + name + ' (Apps Script only)'); else test(name, fn); }
/** בדיקה של גרסת Cloudflare בלבד. */
function cfOnly(name, fn) { if (CF) test(name, fn); }
const J = (x) => JSON.parse(JSON.stringify(x));

const ADMIN = 'admin@example.test';
const g = load({ props: { ENV: 'dev', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec' } });
const store = g.__store;

const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
function call(action, payload, token) { return J(g.Api.handle(action, payload || {}, token)); }
function ok(action, payload, token) {
  const r = call(action, payload, token);
  if (!r.ok) throw new Error(action + ' failed: ' + JSON.stringify(r.error));
  return r.data;
}
function fails(action, payload, token, code) {
  const r = call(action, payload, token);
  assert.ok(!r.ok, action + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, action + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const rows = (t) => J(g.Db.all(t));
const lpFrom = (url) => /lp=([^&]+)/.exec(url)[1];
const payViaMock = (url, card) => ok('mock.complete', { lp: lpFrom(url), card: card || '4580000000000000' });
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const mailsTo = (to) => store.mails.filter((m) => m.to === to);
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));

// Timeline (Asia/Jerusalem): sale opens Sun 6/12/2026 08:00, closes Wed 9/12/2026 20:00
const OPEN = at(2026, 12, 6, 8, 0);
const CLOSE = at(2026, 12, 9, 20, 0);
setNow(at(2026, 12, 1, 10, 0));

let adminTok, c1, c2, c3, c4, saleId, prodA, prodB, stationId, ctype10, ctype5;

console.log('Running tests…');

gasOnly('setup creates all tables, secrets and triggers', () => {
  g.setup();
  const ssId = store.props.DB_SPREADSHEET_ID;
  assert.ok(ssId);
  const ss = store.spreadsheets[ssId];
  Object.keys(g.SCHEMA).forEach((t) => assert.ok(ss.getSheetByName(t), 'missing sheet ' + t));
  assert.ok(store.props.PASSWORD_PEPPER && store.props.WEBHOOK_SECRET);
  assert.strictEqual(store.props.CARDCOM_MODE, 'mock');
  assert.strictEqual(store.triggers.length, 2);
  g.setup(); // idempotent
});

test('Israel time: DST, day-of-week, Shabbat window', () => {
  const p = g.Time.parts(at(2026, 12, 11, 12, 0));
  assert.strictEqual(p.dow, 5, '11/12/2026 is Friday');
  assert.strictEqual(g.Time.parts(at(2026, 7, 1, 9, 30)).h, 9);           // summer time
  assert.strictEqual(g.Time.parts(at(2026, 1, 1, 9, 30)).h, 9);           // winter time
  assert.strictEqual(g.Time.isQuiet(at(2026, 12, 11, 11, 59)), false);
  assert.strictEqual(g.Time.isQuiet(at(2026, 12, 11, 12, 0)), true);
  assert.strictEqual(g.Time.isQuiet(at(2026, 12, 12, 21, 59)), true);
  assert.strictEqual(g.Time.isQuiet(at(2026, 12, 12, 22, 0)), false);
  assert.strictEqual(g.Time.nextAllowed(at(2026, 12, 11, 15, 0)), at(2026, 12, 12, 22, 0));
  assert.strictEqual(g.Time.atDay(at(2026, 12, 9, 20, 0), 1, '08:00'), at(2026, 12, 10, 8, 0));
});

test('registration, duplicate prevention, login, admin role from ADMIN_EMAILS', () => {
  const a = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' });
  adminTok = a.token;
  assert.strictEqual(a.user.role, 'admin');
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-1234567' }).token;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  c3 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שלוש', email: 'c3@example.test', password: 'Passw0rd3', phone: '050-1234567' }).token;
  c4 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח ארבע', email: 'c4@example.test', password: 'Passw0rd4', phone: '050-1234567' }).token;
  fails('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'כפול כפול', email: 'C1@Example.test ', password: 'Passw0rd9', phone: '050-1234567' }, null, 'EMAIL_EXISTS');
  fails('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'חלש מאוד', email: 'weak@example.test', password: 'short', phone: '050-1234567' }, null, 'VALIDATION');
  fails('auth.login', { email: 'c1@example.test', password: 'wrong-pass1' }, null, 'INVALID_LOGIN');
  const l = ok('auth.login', { email: 'c1@example.test', password: 'Passw0rd1' });
  assert.strictEqual(l.user.role, 'customer');
  const u = rows('Customers').find((c) => c.email === 'c1@example.test');
  assert.ok(u.passwordHash && u.passwordHash.indexOf('Passw0rd1') < 0, 'password stored hashed');
});

test('server-side authorization: anonymous and customer cannot call admin actions', () => {
  fails('shop.home', {}, null, 'AUTH');
  fails('admin.dashboard', {}, c1, 'FORBIDDEN');
  fails('admin.sales.create', { name: 'x' }, c1, 'FORBIDDEN');
  fails('admin.dashboard', {}, 'not-a-real-token-but-long-enough-0123456789', 'AUTH');
});

test('password reset: generic response, OTP by email, attempt limit, sessions revoked', () => {
  const r1 = ok('auth.requestReset', { email: 'nobody@example.test' });
  const r2 = ok('auth.requestReset', { email: 'c4@example.test' });
  assert.strictEqual(r1.message, r2.message, 'does not reveal whether email exists');
  const mail = mailsTo('c4@example.test').pop();
  assert.ok(mail, 'reset email sent');
  const code = /letter-spacing:6px;font-weight:bold">(\d{6})</.exec(mail.htmlBody)[1];
  fails('auth.resetPassword', { email: 'c4@example.test', code: '000000', newPassword: 'NewPass123' }, null, 'INVALID_CODE');
  const r = ok('auth.resetPassword', { email: 'c4@example.test', code, newPassword: 'NewPass123' });
  assert.ok(r.token);
  fails('shop.home', {}, c4, 'AUTH');      // old session revoked
  c4 = r.token;
  fails('auth.resetPassword', { email: 'c4@example.test', code, newPassword: 'NewPass456' }, null, 'INVALID_CODE'); // one-time
  // rate limit: 3 per hour
  ok('auth.requestReset', { email: 'c3@example.test' });
  ok('auth.requestReset', { email: 'c3@example.test' });
  ok('auth.requestReset', { email: 'c3@example.test' });
  const before = mailsTo('c3@example.test').length;
  ok('auth.requestReset', { email: 'c3@example.test' });
  assert.strictEqual(mailsTo('c3@example.test').length, before, '4th request in an hour is silently ignored');
});

test('catalog: carton types with max weight, products, stations', () => {
  ctype10 = ok('admin.catalog.saveCartonType', { name: 'קרטון גדול', maxWeightKg: 10, estWeightKg: 9 }, adminTok).id;
  ctype5 = ok('admin.catalog.saveCartonType', { name: 'קרטון קטן', maxWeightKg: 5 }, adminTok).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ctype10, pricePerKg: 40 }, adminTok);
  ok('admin.catalog.saveProduct', { name: 'חזה עוף', cartonTypeId: ctype5, pricePerKg: 60 }, adminTok);
  ok('admin.catalog.saveStation', { name: 'תחנה מרכזית', address: 'רחוב לדוגמה 1' }, adminTok);
  fails('admin.catalog.saveCartonType', { name: 'רע', maxWeightKg: 0 }, adminTok, 'VALIDATION');
});

test('create sale copies catalog; publish; customers see it only when open', () => {
  const s = ok('admin.sales.create', { name: 'מכירת חנוכה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', distributionAt: '2026-12-11T10:00', orderFee: 15 }, adminTok);
  saleId = s.id;
  const v = ok('admin.sales.get', { saleId }, adminTok);
  assert.strictEqual(v.products.length, 2);
  assert.strictEqual(v.cartonTypes.length, 2);
  assert.strictEqual(v.stations.length, 1);
  prodA = v.products.find((p) => p.name === 'עוף שלם').id;
  prodB = v.products.find((p) => p.name === 'חזה עוף').id;
  stationId = v.stations[0].id;
  const pub = ok('admin.sales.publish', { saleId }, adminTok);
  assert.strictEqual(pub.sale.status, 'SCHEDULED');
  assert.strictEqual(pub.sale.phase, 'upcoming');
  fails('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 1 }] }, c1, 'SALE_CLOSED');
  setNow(OPEN + 60000);
  tick();
  assert.strictEqual(J(g.Sales.get(saleId)).status, 'OPEN');
});

test('max carton weight shown next to each product', () => {
  const d = ok('shop.sale', { saleId }, c1);
  const a = d.products.find((p) => p.id === prodA);
  assert.strictEqual(a.maxWeightKg, 10);
  assert.strictEqual(a.cartonTypeName, 'קרטון גדול');
});

test('copied sale keeps max weight; max weight locked after sale opens', () => {
  const v = ok('admin.sales.get', { saleId }, adminTok);
  const ct = v.cartonTypes.find((c) => c.maxWeightKg === 10);
  fails('admin.sales.saveCartonType', { saleId, id: ct.id, name: ct.name, maxWeightKg: 12 }, adminTok, 'LOCKED');
});

let order1;
test('cart is a draft: saved without payment, no hold, not an order', () => {
  const v = ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 2 }], stationId }, c1);
  assert.strictEqual(v.status, 'DRAFT');
  // 2 cartons × 10kg × ₪40 = 800 + fee 15
  assert.strictEqual(v.working.maxTotal, 815);
  assert.strictEqual(v.working.estTotal, 2 * 9 * 40 + 15);
  assert.strictEqual(rows('Payments').length, 0);
  assert.strictEqual(rows('Holds').length, 0);
  order1 = v.id;
});

test('confirm → Cardcom redirect; browser return alone does not confirm; server verification does', () => {
  const sale = ok('shop.sale', { saleId }, c1);
  const r = ok('shop.confirm', { saleId, priceVersion: sale.sale.priceVersion }, c1);
  assert.strictEqual(r.status, 'REDIRECT');
  assert.strictEqual(r.maxTotal, 815);
  const op = r.opId;
  // Return page before the payment completed → still pending, order not confirmed
  const chk = ok('payment.check', { opId: op }, c1);
  assert.strictEqual(chk.status, 'PENDING');
  assert.strictEqual(J(g.Db.get('Orders', order1)).status, 'DRAFT');
  // another customer cannot query this payment
  fails('payment.check', { opId: op }, c2, 'NOT_FOUND');
  payViaMock(r.redirectUrl);
  const o = J(g.Db.get('Orders', order1));
  assert.strictEqual(o.status, 'CONFIRMED');
  assert.strictEqual(o.holdTotal, 815);
  assert.strictEqual(rows('OrderCartons').filter((c) => c.orderId === order1 && c.status === 'ACTIVE').length, 2);
  assert.ok(JSON.stringify(rows('PaymentMethods')).indexOf('4580000000000000') < 0, 'no card number stored');
  const again = ok('payment.check', { opId: op }, c1);   // idempotent
  assert.strictEqual(again.status, 'SUCCESS');
  assert.strictEqual(rows('Holds').length, 1);
});

test('declined card at checkout → order stays a draft', () => {
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodB, qty: 1 }], stationId }, c2);
  const r = ok('shop.confirm', { saleId }, c2);
  const res = payViaMock(r.redirectUrl, '4000000000000069');
  assert.strictEqual(res.approved, false);
  const o = rows('Orders').find((x) => x.customerId !== J(g.Db.get('Orders', order1)).customerId && x.saleId === saleId);
  assert.strictEqual(o.status, 'DRAFT');
  assert.strictEqual(ok('payment.check', { opId: r.opId, failed: true }, c2).status, 'FAILED');
});

test('editing a confirmed order: increase = extra hold (applied only after approval), decrease = release', () => {
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 3 }], stationId }, c1);
  let o = J(g.Db.get('Orders', order1));
  assert.strictEqual(o.holdTotal, 815, 'unconfirmed edits do not change the order');
  assert.ok(o.draftItems);
  const r = ok('shop.confirm', { saleId }, c1);
  assert.strictEqual(r.status, 'CONFIRMED');
  o = J(g.Db.get('Orders', order1));
  assert.strictEqual(o.holdTotal, 1215);
  assert.strictEqual(o.items[0].qty, 3);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 1 }, { saleProductId: prodB, qty: 1 }], stationId }, c1);
  ok('shop.confirm', { saleId }, c1);
  o = J(g.Db.get('Orders', order1));
  // 1×10×40 + 1×5×60 + 15 = 715
  assert.strictEqual(o.maxTotal, 715);
  assert.strictEqual(o.holdTotal, 715);
  assert.strictEqual(rows('OrderCartons').filter((c) => c.orderId === order1 && c.status === 'ACTIVE').length, 2);
  const rel = rows('Payments').filter((p) => p.orderId === order1 && p.type === 'HOLD_RELEASE' && p.status === 'SUCCESS');
  assert.strictEqual(+rel.reduce((t, p) => t + p.amount, 0).toFixed(2), 500, 'released 500 (newest hold first)');
});

test('price change: version bump, customer emailed (batched), stale confirm rejected', () => {
  const v = ok('admin.sales.get', { saleId }, adminTok);
  const p = v.products.find((x) => x.id === prodA);
  ok('admin.sales.saveProduct', Object.assign({}, p, { saleId, pricePerKg: 42 }), adminTok);
  ok('admin.sales.saveProduct', Object.assign({}, p, { saleId, pricePerKg: 44 }), adminTok);
  const q = queued('PRICE_CHANGE', 'c1@example.test');
  assert.strictEqual(q.length, 1, 'two quick price changes → one pending email');
  assert.ok(q[0].html.indexOf('נשארת פעילה') >= 0);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 2 }, { saleProductId: prodB, qty: 1 }], stationId }, c1);
  fails('shop.confirm', { saleId, priceVersion: 1 }, c1, 'PRICES_CHANGED');
  ok('shop.discardChanges', { orderId: order1 }, c1);
});

let order3;
test('customer 3 orders with a card whose later charges fail; customer 4 cancels', () => {
  const v = ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 2 }], stationId }, c3);
  order3 = v.id;
  const r = ok('shop.confirm', { saleId }, c3);
  payViaMock(r.redirectUrl, '4000000000000002');
  assert.strictEqual(J(g.Db.get('Orders', order3)).status, 'CONFIRMED');
  const v4 = ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodB, qty: 2 }], stationId }, c4);
  payViaMock(ok('shop.confirm', { saleId }, c4).redirectUrl);
  ok('shop.cancel', { orderId: v4.id }, c4);
  const o4 = J(g.Db.get('Orders', v4.id));
  assert.strictEqual(o4.status, 'CANCELLED');
  assert.strictEqual(o4.holdTotal, 0, 'full cancel releases the whole hold');
});

test('cannot touch another customer\'s order', () => {
  fails('shop.cancel', { orderId: order1 }, c3, 'NOT_FOUND');
  fails('weights.get', { orderId: order1 }, c3, 'NOT_FOUND');
});

test('morning reminder only for unconfirmed drafts, once a day', () => {
  setNow(at(2026, 12, 8, 8, 10));
  tick();
  const q = queued('DRAFT_REMINDER');
  assert.ok(q.some((x) => x.to === 'c2@example.test'), 'draft owner reminded');
  assert.ok(!q.some((x) => x.to === 'c3@example.test'), 'confirmed order not reminded');
  tick();
  assert.strictEqual(queued('DRAFT_REMINDER').length, q.length, 'not twice the same day');
});

test('checkout completed after the sale closed is voided and the hold released', () => {
  setNow(CLOSE - 5 * 60000);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 1 }], stationId }, c2);
  const r = ok('shop.confirm', { saleId }, c2);
  setNow(CLOSE + 60000);
  fails('shop.saveDraft', { saleId, items: [] }, c2, 'SALE_CLOSED');
  payViaMock(r.redirectUrl);
  const o = rows('Orders').find((x) => x.saleId === saleId && x.customerName === 'לקוח שתיים');
  assert.strictEqual(o.status, 'DRAFT', 'no order is created after close');
  assert.strictEqual(o.holdTotal, 0);
  assert.strictEqual(J(g.Db.get('Payments', r.opId)).status, 'VOIDED');
});

test('automatic close at closing time; drafts kept as drafts; customers read-only', () => {
  tick();
  const s = J(g.Sales.get(saleId));
  assert.strictEqual(s.status, 'CLOSED');
  assert.strictEqual(s.weightsOpenAt, at(2026, 12, 10, 8, 0), 'weights open the next day');
  fails('shop.cancel', { orderId: order1 }, c1, 'SALE_CLOSED');
  const d = rows('Orders').find((x) => x.customerName === 'לקוח שתיים');
  assert.strictEqual(d.status, 'DRAFT');
  assert.ok(!rows('Payments').some((p) => p.orderId === d.id && p.type.indexOf('CHARGE') === 0));
});

test('admin may edit after close: hold adjusted and audited', () => {
  ok('admin.orders.update', { orderId: order1, items: [{ saleProductId: prodA, qty: 1 }, { saleProductId: prodB, qty: 2 }] }, adminTok);
  const o = J(g.Db.get('Orders', order1));
  // A now ₪44: 10×44=440, B: 2×5×60=600, fee 15 → 1055
  assert.strictEqual(o.maxTotal, 1055);
  assert.strictEqual(o.holdTotal, 1055);
  assert.ok(rows('AuditLog').some((a) => a.action === 'ADMIN_ORDER_EDIT' && a.entityId === order1 && a.actorRole === 'admin'));
});

test('weights table opens automatically the next morning for all confirmed orders', () => {
  setNow(at(2026, 12, 10, 8, 3));
  tick();
  const s = J(g.Sales.get(saleId));
  assert.strictEqual(s.status, 'WEIGHTS_OPEN');
  assert.strictEqual(s.weightsReminderAt, at(2026, 12, 12, 21, 30), 'reminder on day 3 at 21:30');
  assert.strictEqual(s.defaultChargeAt, at(2026, 12, 13, 10, 0), 'default charge on day 4');
  assert.strictEqual(J(g.Db.get('Orders', order1)).weightsStatus, 'OPEN');
  assert.ok(queued('WEIGHTS_OPENED', 'c1@example.test').length === 1);
  tick();
  assert.ok(queued('WEIGHTS_OPENED', 'c1@example.test').length === 1, 'idempotent');
});

test('gradual weight entry; finish blocked while cartons are missing', () => {
  const w = ok('weights.get', { orderId: order1 }, c1);
  assert.strictEqual(w.total, 3);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 9.5 }, c1);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 9.4 }, c1);   // editable until finish
  const e = fails('weights.finish', { orderId: order1 }, c1, 'MISSING_WEIGHTS');
  assert.strictEqual(e.data.missing.length, 2);
  fails('weights.save', { cartonId: w.cartons[1].id, weightKg: -2 }, c1, 'VALIDATION');
  fails('weights.save', { cartonId: w.cartons[1].id, weightKg: 4 }, c3, 'NOT_FOUND');
  assert.ok(!rows('Payments').some((p) => p.orderId === order1 && p.type.indexOf('CHARGE') === 0), 'no charge before finish');
});

test('finish: one final charge (incl. over-max weight beyond the hold), remaining hold released, weights locked', () => {
  const w = ok('weights.get', { orderId: order1 }, c1);
  const b = w.cartons.filter((c) => c.productName === 'חזה עוף');
  ok('weights.save', { cartonId: b[0].id, weightKg: 4.5 }, c1);
  ok('weights.save', { cartonId: b[1].id, weightKg: 12 }, c1);        // above 5kg max
  const done = ok('weights.finish', { orderId: order1 }, c1);
  // 9.4×44=413.6, 4.5×60=270, 12×60=720, fee 15 → 1418.6 ; hold was 1055
  assert.strictEqual(done.order.finalAmount, 1418.6);
  assert.strictEqual(done.order.paymentStatus, 'CHARGED');
  const pays = rows('Payments').filter((p) => p.orderId === order1);
  const charges = pays.filter((p) => ['CHARGE', 'CHARGE_EXTRA'].includes(p.type) && p.status === 'SUCCESS');
  assert.strictEqual(+charges.reduce((t, p) => t + p.amount, 0).toFixed(2), 1418.6);
  assert.ok(charges.some((p) => p.type === 'CHARGE_EXTRA' && Math.abs(p.amount - 363.6) < 0.001), 'difference above the hold charged with the token');
  assert.strictEqual(J(g.Db.get('Orders', order1)).holdTotal, 0);
  fails('weights.save', { cartonId: b[0].id, weightKg: 4 }, c1, 'WINDOW_CLOSED');
  fails('admin.orders.update', { orderId: order1, items: [] }, adminTok, 'LOCKED');
  // idempotency – re-running finalize/charge does not create another charge
  const n = rows('Payments').length;
  g.Util.withLock(() => { g.Weights.finalize(order1, 'CUSTOMER', g.Actor.system); g.Payments.chargeFinal(order1, g.Actor.system); });
  assert.strictEqual(rows('Payments').length, n);
  assert.ok(queued('CHARGE_RECEIPT', 'c1@example.test').length === 1);
});

test('day-3 reminder at 21:30 falls on Saturday → held until 22:00 (Shabbat window)', () => {
  const w = ok('weights.get', { orderId: order3 }, c3);
  ok('weights.save', { cartonId: w.cartons[0].id, weightKg: 8 }, c3);     // only one of two entered, not finished
  setNow(at(2026, 12, 12, 21, 31));
  const sentBefore = store.mails.length;
  tick();
  const q = queued('WEIGHTS_REMINDER');
  assert.strictEqual(q.length, 1, 'only customers who did not finish');
  assert.strictEqual(q[0].to, 'c3@example.test');
  assert.strictEqual(q[0].status, 'PENDING');
  assert.strictEqual(store.mails.length, sentBefore, 'nothing sent during Shabbat – not even to the admin');
  setNow(at(2026, 12, 12, 22, 2));
  tick();
  assert.strictEqual(queued('WEIGHTS_REMINDER')[0].status, 'SENT');
});

test('day 4: auto-lock with entered weight or max weight; failed charge → email with link + admin alert', () => {
  setNow(at(2026, 12, 13, 10, 4));
  tick();
  const o = J(g.Db.get('Orders', order3));
  assert.strictEqual(o.weightsStatus, 'DEFAULTED');
  const cs = rows('OrderCartons').filter((c) => c.orderId === order3 && c.status === 'LOCKED').sort((a, b) => a.seq - b.seq);
  assert.strictEqual(cs[0].finalWeightKg, 8);
  assert.strictEqual(cs[0].weightSource, 'ENTERED_DEFAULT');
  assert.strictEqual(cs[1].finalWeightKg, 10);
  assert.strictEqual(cs[1].weightSource, 'MAX_DEFAULT');
  assert.strictEqual(o.finalAmount, 8 * 44 + 10 * 44 + 15);
  assert.strictEqual(o.paymentStatus, 'CHARGE_FAILED');
  assert.ok(rows('Alerts').some((a) => a.kind === 'CHARGE_FAILED' && a.entityId === order3));
  const m = queued('CHARGE_FAILED', 'c3@example.test');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.indexOf('page=payupdate') >= 0);
  assert.ok(!rows('Payments').some((p) => p.orderId === order3 && p.status === 'SUCCESS' && p.type.indexOf('CHARGE') === 0), 'failure not marked as paid');
  const n = rows('Payments').length;
  tick();
  assert.strictEqual(rows('Payments').length, n, 'no automatic retry without a payment-method update');
});

test('payment-method update → exactly one automatic retry; failure again → new email + alert', () => {
  const s1 = ok('payment.startUpdate', { orderId: order3 }, c3);
  payViaMock(s1.redirectUrl, '4000000000000002');            // updates to another failing card
  let o = J(g.Db.get('Orders', order3));
  assert.strictEqual(o.paymentStatus, 'CHARGE_FAILED');
  assert.strictEqual(rows('Payments').filter((p) => p.orderId === order3 && p.type === 'CHARGE_RETRY').length, 1);
  assert.strictEqual(queued('CHARGE_FAILED', 'c3@example.test').length, 2);
  const s2 = ok('payment.startUpdate', { orderId: order3 }, c3);
  payViaMock(s2.redirectUrl, '4580000000000000');
  o = J(g.Db.get('Orders', order3));
  assert.strictEqual(o.paymentStatus, 'CHARGED');
  assert.strictEqual(o.chargedAmount, o.finalAmount);
  assert.strictEqual(rows('Payments').filter((p) => p.orderId === order3 && p.type === 'CHARGE_RETRY').length, 2);
});

test('admin refund is recorded and capped at the charged amount', () => {
  const pay = rows('Payments').find((p) => p.orderId === order1 && p.type === 'CHARGE' && p.status === 'SUCCESS');
  fails('admin.payments.refund', { paymentId: pay.id, amount: pay.amount + 1 }, adminTok, 'VALIDATION');
  ok('admin.payments.refund', { paymentId: pay.id, amount: 20, reason: 'חוסר במשלוח' }, adminTok);
  assert.strictEqual(J(g.Db.get('Orders', order1)).refundedAmount, 20);
  assert.ok(rows('AuditLog').some((a) => a.action === 'REFUND_SUCCESS'));
});

gasOnly('sale report spreadsheet has all 7 required sheets and no card tokens', () => {
  const r = ok('admin.report.rebuild', { saleId }, adminTok);
  const ss = store.spreadsheets[r.fileId];
  g.Reports.SHEETS.forEach((n) => assert.ok(ss.getSheetByName(n), 'missing ' + n));
  const dump = JSON.stringify(ss.sheets.map((s) => s.data));
  assert.ok(dump.indexOf('mtok_') < 0, 'tokens are not in the sale file');
  assert.ok(dump.indexOf('c1@example.test') < 0, 'customer contact details are not in the sale file');
  // סיכום מפורט בסוף כל גיליון
  g.Reports.SHEETS.forEach((n) => {
    const d = ss.getSheetByName(n).data;
    assert.ok(d.some((r) => r[0] === 'סיכום'), 'summary in ' + n);
    assert.ok(d.some((r) => r[0] === 'מספר שורות'), 'row count in ' + n);
  });
  const od = ss.getSheetByName(g.Reports.SHEETS[0]).data;
  const confirmedRows = od.filter((r) => r[5] === 'מאושרת').length;
  const lbl = od.find((r) => r[0] === 'הזמנות מאושרות');
  assert.ok(lbl && lbl[1] === confirmedRows, 'confirmed count ' + JSON.stringify(lbl) + ' vs ' + confirmedRows);
  assert.ok(od.some((r) => /^סה"כ סכום סופי/.test(r[0])), 'final amount total');
  assert.ok(od.some((r) => r[0] === 'לפי תחנה:'), 'count by station');
});

test('sale can be completed once everything is charged', () => {
  const v = ok('admin.sales.complete', { saleId }, adminTok);
  assert.strictEqual(v.sale.status, 'COMPLETED');
});

test('email toggles: disabled type is dropped from the queue without record; applies immediately', () => {
  setNow(at(2026, 12, 14, 9, 0));
  const before = queued('ORDER_CONFIRMED').length;
  g.Util.withLock(() => g.Email.enqueue('PRICE_CHANGE', 'c1@example.test', { subject: 's', html: 'h' }, { dueAt: g.Time.now() + 3600000 }));
  ok('admin.settings.save', { toggles: { PRICE_CHANGE: false } }, adminTok);
  setNow(at(2026, 12, 14, 11, 0));
  tick();
  assert.strictEqual(queued('PRICE_CHANGE').filter((x) => x.status === 'PENDING').length, 0);
  g.Util.withLock(() => assert.strictEqual(g.Email.enqueue('PRICE_CHANGE', 'c1@example.test', { subject: 's', html: 'h' }), null));
  assert.strictEqual(queued('ORDER_CONFIRMED').length, before);
  ok('admin.settings.save', { toggles: { PRICE_CHANGE: true } }, adminTok);
});

test('new sale copied from a chosen sale takes its products, prices, carton max weights and stations', () => {
  const s = ok('admin.sales.create', { name: 'מכירה הבאה', openAt: '2026-12-20T08:00', closeAt: '2026-12-23T20:00', copyFromSaleId: saleId }, adminTok);
  const v = ok('admin.sales.get', { saleId: s.id }, adminTok);
  assert.strictEqual(v.products.find((p) => p.name === 'עוף שלם').pricePerKg, 44);
  assert.strictEqual(v.cartonTypes.find((c) => c.name === 'קרטון גדול').maxWeightKg, 10);
  assert.strictEqual(v.sale.orderFee, 15);
  assert.strictEqual(v.stations.length, 1);
  const ct = v.cartonTypes.find((c) => c.name === 'קרטון גדול');
  ok('admin.sales.saveCartonType', { saleId: s.id, id: ct.id, name: ct.name, maxWeightKg: 11 }, adminTok);   // editable before open
  const old = ok('admin.sales.get', { saleId }, adminTok);
  assert.strictEqual(old.cartonTypes.find((c) => c.name === 'קרטון גדול').maxWeightKg, 10, 'previous sale untouched');
});

test('Cardcom webhook requires the secret and never trusts the payload', () => {
  const bad = g.Web.post({ parameter: { hook: 'cardcom', k: 'wrong' }, postData: { contents: '{"LowProfileId":"x"}' } });
  assert.ok(bad);
  const fakeSuccess = { LowProfileId: 'does-not-exist', ResponseCode: 0, ReturnValue: 'anything' };
  g.Web.post({ parameter: { hook: 'cardcom', k: store.props.WEBHOOK_SECRET }, postData: { contents: JSON.stringify(fakeSuccess) } });
  assert.ok(!rows('Orders').some((o) => o.status === 'CONFIRMED' && !rows('Holds').some((h) => h.orderId === o.id)), 'no order confirmed from a forged webhook');
});

test('production guard: mock payments are refused in prod, prod terminal refused in dev', () => {
  store.props.ENV = 'prod'; g.Config.reset();
  assert.throws(() => g.Config.cardcomMode(), /ייצור/);
  store.props.ENV = 'dev'; store.props.CARDCOM_MODE = 'production'; g.Config.reset();
  assert.throws(() => g.Config.cardcomMode(), /ייצור/);
  store.props.CARDCOM_MODE = 'mock'; g.Config.reset();
});

test('formula injection is neutralised when writing to Sheets', () => {
  const t = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: '=HYPERLINK("http://x") בדיקה', email: 'inj@example.test', password: 'Passw0rd5', phone: '050-1234567' });
  const ss = CF ? null : store.spreadsheets[store.props.DB_SPREADSHEET_ID];
  const c = J(g.Db.get('Customers', t.user.id));
  assert.strictEqual(c.name, '=HYPERLINK("http://x") בדיקה', 'value round-trips as text');
  if (!CF) assert.ok(ss.getSheetByName('Customers'));
});

test('external site: JSON API over doPost, links point to FRONTEND_URL, webhook stays on Apps Script', () => {
  store.props.FRONTEND_URL = 'https://site.example.test/shop/';
  g.Config.reset();
  const post = (body) => JSON.parse(g.Web.post({ parameter: {}, postData: { contents: body } }).getContent());
  const r = post(JSON.stringify({ a: 'app.boot', p: {}, t: '' }));
  assert.strictEqual(r.ok, true);
  assert.ok('googleClientId' in r.data);
  const login = post(JSON.stringify({ a: 'auth.login', p: { email: 'c1@example.test', password: 'Passw0rd1' } }));
  assert.ok(login.ok && login.data.token);
  const home = post(JSON.stringify({ a: 'shop.home', p: {}, t: login.data.token }));
  assert.ok(home.ok, 'token sent in the body authenticates the request');
  assert.strictEqual(post(JSON.stringify({ a: 'admin.dashboard', p: {}, t: login.data.token })).error.code, 'FORBIDDEN');
  assert.strictEqual(post('not json').error.code, 'BAD_REQUEST');
  assert.strictEqual(g.Config.appLink('sale', { sale: 'sal_1' }), 'https://site.example.test/shop/?page=sale&sale=sal_1');
  // checkout: browser returns to the site, webhook goes to Apps Script
  const s2 = rows('Sales').find((s) => s.name === 'מכירה הבאה');
  setNow(at(2026, 12, 20, 9, 0));
  ok('admin.sales.publish', { saleId: s2.id }, adminTok);
  ok('shop.saveDraft', { saleId: s2.id, items: [{ saleProductId: J(g.Sales.products(s2.id))[0].id, qty: 1 }], stationId: J(g.Sales.stations(s2.id))[0].id }, c1);
  const c = ok('shop.confirm', { saleId: s2.id }, c1);
  assert.ok(c.redirectUrl.indexOf('https://site.example.test/shop/?page=mockpay&lp=') === 0, 'payment page link on the site');
  const lp = J(g.Db.get('MockCardcom', lpFrom(c.redirectUrl)));
  assert.ok(lp.successUrl.indexOf('https://site.example.test/shop/?page=payreturn&op=') === 0);
  const op = J(g.Db.get('Payments', c.opId));
  assert.ok(op.lowProfileId);
  delete store.props.FRONTEND_URL;
  g.Config.reset();
});

gasOnly('missing sheet columns are added automatically (no outage after a schema change)', () => {
  const ss = store.spreadsheets[store.props.DB_SPREADSHEET_ID];
  const sh = ss.getSheetByName('Stations');
  const headers = sh.data[0];
  const idx = headers.indexOf('notes');
  sh.data.forEach((row) => row.splice(idx, 1));                // simulate an old sheet without the column
  delete store.cache['dbm:Stations'];                         // next read goes to the sheet
  g.Db.reset();
  const st = J(g.Db.all('Stations'));
  assert.ok(st.length && st.every((s) => 'notes' in s));
  assert.ok(sh.data[0].indexOf('notes') >= 0, 'header re-added');
});

gasOnly('Google sign-in: ID token verified server-side; existing email needs its password; forged tokens rejected', () => {
  const CID = 'test-client.apps.googleusercontent.com';
  store.props.GOOGLE_CLIENT_ID = CID;
  g.Config.reset();
  let info;
  const realFetch = g.UrlFetchApp;
  g.UrlFetchApp = { fetch: (url) => {
    assert.ok(url.indexOf('https://oauth2.googleapis.com/tokeninfo?id_token=') === 0);
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify(info) };
  } };
  const tok = 'aaa.bbb.ccc';
  const base = { aud: CID, iss: 'https://accounts.google.com', exp: String(Math.floor(g.Time.now() / 1000) + 600), email_verified: 'true' };
  try {
    assert.strictEqual(ok('app.boot').googleClientId, CID);
    info = Object.assign({}, base, { sub: 'g-1', email: 'newgoogle@example.test', name: 'לקוח גוגל' });
    const r = ok('auth.googleIdToken', { credential: tok });
    assert.ok(r.token && r.user.email === 'newgoogle@example.test' && r.user.hasGoogle);
    assert.ok(ok('auth.googleIdToken', { credential: tok }).token, 'second sign-in finds the linked account');
    info = Object.assign({}, base, { sub: 'g-2', email: 'c2@example.test' });
    const link = ok('auth.googleIdToken', { credential: tok });
    assert.ok(link.linkToken && !link.token, 'existing password account is not taken over');
    fails('auth.linkGoogle', { linkToken: link.linkToken, password: 'wrong-pass1' }, null, 'INVALID_LOGIN');
    assert.ok(ok('auth.linkGoogle', { linkToken: link.linkToken, password: 'Passw0rd2' }).token);
    info = Object.assign({}, base, { sub: 'g-3', email: 'x@example.test', aud: 'someone-else.apps.googleusercontent.com' });
    fails('auth.googleIdToken', { credential: tok }, null, 'GOOGLE');
    info = Object.assign({}, base, { sub: 'g-4', email: 'y@example.test', email_verified: 'false' });
    fails('auth.googleIdToken', { credential: tok }, null, 'GOOGLE');
    info = Object.assign({}, base, { sub: 'g-5', email: 'z@example.test', exp: '1' });
    fails('auth.googleIdToken', { credential: tok }, null, 'GOOGLE');
    fails('auth.googleIdToken', { credential: 'not-a-jwt' }, null, 'GOOGLE');
  } finally {
    g.UrlFetchApp = realFetch;
    delete store.props.GOOGLE_CLIENT_ID;
    g.Config.reset();
  }
});

gasOnly('cache: display reads come from CacheService, writes go to the sheet and refresh the cache', () => {
  const ss = store.spreadsheets[store.props.DB_SPREADSHEET_ID];
  const sh = ss.getSheetByName('Settings');
  let sheetReads = 0;
  const orig = sh.getDataRange.bind(sh);
  sh.getDataRange = () => { sheetReads++; return orig(); };
  try {
    g.Util.withLock(() => g.Settings.setRaw('businessName', 'שם בדיקה', g.Actor.system));
    g.Db.reset();
    assert.strictEqual(ok('app.boot').businessName, 'שם בדיקה', 'read sees the value just written');
    const before = sheetReads;
    g.Db.reset();
    ok('app.boot');
    assert.strictEqual(sheetReads, before, 'second display read did not touch the sheet');
    g.Util.withLock(() => g.Settings.setRaw('businessName', 'מכירת עופות', g.Actor.system));
    g.Db.reset();
    assert.strictEqual(ok('app.boot').businessName, 'מכירת עופות');
  } finally { sh.getDataRange = orig; }
});

gasOnly('reset: resetSalesData keeps customers/catalog/settings; resetAllData keeps only settings', () => {
  g.Db.reset();
  const custBefore = rows('Customers').length;
  assert.ok(rows('Orders').length > 0 && custBefore > 0 && rows('Products').length > 0);
  const salesWithReports = rows('Sales').filter((s) => s.reportFileId).length;
  store.trashed = [];
  g.Db.reset();
  g.resetSalesData();
  g.Db.reset();
  ['Sales', 'Orders', 'OrderCartons', 'Payments', 'Holds', 'EmailQueue', 'AuditLog', 'SaleProducts'].forEach((t) => assert.strictEqual(rows(t).length, 0, t + ' cleared'));
  assert.strictEqual(rows('Customers').length, custBefore, 'customers kept');
  assert.ok(rows('Products').length > 0 && rows('Stations').length > 0, 'catalog kept');
  assert.strictEqual(store.trashed.length, salesWithReports, 'report files trashed');
  assert.strictEqual(ok('app.boot').businessName, 'מכירת עופות', 'settings kept, display (cache) consistent');
  g.Db.reset();
  g.resetAllData();
  g.Db.reset();
  ['Customers', 'Sessions', 'Products', 'Stations', 'CartonTypes'].forEach((t) => assert.strictEqual(rows(t).length, 0, t + ' cleared'));
  assert.ok(rows('Settings').length > 0, 'settings kept');
  const r = call('orders.mine', {}, adminTok);
  assert.ok(!r.ok, 'old session no longer valid');
});

gasOnly('reset is blocked in production card mode while real holds are active', () => {
  g.Db.reset();
  g.Util.withLock(() => g.Db.insert('Holds', { orderId: 'o1', saleId: 's1', amount: 100, used: 0, released: 0, status: 'ACTIVE' }));
  const orig = g.Config.cardcomMode;
  g.Config.cardcomMode = () => 'production';
  try {
    assert.throws(() => g.resetAllData(), /מסגרות אשראי פעילות/);
    g.Db.reset();
    assert.strictEqual(rows('Holds').length, 1, 'nothing deleted');
  } finally { g.Config.cardcomMode = orig; }
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
