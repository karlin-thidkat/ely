'use strict';
/**
 * אישור תשלום אוטומטי מנדרים פלוס (Webhook חתום), נעילת כפתור התשלום אחרי לחיצה,
 * ו«אחרי תשלום – רק הוספה».
 *   node tests/nedarim.js            (Apps Script)
 *   RUNTIME=cf node tests/nedarim.js (Cloudflare)
 * כל הנתונים סינתטיים. מפתח החתימה כאן הוא ערך בדיקה בלבד.
 *
 * מחירים: קרטון עד 10 ק"ג × 40 ₪ = 400 ₪ במשקל מרבי; דמי הזמנה 15 ₪.
 */
const assert = require('assert');
const crypto = require('crypto');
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
const SECRET = 'test-webhook-secret';
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/', NEDARIM_WEBHOOK_SECRET: SECRET } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const alerts = (kind) => rows('Alerts').filter((a) => a.kind === kind);
const params = (url) => Object.fromEntries(new URL(url).searchParams.entries());
const items = (pid, qty) => [{ saleProductId: pid, qty }];

/** שולח עדכון עסקה כמו נדרים פלוס: POST ל-?hook=nedarim, חתום ב-HMAC על ts + "." + גוף גולמי. */
function hook(fields, opt) {
  opt = opt || {};
  const body = JSON.stringify(Object.assign({ Currency: '1', Confirmation: '0012345', LastNum: '1234', ClientName: 'לקוח אחד', MosadNumber: '7000000' }, fields));
  const ts = opt.noTs ? '' : String(opt.ts || Math.floor(g.Time.now() / 1000));
  const sig = 'v1=' + crypto.createHmac('sha256', opt.secret || SECRET).update(ts + '.' + body).digest('hex');
  const out = g.Web.post({ parameter: { hook: 'nedarim', nts: ts, nsig: opt.sig || sig, nip: '18.196.146.117', nhdr: 'content-type,x-nedarim-timestamp' }, postData: { contents: body } });
  g.Db.reset();
  return JSON.parse(out.getContent());
}

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c2, saleId, prod, station, o1, ref1, o2, ref2;
const view = (tok) => ok('shop.sale', { saleId }, tok).order;

console.log('Running Nedarim webhook tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup + pay link carries the order number locked in the notes and returns to the site', () => {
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
  const o = ok('shop.confirm', { saleId }, c1).order;
  o1 = o.id; ref1 = o.orderRef;
  const q = params(o.payUrl);
  assert.strictEqual(q.Amount, '815');
  assert.strictEqual(q.Avour, 'הזמנה ' + ref1);
  assert.strictEqual(q.AvourLock, '1');
  assert.ok(q.Redirect.startsWith('https://shop.example.test/') && q.Redirect.includes('page=sale') && q.Redirect.includes(saleId));
});

test('pay button: after a click the order shows «payment being checked» (30 minutes, or until the amount changes)', () => {
  assert.strictEqual(view(c1).payPending, false);
  ok('shop.payStarted', { orderId: o1 }, c1);
  assert.strictEqual(view(c1).payPending, true);
  fails('shop.payStarted', { orderId: o1 }, c2, 'NOT_FOUND');
  setNow(at(2026, 12, 6, 8, 40));
  assert.strictEqual(view(c1).payPending, false, 'expires after 30 minutes');
  ok('shop.payStarted', { orderId: o1 }, c1);
  assert.strictEqual(view(c1).payPending, true);
});

test('webhook: forged / stale / unsigned updates are rejected and nothing is recorded', () => {
  assert.strictEqual(hook({ TransactionId: '900', Amount: '815', Comments: 'הזמנה ' + ref1 }, { secret: 'wrong' }).reason, 'SIGNATURE');
  assert.strictEqual(hook({ TransactionId: '901', Amount: '815', Comments: 'הזמנה ' + ref1 }, { ts: Math.floor(g.Time.now() / 1000) - 3600 }).reason, 'SIGNATURE');
  assert.strictEqual(hook({ TransactionId: '902', Amount: '815', Comments: 'הזמנה ' + ref1 }, { sig: 'v1=' + '0'.repeat(64) }).reason, 'SIGNATURE');
  assert.strictEqual(rows('Payments').length, 0);
  assert.ok(alerts('NEDARIM_WEBHOOK').length >= 1, 'admin is alerted');
});

test('webhook rejection alerts say why and keep technical details (no secrets); millisecond timestamps are understood', () => {
  const n0 = alerts('NEDARIM_WEBHOOK').length;
  assert.strictEqual(hook({ TransactionId: '903', Amount: '815', Comments: 'הזמנה ' + ref1 }, { noTs: true }).reason, 'SIGNATURE');
  const list = alerts('NEDARIM_WEBHOOK');
  assert.strictEqual(list.length, n0 + 1);
  const a = list.filter((x) => /חסרה חותמת זמן/.test(x.message))[0];
  assert.ok(a, 'unsigned request is explained');
  const d = typeof a.details === 'string' ? JSON.parse(a.details) : a.details;
  assert.strictEqual(d.ip, '18.196.146.117');
  assert.ok(/TransactionId/.test(d.bodyKeys) && d.bodyLength > 0);
  assert.ok(!JSON.stringify(d).includes(SECRET), 'secret never stored');
  // אלפיות שנייה: חותמת הזמן מתקבלת, ולכן הדחייה היא בגלל החתימה בלבד
  hook({ TransactionId: '904', Amount: '815', Comments: 'הזמנה ' + ref1 }, { ts: g.Time.now(), secret: 'wrong' });
  assert.ok(alerts('NEDARIM_WEBHOOK').some((x) => /חתימה לא תואמת/.test(x.message)));
  assert.strictEqual(rows('Payments').length, 0);
});

test('webhook: a valid payment is recorded automatically → «paid in advance», pay button gone, shown on the site', () => {
  const r = hook({ TransactionId: '1001', Amount: '815', Comments: 'הזמנה ' + ref1 });
  assert.strictEqual(r.matched, true);
  const o = view(c1);
  assert.strictEqual(o.paymentStatus, 'PREPAID');
  assert.strictEqual(o.payUrl, '');
  assert.strictEqual(o.payPending, false);
  assert.strictEqual(o.paid.length, 1); assert.strictEqual(o.paid[0].amount, 815);
  const p = rows('Payments').find((x) => x.id === 'ndr_1001');
  assert.strictEqual(p.transactionId, '1001'); assert.strictEqual(p.status, 'SUCCESS');
  assert.strictEqual(hook({ TransactionId: '1001', Amount: '815', Comments: 'הזמנה ' + ref1 }).duplicate, true, 'same update twice is ignored');
  assert.strictEqual(rows('Payments').filter((x) => x.orderId === o1).length, 1);
});

test('after payment the customer can only add: reducing or cancelling is blocked (admin still can)', () => {
  assert.strictEqual(view(c1).paidLock, true);
  const e = fails('shop.saveDraft', { saleId, items: items(prod, 1), stationId: station }, c1, 'PAID_LOCKED');
  assert.ok(/רק להוסיף/.test(e.message));
  fails('shop.cancel', { orderId: o1 }, c1, 'PAID_LOCKED');
  ok('shop.saveDraft', { saleId, items: items(prod, 3), stationId: station }, c1);
  const o = ok('shop.confirm', { saleId }, c1).order;
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(o.due, 400);
  hook({ TransactionId: '1002', Amount: '400', Comments: 'הזמנה ' + ref1 });
  assert.strictEqual(view(c1).paymentStatus, 'PREPAID');
  assert.strictEqual(view(c1).paid.length, 2);
});

test('paying twice: the extra is kept (credit after weighing) and the admin is alerted', () => {
  const r = hook({ TransactionId: '1003', Amount: '400', Comments: 'הזמנה ' + ref1 });
  assert.strictEqual(r.matched, true);
  assert.strictEqual(view(c1).paymentStatus, 'PREPAID');
  assert.strictEqual(alerts('NEDARIM_OVERPAID').length, 1);
});

test('unknown order / temporary transaction / no order number → alert only, no payment', () => {
  const before = rows('Payments').length;
  assert.strictEqual(hook({ TransactionId: '2001', Amount: '50', Comments: 'תרומה' }).matched, false);
  assert.strictEqual(hook({ TransactionId: '2002', Amount: '50', Comments: 'הזמנה ZZZZZZZZ' }).matched, false);
  assert.strictEqual(hook({ TransactionId: '2003', Amount: '50', Comments: 'הזמנה ' + ref1, Confirmation: '' }).ignored, 'temporary');
  assert.strictEqual(hook({ Status: 'Error', Message: 'סירוב', Amount: '50' }).ignored, 'decline');
  assert.strictEqual(rows('Payments').length, before);
  assert.strictEqual(alerts('NEDARIM_UNMATCHED').length, 3);
});

test('payment for a cancelled order goes to the customer\'s credit', () => {
  ok('shop.saveDraft', { saleId, items: items(prod, 1), stationId: station }, c2);
  const o = ok('shop.confirm', { saleId }, c2).order;
  o2 = o.id; ref2 = o.orderRef;
  ok('shop.cancel', { orderId: o2 }, c2);   // not paid yet → allowed
  hook({ TransactionId: '3001', Amount: '415', Comments: 'הזמנה ' + ref2 });
  assert.strictEqual(ok('shop.home', {}, c2).creditBalance, 415);
});

test('weighing: overpayment (including the double payment) becomes credit; a later extra payment adds to it', () => {
  setNow(at(2026, 12, 10, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o1 }, c1);
  w.cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: 9 }, c1));
  const done = ok('weights.finish', { orderId: o1 }, c1).order;
  assert.strictEqual(done.finalAmount, 27 * 40 + 15);   // 1095
  assert.strictEqual(done.paymentStatus, 'CHARGED');
  assert.strictEqual(ok('shop.home', {}, c1).creditBalance, 815 + 400 + 400 - 1095);   // 520
  hook({ TransactionId: '1004', Amount: '100', Comments: 'הזמנה ' + ref1 });
  assert.strictEqual(ok('shop.home', {}, c1).creditBalance, 620);
  assert.strictEqual(rows('EmailQueue').filter((m) => m.type === 'CREDIT_EARNED').length, 2);
  assert.strictEqual(view(c1).paid.length, 4);
});

test('admin can still cancel a paid order; the whole payment goes to credit', () => {
  // a new sale, paid via webhook, cancelled by the admin
  const s = ok('admin.sales.create', { name: 'מכירה 2', openAt: '2026-12-13T08:00', closeAt: '2026-12-16T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId: s }, admin);
  ok('admin.sales.publish', { saleId: s }, admin);
  setNow(at(2026, 12, 13, 8, 1)); tick();
  ok('shop.saveDraft', { saleId: s, items: items(v.products[0].id, 3), stationId: v.stations[0].id }, c2);
  const o = ok('shop.confirm', { saleId: s }, c2).order;   // 1215 − 415 credit = 800
  assert.strictEqual(o.due, 800);
  hook({ TransactionId: '4001', Amount: '800', Comments: 'הזמנה ' + o.orderRef });
  fails('shop.cancel', { orderId: o.id }, c2, 'PAID_LOCKED');
  ok('admin.orders.cancel', { orderId: o.id }, admin);
  assert.strictEqual(ok('shop.home', {}, c2).creditBalance, 1215);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
