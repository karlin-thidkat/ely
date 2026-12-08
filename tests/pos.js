'use strict';
/**
 * קופה (מכירות מזדמנות), דוחות הכנה וחלוקה, וכיול המדבקות.
 *   node tests/pos.js            (Apps Script)
 *   RUNTIME=cf node tests/pos.js (Cloudflare)
 * כל הנתונים סינתטיים.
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
const SECRET = 'test-webhook-secret-not-real';
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/', NEDARIM_WEBHOOK_SECRET: SECRET } });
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
function hook(fields) {
  const body = JSON.stringify(Object.assign({ Currency: '1', LastNum: '1234', ClientName: 'קונה', MosadNumber: '7000000' }, fields));
  const ts = String(Math.floor(g.Time.now() / 1000));
  const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(ts + '.' + body).digest('hex');
  const out = g.Web.post({ parameter: { hook: 'nedarim', nts: ts, nsig: sig, nip: '127.0.0.1', nhdr: 'content-type' }, postData: { contents: body } });
  g.Db.reset();
  return JSON.parse(out.getContent());
}

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, whole, liver, stA, stB, cust = {}, ord = {}, chicken, wings, tx;

console.log('Running POS, prep-report and label-calibration tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: a sale with two stations and orders (one weighed, one not)', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  chicken = ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40, sortOrder: 1 }, admin).id;
  wings = ok('admin.catalog.saveProduct', { name: 'כבד', soldBy: 'UNIT', unitPrice: 12, unitLabel: '250 גרם', sortOrder: 2 }, admin).id;
  ok('admin.catalog.saveStation', { name: 'ביתר', address: 'כתובת 1' }, admin);
  ok('admin.catalog.saveStation', { name: 'אלעד', address: 'כתובת 2' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  whole = v.products.find((p) => p.name === 'עוף שלם').id; liver = v.products.find((p) => p.name === 'כבד').id;
  stA = v.stations.find((s) => s.name === 'ביתר').id; stB = v.stations.find((s) => s.name === 'אלעד').id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  [['z', 'שרה', 'לוי', stA], ['a', 'דוד', 'אברהם', stA], ['b', 'משה', 'כהן', stB]].forEach(([k, first, last, st], i) => {
    cust[k] = ok('auth.register', { firstName: first, lastName: last, city: 'ביתר', street: 'רחוב ' + i, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 2 }, { saleProductId: liver, qty: 3 }], stationId: st }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
  });
  ok('admin.payments.markPaid', { orderId: ord.a.id, amount: ord.a.due }, admin);
  ok('admin.payments.markPaid', { orderId: ord.b.id, amount: ord.b.due }, admin);
});

test('prep report before weighing: by station → last name, totals per station and per sale', () => {
  const d = ok('admin.prep.data', { saleId }, admin);
  assert.deepStrictEqual(d.stations.map((s) => s.name), ['אלעד', 'ביתר']);
  assert.deepStrictEqual(d.stations[1].orders.map((o) => o.lastName), ['אברהם', 'לוי']);
  const o = d.stations[1].orders[0];
  assert.strictEqual(o.phone, '050-0000001');
  assert.strictEqual(o.street, 'רחוב 1');
  assert.deepStrictEqual(o.items.map((i) => i.productName + ':' + i.qty), ['עוף שלם:2', 'כבד:3']);
  assert.strictEqual(o.missing, 0, 'no "missing weight" before the weights stage');
  assert.deepStrictEqual(d.stations[1].totals.map((t) => t.productName + ':' + t.qty), ['עוף שלם:4', 'כבד:6']);
  assert.deepStrictEqual(d.totals.map((t) => t.productName + ':' + t.byStation.join('+') + '=' + t.qty), ['עוף שלם:2+4=6', 'כבד:3+6=9']);
  assert.strictEqual(d.unpaidIncluded, 1);
  const paid = ok('admin.prep.data', { saleId, onlyPaid: true }, admin);
  assert.strictEqual(paid.orderCount, 2);
  assert.strictEqual(paid.skippedUnpaid, 1);
  const one = ok('admin.prep.data', { saleId, stationId: stB }, admin);
  assert.deepStrictEqual(one.stations.map((s) => s.name), ['אלעד']);
  fails('admin.prep.data', { saleId }, cust.a, 'FORBIDDEN');
  ok('admin.prep.logPrint', { saleId, kind: 'factory' }, admin);
  assert.ok(rows('AuditLog').some((r) => r.action === 'PREP_REPORT_PRINTED'));
});

test('prep report while weighing: final weights shown, missing weights flagged; labels show the weight', () => {
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  const c = J(g.Weights.cartons(ord.a.id)).filter((x) => !x.unit);
  ok('weights.save', { cartonId: c[0].id, weightKg: 9.25 }, cust.a);
  const d = ok('admin.prep.data', { saleId }, admin);
  const a = d.stations[1].orders[0];
  assert.strictEqual(a.missing, 1);
  assert.deepStrictEqual(a.items[0].cartons.map((k) => k.missing ? 'חסר' : k.weightKg), [9.25, 'חסר']);
  assert.strictEqual(d.missingOrders, 3);
  const l = ok('admin.labels.list', { saleId }, admin).labels.filter((x) => x.orderId === ord.a.id && x.productName === 'עוף שלם');
  assert.ok(/9\.25 ק"ג/.test(l[0].qtyText), l[0].qtyText);
  assert.ok(/עד 10 ק"ג/.test(l[1].qtyText), l[1].qtyText);
});

test('label calibration: saved per system, validated, returned with the labels', () => {
  let L = ok('admin.labels.list', { saleId }, admin).layout;
  assert.strictEqual(L.a4Cols, 2);
  assert.strictEqual(L.offsetX, 0);
  ok('admin.settings.save', { settings: { labelLayout: { offsetX: -1.5, offsetY: 2, a4Cols: 2, a4Rows: 2, a4Top: 12, a4Right: 3, a4GapX: 4, a4GapY: 6 } } }, admin);
  L = ok('admin.labels.list', { saleId }, admin).layout;
  assert.strictEqual(L.offsetX, -1.5);
  assert.strictEqual(L.a4Top, 12);
  fails('admin.settings.save', { settings: { labelLayout: { offsetX: 99 } } }, admin, 'VALIDATION');
  fails('admin.settings.save', { settings: { labelLayout: { a4Rows: 2, a4Top: 60, a4GapY: 60 } } }, admin, 'VALIDATION');
});

test('POS: a transaction from the catalog, price per line and total; a retry does not duplicate it', () => {
  const s = ok('admin.pos.setup', {}, admin);
  assert.ok(s.products.some((p) => p.id === chicken && !p.unit && p.price === 40));
  assert.strictEqual(s.sales[0].id, saleId);
  const req = { opKey: 'k-test-0001', saleId, items: [{ productId: chicken, weightKg: 3.5 }, { productId: wings, qty: 2 }], customerName: 'קונה מזדמן', customerPhone: '050-0000009' };
  tx = ok('admin.pos.create', req, admin);
  assert.strictEqual(tx.status, 'PENDING');
  assert.deepStrictEqual(tx.items.map((l) => l.amount), [140, 24]);
  assert.strictEqual(tx.total, 164);
  assert.ok(/^[A-Z0-9]{8}$/.test(tx.ref));
  assert.ok(tx.payUrl.indexOf('Amount=164') > 0 && tx.payUrl.indexOf('AmountLock=1') > 0, tx.payUrl);
  assert.ok(decodeURIComponent(tx.payUrl).indexOf('קופה ' + tx.ref) > 0);
  const again = ok('admin.pos.create', req, admin);
  assert.strictEqual(again.id, tx.id, 'same key → same transaction');
  assert.strictEqual(rows('PosSales').length, 1);
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0002', items: [{ productId: chicken, weightKg: 0 }] }), admin, 'VALIDATION');
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0003', items: [{ productId: wings, qty: 1.5 }] }), admin, 'VALIDATION');
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0004' }), cust.a, 'FORBIDDEN');
  assert.strictEqual(rows('Orders').filter((o) => o.status === 'CONFIRMED').length, 3, 'orders are untouched');
});

test('POS: marked paid only by a verified Nedarim update; a second payment is not recorded again', () => {
  let r = hook({ TransactionId: '900001', Amount: '164', Confirmation: '7700001', Comments: 'קופה ' + tx.ref });
  assert.strictEqual(r.ok, true);
  let x = ok('admin.pos.get', { id: tx.id }, admin);
  assert.strictEqual(x.status, 'PAID');
  assert.strictEqual(x.confirmation, '7700001');
  assert.strictEqual(x.paymentSource, 'NEDARIM_AUTO');
  assert.strictEqual(x.payUrl, '', 'no payment link once paid');
  hook({ TransactionId: '900001', Amount: '164', Confirmation: '7700001', Comments: 'קופה ' + tx.ref });   // אותו עדכון שוב
  hook({ TransactionId: '900002', Amount: '164', Confirmation: '7700002', Comments: 'קופה ' + tx.ref });   // חיוב נוסף
  x = ok('admin.pos.get', { id: tx.id }, admin);
  assert.strictEqual(x.status, 'PAID');
  assert.strictEqual(x.paidAmount, 164);
  assert.strictEqual(x.extraPayments.length, 1);
  assert.ok(rows('Alerts').some((a) => a.kind === 'POS_DUPLICATE'));
  assert.strictEqual(rows('Payments').filter((p) => p.transactionId === '900001').length, 0, 'not recorded as an order payment');
});

test('POS: manual marking needs a Nedarim confirmation number; failed → retry; cancel; refund keeps the record', () => {
  const t2 = ok('admin.pos.create', { opKey: 'k-test-0010', saleId, items: [{ productId: wings, qty: 1 }] }, admin);
  fails('admin.pos.markPaid', { id: t2.id, confirmation: '' }, admin, 'VALIDATION');
  fails('admin.pos.markPaid', { id: t2.id, confirmation: '7700001' }, admin, 'DUPLICATE');
  let x = ok('admin.pos.setStatus', { id: t2.id, op: 'fail' }, admin);
  assert.strictEqual(x.status, 'FAILED');
  assert.strictEqual(x.payUrl, '');
  x = ok('admin.pos.setStatus', { id: t2.id, op: 'retry' }, admin);
  assert.strictEqual(x.status, 'PENDING');
  x = ok('admin.pos.markPaid', { id: t2.id, confirmation: '7700099' }, admin);
  assert.strictEqual(x.status, 'PAID');
  assert.strictEqual(x.paymentSource, 'MANUAL');
  fails('admin.pos.setStatus', { id: t2.id, op: 'cancel', reason: 'טעות' }, admin, 'STATE');
  fails('admin.pos.setStatus', { id: t2.id, op: 'refund' }, admin, 'VALIDATION');
  x = ok('admin.pos.setStatus', { id: t2.id, op: 'refund', reason: 'הוחזר בנדרים' }, admin);
  assert.strictEqual(x.status, 'REFUNDED');
  const t3 = ok('admin.pos.create', { opKey: 'k-test-0011', saleId, items: [{ productId: wings, qty: 1 }] }, admin);
  x = ok('admin.pos.setStatus', { id: t3.id, op: 'cancel', reason: 'הלקוח התחרט' }, admin);
  assert.strictEqual(x.status, 'CANCELLED');
  assert.strictEqual(rows('PosSales').length, 3, 'nothing is deleted');
  const acts = rows('AuditLog').map((r) => r.action);
  ['POS_CREATED', 'POS_PAID', 'POS_FAILED', 'POS_RETRY', 'POS_REFUNDED', 'POS_CANCELLED'].forEach((a) => assert.ok(acts.indexOf(a) >= 0, a));
  assert.strictEqual(ok('admin.pos.list', { saleId }, admin).length, 3);
});

test('POS transactions appear in the sale report', () => {
  const r = J(g.Pos.reportRows(saleId));
  assert.strictEqual(r.filter((x) => x[1]).length, 3);
  assert.ok(r.some((x) => x[2] === 'שולמה' && x[12] === '7700001'));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
