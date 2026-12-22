'use strict';
/**
 * תשלום שסומן «שולם» ידנית ואחר כך יובא שוב מקובץ נדרים: הגנה בייבוא + כלי ביטול הכפילויות.
 *   node tests/dupimport.js            (Apps Script)
 *   RUNTIME=cf node tests/dupimport.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → מרבי 415; משקל בפועל 9 ק"ג → 375.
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
const SECRET = 'test-webhook-secret';
const crypto = require('crypto');
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/', NEDARIM_WEBHOOK_SECRET: SECRET } });
/** עדכון עסקה חתום, כמו שנדרים פלוס שולחת (ראו tests/nedarim.js). */
function hook(fields) {
  const body = JSON.stringify(Object.assign({ Currency: '1', LastNum: '1234', ClientName: 'לקוח', MosadNumber: '7000000' }, fields));
  const ts = String(Math.floor(g.Time.now() / 1000));
  const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(ts + '.' + body).digest('hex');
  const out = g.Web.post({ parameter: { hook: 'nedarim', nts: ts, nsig: sig, nip: '18.196.146.117', nhdr: 'content-type' }, postData: { contents: body } });
  g.Db.reset();
  return JSON.parse(out.getContent());
}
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
const items = (pid, qty) => [{ saleProductId: pid, qty }];

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, prod, station;
const cust = {}, ord = {};
const ref = (k) => g.Payments.orderRef(g.Db.get('Orders', ord[k].id));
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const balance = (k) => g.Payments.creditBalance(order(k).customerId);
const pays = (k) => rows('Payments').filter((p) => p.orderId === ord[k].id && p.type === 'CHARGE');
const imp = (list, dryRun, force) => ok('admin.payments.import', { rows: list, dryRun: !!dryRun, force: force || [] }, admin);
const scan = () => ok('admin.payments.voidDupImports', { saleId, dryRun: true }, admin);
function weigh(k, kg) {
  ok('weights.get', { orderId: ord[k].id }, cust[k]).cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: kg }, cust[k]));
  return ok('weights.finish', { orderId: ord[k].id }, cust[k]).order;
}

console.log('Running duplicate-import tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: orders paid in advance, marked «paid» by hand (a, b without confirmation, c with one), then weighed', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ['a', 'b', 'c', 'd', 'e', 'f'].forEach((k, i) => {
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
  ok('admin.payments.markPaid', { orderId: ord.a.id, amount: 415 }, admin);
  ok('admin.payments.markPaid', { orderId: ord.b.id, amount: 415, reference: '' }, admin);
  ok('admin.payments.markPaid', { orderId: ord.c.id, amount: 415, reference: '6001.0' }, admin);
  assert.strictEqual(order('a').paymentStatus, 'PREPAID');
  assert.strictEqual(pays('c')[0].payload.confirmation, '6001', 'the confirmation number is saved, without the Excel ".0"');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  ['a', 'b', 'c'].forEach((k) => weigh(k, 9));
  ['a', 'b', 'c'].forEach((k) => { assert.strictEqual(order(k).paymentStatus, 'CHARGED'); assert.strictEqual(order(k).creditEarned, 40); });
});

test('mark paid refuses a confirmation number that is already recorded', () => {
  fails('admin.payments.markPaid', { orderId: ord.d.id, amount: 415, reference: '6001' }, admin, 'DUPLICATE');
});

test('import: an order with a hand-marked payment without confirmation is «possibly recorded» and is not recorded', () => {
  const list = [
    { ref: ref('a'), confirmation: '5001', amount: '415' },
    { ref: ref('b'), confirmation: '5002', amount: '415' },
    { ref: ref('c'), confirmation: '6001', amount: '415' }
  ];
  const before = rows('Payments').length;
  const r = imp(list);
  assert.strictEqual(r.recorded, 0);
  assert.strictEqual(r.possible, 2);
  assert.strictEqual(r.duplicates, 1, 'c is recognised by its confirmation number');
  const ra = r.rows.find((x) => x.confirmation === '5001');
  assert.strictEqual(ra.result, 'ייתכן שכבר רשום');
  assert.strictEqual(ra.manual.length, 1); assert.strictEqual(ra.manual[0].amount, 415);
  assert.strictEqual(rows('Payments').length, before);
  assert.strictEqual(balance('a'), 40);
});

test('reproduce the old bug: forcing the rows records the payment twice and gives a wrong credit', () => {
  const r = imp([{ ref: ref('a'), confirmation: '5001', amount: '415' }, { ref: ref('b'), confirmation: '5002', amount: '415' }], false, ['5001', '5002']);
  assert.strictEqual(r.recorded, 2);
  ['a', 'b'].forEach((k) => {
    assert.strictEqual(order(k).chargedAmount, 830);
    assert.strictEqual(order(k).creditEarned, 455);
    assert.strictEqual(balance(k), 455);
  });
  // b already used part of the wrong credit (simulated: the balance is now 100)
  ok('admin.customers.setCredit', { customerId: order('b').customerId, balance: 100, note: 'נוצל בהזמנה אחרת (בדיקה)' }, admin);
});

let prev;
test('cleanup preview: lists a, sends b (credit already used) to manual review, changes nothing', () => {
  const before = J(rows('Payments')), credits = rows('Credits').length;
  prev = scan();
  assert.strictEqual(prev.items.length, 1);
  const a = prev.items[0];
  assert.strictEqual(a.orderId, ord.a.id);
  assert.strictEqual(a.creditToReverse, 415);
  assert.strictEqual(a.pairs.length, 1);
  assert.strictEqual(a.pairs[0].confirmation, '5001');
  assert.ok(a.customerName);
  assert.strictEqual(prev.review.length, 1);
  assert.strictEqual(prev.review[0].orderId, ord.b.id);
  assert.ok(prev.review[0].creditUsed && /השתמש/.test(prev.review[0].reason), prev.review[0].reason);
  assert.ok(a.notify, 'a got the wrong «credit earned» email, so a correction is offered');
  assert.strictEqual(a.newOver, 40);
  assert.ok(prev.sample && /פעם אחת/.test(prev.sample.html) && /40\.00/.test(prev.sample.html), 'the preview shows the correction email');
  if (process.env.DUMP_SAMPLE) require('fs').writeFileSync(process.env.DUMP_SAMPLE, '<!DOCTYPE html><meta charset="utf-8"><title>' + prev.sample.subject + '</title>' + prev.sample.html);
  assert.deepStrictEqual(rows('Payments'), before);
  assert.strictEqual(rows('Credits').length, credits);
  fails('admin.payments.voidDupImports', { saleId, dryRun: true }, cust.a, 'FORBIDDEN');
});

test('credit check: finds every order paid more than once and explains why (read only)', () => {
  const c0 = J(rows('Payments')).filter((p) => p.orderId === ord.c.id).length;
  imp([{ ref: ref('c'), confirmation: '7001', amount: '415' }]);   // c paid again in Nedarim (another confirmation)
  assert.strictEqual(pays('c').length, c0 + 1);
  assert.ok(!ok('admin.payments.creditCheck', {}, admin).rows.some((r) => r.orderId === ord.d.id), 'one payment only – not listed');
  const before = J(rows('Payments')), credits = rows('Credits').length;
  fails('admin.payments.creditCheck', {}, cust.a, 'FORBIDDEN');
  const d = ok('admin.payments.creditCheck', {}, admin);
  const by = (k) => d.rows.find((r) => r.orderId === ord[k].id);
  assert.strictEqual(by('a').kind, 'DUP_FIX');
  assert.strictEqual(by('a').extra, 455, 'the double payment + the weight difference');
  assert.deepStrictEqual(by('a').payments.map((p) => p.source), ['MANUAL', 'IMPORT']);
  assert.strictEqual(by('b').kind, 'DUP', 'b: duplicate, but its credit was already used');
  assert.strictEqual(by('c').kind, 'TWO_PAID', 'two different confirmations = really paid twice');
  assert.strictEqual(d.rows[0].kind, 'DUP_FIX', 'fixable duplicates first');
  assert.deepStrictEqual(rows('Payments'), before);
  assert.strictEqual(rows('Credits').length, credits);
});

test('cleanup apply: needs the preview hash and a chosen order', () => {
  fails('admin.payments.voidDupImports', { saleId, hash: 'x', orderIds: [ord.a.id] }, admin, 'STALE');
  fails('admin.payments.voidDupImports', { saleId, hash: prev.hash, orderIds: [ord.b.id] }, admin, 'VALIDATION');
});

test('cleanup apply: the imported payment is voided, the wrong credit is reversed, a correction email goes out, everything is logged', () => {
  const r = ok('admin.payments.voidDupImports', { saleId, hash: prev.hash, orderIds: [ord.a.id], notify: true }, admin);
  assert.strictEqual(r.totals.orders, 1);
  assert.strictEqual(r.totals.credit, 415);
  assert.strictEqual(r.totals.emails, 1);
  const fix = rows('EmailQueue').filter((m) => m.type === 'CREDIT_CORRECTION');
  assert.strictEqual(fix.length, 1);
  assert.strictEqual(fix[0].to, 'a@example.test');
  assert.ok(/פעם אחת/.test(fix[0].html) && /415\.00/.test(fix[0].html) && /375\.00/.test(fix[0].html) && /40\.00/.test(fix[0].html), 'paid, price and the correct credit');
  assert.ok(/לפי המשקל שעדכנת/.test(fix[0].html));
  const p = pays('a');
  const im = p.find((x) => x.payload.imported), man = p.find((x) => x.payload.manual);
  assert.strictEqual(im.status, 'VOIDED');
  assert.strictEqual(man.status, 'SUCCESS');
  assert.strictEqual(man.payload.confirmation, '5001', 'the manual payment now carries the confirmation number');
  const o = order('a');
  assert.strictEqual(o.chargedAmount, 415);
  assert.strictEqual(o.creditEarned, 40);
  assert.strictEqual(o.paymentStatus, 'CHARGED');
  assert.strictEqual(balance('a'), 40);
  assert.strictEqual(order('b').chargedAmount, 830, 'b is untouched');
  const acts = rows('AuditLog').map((x) => x.action);
  ['PAYMENT_DUP_VOIDED', 'ORDER_DUP_IMPORT_FIXED', 'PAYMENTS_DUP_CLEANUP', 'CREDIT_ADJUST', 'CREDIT_CORRECTION_EMAIL'].forEach((a) => assert.ok(acts.indexOf(a) >= 0, a));
});

test('after the cleanup: nothing left to void, a new import skips the row, and a weight recalculation does not bring the credit back', () => {
  const again = scan();
  assert.strictEqual(again.items.length, 0);
  assert.strictEqual(again.review.length, 1);
  const r = imp([{ ref: ref('a'), confirmation: '5001', amount: '415' }]);
  assert.strictEqual(r.duplicates, 1);
  assert.strictEqual(r.recorded, 0);
  g.Payments.afterFinalChange(ord.a.id, { id: 'admin', role: 'admin' }, { silent: true });
  assert.strictEqual(balance('a'), 40);
  assert.strictEqual(order('a').creditEarned, 40);
});

test('webhook: a payment already marked «paid» by hand (same amount, no confirmation) is not recorded twice', () => {
  ok('admin.payments.markPaid', { orderId: ord.d.id, amount: 415 }, admin);
  const r = hook({ TransactionId: 'T900', Confirmation: '7001', Amount: '415', Comments: 'הזמנה ' + ref('d') });
  assert.ok(r.ok, JSON.stringify(r));
  const p = pays('d');
  assert.strictEqual(p.length, 1, 'still one payment');
  assert.strictEqual(p[0].payload.confirmation, '7001', 'the confirmation number moved onto the manual payment');
  assert.strictEqual(order('d').chargedAmount, 415);
  assert.strictEqual(rows('Alerts').filter((a) => a.kind === 'NEDARIM_LINKED_MANUAL').length, 1);
  hook({ TransactionId: 'T900', Confirmation: '7001', Amount: '415', Comments: 'הזמנה ' + ref('d') });
  assert.strictEqual(pays('d').length, 1, 'a repeated update changes nothing');
  assert.strictEqual(imp([{ ref: ref('d'), confirmation: '7001', amount: '415' }]).duplicates, 1, 'the import recognises it too');
});

test('webhook: a payment that was already imported from the file is not recorded again', () => {
  imp([{ ref: ref('e'), confirmation: '8001', amount: '200' }]);
  hook({ TransactionId: 'T901', Confirmation: '8001', Amount: '200', Comments: 'הזמנה ' + ref('e') });
  assert.strictEqual(pays('e').filter((x) => x.status === 'SUCCESS').length, 1);
  assert.strictEqual(order('e').chargedAmount, 200);
});

test('mark paid without a confirmation number is refused when the same amount already came from Nedarim', () => {
  fails('admin.payments.markPaid', { orderId: ord.e.id, amount: 200 }, admin, 'DUPLICATE');
  ok('admin.payments.markPaid', { orderId: ord.e.id, amount: 200, reference: '8002' }, admin);
  assert.strictEqual(order('e').chargedAmount, 400, 'a real second payment with its own confirmation number is recorded');
});

test('payment by check (outside Nedarim): labelled as a check, not matched against the Nedarim file', () => {
  fails('admin.payments.markPaid', { orderId: ord.f.id, amount: 415, method: 'BITCOIN' }, admin, null);
  ok('admin.payments.markPaid', { orderId: ord.f.id, amount: 415, method: 'CHECK', reference: "צ'ק 1234", note: 'שולם ע"י קרוב משפחה' }, admin);
  const p = pays('f').filter((x) => x.status === 'SUCCESS');
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].payload.method, 'CHECK');
  assert.strictEqual(p[0].payload.confirmation, undefined, 'a check number is not a Nedarim confirmation');
  assert.strictEqual(order('f').paymentStatus, 'PREPAID');
  const list = ok('admin.orders.get', { orderId: ord.f.id }, admin).payments || ok('admin.payments.list', { saleId }, admin).filter((x) => x.orderId === ord.f.id);
  const man = list.find((x) => x.manual);
  assert.ok(/צ'ק/.test(man.typeLabel) && !/נדרים/.test(man.typeLabel), man.typeLabel);
  // the Nedarim file has an unrelated payment with the same amount: not treated as «possibly already recorded»
  const pr = imp([{ ref: ref('f'), confirmation: '9901', amount: '415' }], true);
  assert.ok(!(pr.possible > 0), 'not flagged as a possible duplicate: ' + JSON.stringify(pr).slice(0, 300));
  assert.ok(!scan().items.some((x) => x.orderId === ord.f.id), 'not in the duplicate cleanup');
});

test('confirmation numbers match without leading zeros (Excel drops the 0): no new duplicate; an old one is found and fixed', () => {
  imp([{ ref: ref('d'), confirmation: '010723', amount: '415' }]);
  const again = imp([{ ref: ref('d'), confirmation: '10723', amount: '415' }]);
  assert.strictEqual(again.recorded, 0); assert.strictEqual(again.rows[0].result, 'כבר רשום');
  // the old bug: the same payment was imported again as 10723
  setNow(Date.now() + 60000);
  g.Db.insert('Payments', { id: 'imp_old10723', orderId: ord.d.id, customerId: order('d').customerId, saleId, type: 'CHARGE', amount: 415, status: 'SUCCESS', transactionId: '10723',
    responseText: 'שולם בנדרים פלוס – יובא מקובץ', payload: { imported: true, confirmation: '10723' }, actorId: 'x' });
  weigh('d', 9);
  assert.strictEqual(balance('d'), 870, 'd also has an earlier hand-marked payment (webhook test)');
  const cc = ok('admin.payments.creditCheck', {}, admin).rows.find((r) => r.orderId === ord.d.id);
  assert.strictEqual(cc.kind, 'DUP_FIX'); assert.ok(/אפס/.test(cc.text), cc.text);
  const pv = scan(), it = pv.items.find((x) => x.orderId === ord.d.id);
  assert.ok(it && it.pairs.length === 1 && it.pairs[0].twice, 'listed as imported twice');
  assert.strictEqual(it.pairs[0].imported.id, 'imp_old10723', 'the later one is voided');
  assert.strictEqual(it.creditToReverse, 415);
  ok('admin.payments.voidDupImports', { saleId, hash: pv.hash, orderIds: [ord.d.id] }, admin);
  assert.strictEqual(balance('d'), 455, 'the wrong 415 is reversed');
  assert.strictEqual(g.Db.get('Payments', 'imp_old10723').status, 'VOIDED');
  assert.strictEqual(pays('d').find((p) => p.status === 'SUCCESS' && p.payload.imported).payload.confirmation, '010723', 'the kept payment keeps its number');
  assert.strictEqual(ok('admin.payments.creditCheck', {}, admin).rows.find((r) => r.orderId === ord.d.id).kind, 'TWO_PAID', 'what is left: two different payments');
});

test('imported twice (0 dropped), then the actual weight leaves a balance: the duplicate is voided and the order owes only the difference, no email', () => {
  const o = order('c');
  pays('c').forEach((p) => g.Db.update('Payments', p.id, { status: 'VOIDED' }));
  const paid = g.Util.money(o.finalAmount - 78.53);
  const mk = (id, conf, t) => g.Db.insert('Payments', { id, orderId: o.id, customerId: o.customerId, saleId, type: 'CHARGE', amount: paid, status: 'SUCCESS', transactionId: conf,
    responseText: 'שולם בנדרים פלוס – יובא מקובץ', payload: { imported: true, confirmation: conf }, actorId: 'x', createdAt: t });
  mk('imp_c1', '45999', g.Time.now() - 5000); mk('imp_c2', '045999', g.Time.now() - 1000);
  g.Payments.afterFinalChange(o.id, { id: 'admin', role: 'admin' }, { silent: true });
  const over = g.Util.money(2 * paid - o.finalAmount);
  assert.strictEqual(order('c').creditEarned, over);
  const base = g.Util.money(balance('c') - over), mails = rows('EmailQueue').length;
  const pv = scan(), it = pv.items.find((x) => x.orderId === o.id);
  assert.ok(it, 'not left for manual review: ' + JSON.stringify(pv.review.map((x) => x.reason)));
  assert.strictEqual(it.pairs[0].imported.id, 'imp_c2'); assert.strictEqual(it.newDue, 78.53); assert.strictEqual(it.creditToReverse, over); assert.ok(!it.notify);
  ok('admin.payments.voidDupImports', { saleId, hash: pv.hash, orderIds: [o.id], notify: true }, admin);
  assert.strictEqual(balance('c'), base, 'the wrong credit is gone');
  assert.strictEqual(order('c').paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(order('c').creditEarned, 0);
  assert.strictEqual(g.Payments.dueOf(g.Db.get('Orders', o.id)), 78.53);
  assert.strictEqual(rows('EmailQueue').length, mails, 'no email to the customer');
  assert.ok(!scan().items.some((x) => x.orderId === o.id));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
