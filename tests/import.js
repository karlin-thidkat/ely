'use strict';
/**
 * ייבוא תשלומים מנדרים פלוס (הדבקה מהאקסל): רישום, עדכון ההזמנות, דילוג על כפולים.
 *   node tests/import.js            (Apps Script)
 *   RUNTIME=cf node tests/import.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → מרבי לקרטון אחד 415.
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
let admin, saleId, prod, station;
const cust = {}, ord = {};
const ref = (k) => g.Payments.orderRef(g.Db.get('Orders', ord[k].id));
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const payReqs = (id) => rows('EmailQueue').filter((r) => r.type === 'PAYMENT_REQUEST' && r.dedupeKey.indexOf('payreq:' + id) === 0);
const imp = (list, dryRun) => ok('admin.payments.import', { rows: list, dryRun: !!dryRun }, admin);
function weigh(k, kg) {
  ok('weights.get', { orderId: ord[k].id }, cust[k]).cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: kg }, cust[k]));
  return ok('weights.finish', { orderId: ord[k].id }, cust[k]).order;
}
let list;

console.log('Running payments-import tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: nothing recorded; two orders already weighed and got a full-amount request', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ['pre', 'twice', 'light', 'heavy', 'none'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
  });
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  Object.keys(cust).forEach((k) => { ok('shop.saveDraft', { saleId, items: items(prod, 1), stationId: station }, cust[k]); ord[k] = ok('shop.confirm', { saleId }, cust[k]).order; });
  assert.strictEqual(ord.pre.due, 415);
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  ['light', 'heavy'].forEach((k) => { weigh(k, k === 'light' ? 9 : 12); ok('admin.payments.requestPayment', { orderId: ord[k].id }, admin); });
  assert.strictEqual(order('light').paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(payReqs(ord.heavy.id).length, 1);
  list = [
    { ref: ref('pre'), payer: 'משלם א', confirmation: '1001', amount: '415' },
    { ref: ref('twice'), payer: 'משלם ב', confirmation: '1002', amount: '₪415.00' },
    { ref: ref('twice'), payer: 'משלם ב', confirmation: '1003', amount: '415' },
    { ref: ref('light'), payer: 'משלם ג', confirmation: '1004', amount: '415' },
    { ref: ref('heavy'), payer: 'משלם ד', confirmation: '1005', amount: '415' },
    { ref: 'ZZZZ9999', payer: 'לא ידוע', confirmation: '1006', amount: '100' },
    { ref: ref('none'), payer: 'בלי אישור', confirmation: '', amount: '415' }
  ];
});

test('preview changes nothing and explains every order', () => {
  const r = imp(list, true);
  assert.strictEqual(r.recorded, 5);
  assert.strictEqual(r.errors, 2);
  assert.strictEqual(rows('Payments').filter((p) => p.status === 'SUCCESS').length, 0);
  const res = (k) => r.orders.find((o) => o.orderId === ord[k].id).result;
  assert.strictEqual(res('pre'), 'שולם מראש');
  assert.ok(/זיכוי/.test(res('twice')), res('twice'));
  assert.ok(/40/.test(res('light')) && /זיכוי/.test(res('light')), res('light'));
  assert.ok(/הפרש/.test(res('heavy')) && /80/.test(res('heavy')), res('heavy'));
});

test('import records the payments and updates every order once', () => {
  const r = imp(list);
  assert.strictEqual(r.recorded, 5);
  assert.strictEqual(order('pre').paymentStatus, 'PREPAID');
  assert.strictEqual(order('twice').chargedAmount, 830);
  assert.strictEqual(order('light').paymentStatus, 'CHARGED');
  assert.strictEqual(order('light').creditEarned, 40);
  assert.ok(rows('EmailQueue').some((m) => m.type === 'CREDIT_EARNED'), 'light gets a credit email');
  const h = order('heavy');
  assert.strictEqual(h.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(g.Payments.dueOf(h), 80);
  const m = payReqs(ord.heavy.id);
  assert.strictEqual(m.length, 2, 'a new request for the difference only');
  assert.ok(/הפרש משקל לתשלום/.test(m[1].subject) && /80/.test(m[1].subject), m[1].subject);
  assert.strictEqual(order('none').paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(ok('admin.sales.get', { saleId }, admin).counts.noPrepay, 1);
});

test('importing the same list again records nothing', () => {
  const before = rows('Payments').length, mails = rows('EmailQueue').length;
  const r = imp(list);
  assert.strictEqual(r.recorded, 0);
  assert.strictEqual(r.duplicates, 5);
  assert.strictEqual(rows('Payments').length, before);
  assert.strictEqual(rows('EmailQueue').length, mails);
});

test('a payment already recorded by the Nedarim webhook is skipped by its confirmation number', () => {
  g.Db.insert('Payments', { id: 'ndr_T77', orderId: ord.none.id, customerId: order('none').customerId, saleId, type: 'CHARGE', amount: 415, status: 'SUCCESS',
    transactionId: 'T77', payload: { auto: true, confirmation: '2001' }, actorId: 'nedarim' });
  const r = imp([{ ref: ref('none'), confirmation: '2001', amount: '415' }]);
  assert.strictEqual(r.duplicates, 1);
  fails('admin.payments.import', { rows: list }, cust.pre, 'FORBIDDEN');
});

// מפענח ההדבקה מהממשק (App.html, בין הסימונים <paste-parser>) – רץ כאן כמו בדפדפן.
const uiSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'ui', 'App.html'), 'utf8');
const block = /\/\/ <paste-parser>[^\n]*\n([\s\S]*?)\/\/ <\/paste-parser>/.exec(uiSrc);
const parse = block && new Function(block[1] + '; return parsePaymentsPaste;')();
const T = (cells) => cells.join('\t');
const HDR = T(['תאריך', 'תורם', 'ת"ז', 'כתובת', 'טלפון', 'מייל', 'קטגוריה', 'עבור', 'תשלומים', '4 ספרות', 'מותג', 'חברה סולקת', 'שם מסוף', 'מספר מסוף', 'סכום', 'מטבע', 'מספר אישור', 'סטטוס', 'מספר עסקה']);
const tx = (payer, avour, amount, conf, status) => T(['15/12/2026 10:00', payer, '', '', '', '', 'מכירת עופות', avour, '1', '0000', 'ויזה', 'קארדקום', '', '', amount, '₪', conf, status, '900' + conf]);

test('paste parser: the old «תשלומים שהתקבלו» sheet still works, with and without headers', () => {
  assert.ok(parse, 'paste-parser block found in App.html');
  const a = parse([T(['מפתח הזמנה', 'שם המשלם', 'מספר אישור', 'סכום ששולם']), T(['ABCD1234', 'משלם', '0017', '₪415.00']), ''].join('\r\n'));
  assert.deepStrictEqual(J(a), [{ line: 2, ref: 'ABCD1234', payer: 'משלם', confirmation: '0017', amount: '₪415.00' }]);
  const b = parse(T(['ABCD1234', 'משלם', '0017', '415']));
  assert.strictEqual(b.length, 1); assert.strictEqual(b[0].ref, 'ABCD1234');
  assert.deepStrictEqual(parse('  \n\t\n'), []);
});

test('paste parser: the Nedarim transactions report (title and total rows above the header)', () => {
  const text = ['1/11/2026 - 16/12/2026 • תוצאות מסוננות • הופק בתאריך 16.12.2026', T(['סה"כ', '6 עסקאות', '', '1,234.00', '₪']), HDR,
    tx('משלם א', 'הזמנה abcd1234', '1,080.50', '0012345', 'אושר'),
    tx('"משפחת\nבדיקה"', 'קופה EF56AB78', '93.00', '0099', 'אושר'),
    tx('משלם ג', 'הזמנה 0FC2F721', '415.00', '', 'נדחה'),
    tx('משלם ד', 'תרומה כללית', '50.00', '0777', 'אושר')].join('\n');
  const r = J(parse(text));
  assert.strictEqual(r.length, 4);
  assert.deepStrictEqual(r[0], { line: 4, ref: 'ABCD1234', payer: 'משלם א', confirmation: '0012345', amount: '1,080.50' });
  assert.strictEqual(r[1].payer, 'משפחת בדיקה', 'a quoted multi-line cell stays in its row');
  assert.strictEqual(r[1].line, 5); assert.ok(/קופה/.test(r[1].skip), r[1].skip);
  assert.ok(/נדחה/.test(r[2].skip), r[2].skip);
  assert.ok(/עבור/.test(r[3].skip), r[3].skip);
  assert.strictEqual(r[3].line, 7, "rows are numbered as in Excel: a multi-line cell is one row");
});

test('import from the Nedarim report: records orders only, skips POS / declined / other rows with a reason', () => {
  const text = ['תוצאות מסוננות', T(['סה"כ', '5 עסקאות']), HDR,
    tx('משלם ד', 'הזמנה ' + ref('heavy'), '80.00', '0012345', 'אושר'),
    tx('משלם ה', 'קופה EF56AB78', '93.00', '0099', 'אושר'),
    tx('משלם ו', 'הזמנה ' + ref('pre'), '415.00', '0013', 'נדחה'),
    tx('משלם ז', 'תרומה כללית', '50.00', '0777', 'אושר'),
    tx('משלם ח', 'הזמנה ZZZZ9999', '10.00', '0555', 'אושר')].join('\n');
  const r = imp(parse(text), true);
  assert.strictEqual(r.recorded, 1);
  assert.strictEqual(r.skipped, 3);
  assert.strictEqual(r.errors, 1);
  assert.deepStrictEqual(r.rows.map((x) => x.line), [4, 5, 6, 7, 8]);
  assert.strictEqual(r.orders.length, 1); assert.strictEqual(r.orders[0].orderId, ord.heavy.id);
  assert.ok(/שולם במלואו/.test(r.orders[0].result), r.orders[0].result);
  assert.strictEqual(r.rows.find((x) => x.line === 8).result, 'הזמנה לא נמצאה');
  const done = imp(parse(text));
  assert.strictEqual(done.recorded, 1);
  assert.strictEqual(order('heavy').paymentStatus, 'CHARGED');
  assert.strictEqual(rows('Payments').filter((p) => p.transactionId === '0099' || p.transactionId === '0777').length, 0);
});

test('installments: «1/2» records the whole transaction; a payment recorded before as one installment is completed; later installments are skipped', () => {
  const itx = (avour, inst, amount, conf) => tx('משלם', avour, amount, conf, 'אושר').split('\t').map((c, i) => (i === 8 ? inst : c)).join('\t');
  const P = J(parse([HDR, itx('הזמנה AAAA1111', '1/2', '718.75', '7001'), itx('הזמנה AAAA1111', '2/2', '718.75', '7001'), itx('הזמנה AAAA1111', '1', '10', '7002'), itx('הזמנה AAAA1111', '46054', '10', '7003')].join('\n')));
  assert.strictEqual(P[0].installments, 2); assert.ok(!P[0].skip);
  assert.ok(P[1].later && /2 מתוך 2/.test(P[1].skip)); assert.ok(!P[2].skip && !P[2].installments); assert.ok(/לא ברור/.test(P[3].skip));
  const o = order('heavy');
  rows('Payments').filter((p) => p.orderId === o.id).forEach((p) => g.Db.update('Payments', p.id, { status: 'VOIDED' }));
  g.Db.update('Orders', o.id, { finalAmount: 500, paymentStatus: 'AWAITING_PAYMENT', creditApplied: 0, creditEarned: 0 });
  // הבאג: רק התשלום הראשון נרשם
  assert.strictEqual(imp(parse([HDR, itx('הזמנה ' + ref('heavy'), '1', '166.67', '07100')].join('\n'))).recorded, 1);
  assert.strictEqual(g.Payments.dueOf(g.Db.get('Orders', o.id)), 333.33);
  const text = [HDR, itx('הזמנה ' + ref('heavy'), '1/3', '166.67', '7100')].join('\n');
  const dry = imp(parse(text), true);
  assert.strictEqual(dry.fixed, 1); assert.strictEqual(dry.rows[0].amount, 500, 'agorot rounding follows the balance'); assert.ok(/במלואו/.test(dry.orders[0].result));
  assert.strictEqual(g.Payments.dueOf(g.Db.get('Orders', o.id)), 333.33, 'the preview changes nothing');
  imp(parse(text));
  assert.strictEqual(order('heavy').paymentStatus, 'CHARGED'); assert.strictEqual(g.Payments.dueOf(g.Db.get('Orders', o.id)), 0);
  const live = rows('Payments').filter((p) => p.orderId === o.id && p.status === 'SUCCESS');
  assert.strictEqual(live.length, 1); assert.strictEqual(live[0].amount, 500);
  const again = imp(parse(text)); assert.strictEqual(again.recorded, 0); assert.strictEqual(again.duplicates, 1);
  // עסקה חדשה בתשלומים נרשמת במלואה מיד
  g.Db.update('Payments', live[0].id, { status: 'VOIDED' }); g.Db.update('Orders', o.id, { paymentStatus: 'AWAITING_PAYMENT', chargedAmount: 0 });
  const fresh = imp(parse([HDR, itx('הזמנה ' + ref('heavy'), '1/2', '250', '7200')].join('\n')));
  assert.strictEqual(fresh.fixed, 0); assert.strictEqual(fresh.rows[0].amount, 500); assert.strictEqual(order('heavy').paymentStatus, 'CHARGED');
  // אותו מספר אישור בהזמנה של לקוח אחר – לא מדלגים בשקט
  const col = imp([{ ref: ref('pre'), confirmation: '7200', amount: '30' }], true);
  assert.strictEqual(col.errors, 1); assert.ok(/הזמנה אחרת/.test(col.rows[0].result));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
