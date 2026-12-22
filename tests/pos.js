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
    cust[k] = ok('auth.register', { firstName: first, lastName: last, city: 'ביתר', street: 'רחוב ' + i, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i, stationId: g.Db.get('SaleStations', st).stationId }).token;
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
  assert.strictEqual(o.phone, '0500000001');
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

test('factory Excel: totals per type, then cartons per station and type; no customer details', () => {
  const f = J(g.Prep.factorySheets(saleId, {}));
  assert.deepStrictEqual(f.sheets.map((s) => s.name), ['לפי סוגי עופות', 'לפי תחנות']);
  assert.deepStrictEqual(f.sheets[0].data.map((r) => r.slice(0, 2)), [['סוג', 'כמות'], ['עוף שלם', 6], ['סה"כ קרטונים', 6], ['כבד', 9]]);
  assert.deepStrictEqual(f.sheets[1].data.map((r) => r.slice(0, 4)), [['מספר תחנה', 'תחנה', 'עוף שלם', 'סה"כ קרטונים'], ['', 'אלעד', 2, 2], ['', 'ביתר', 4, 4], ['', 'סה"כ', 6, 6]]);
  const el = ok('admin.labels.list', { saleId }, admin).stations.find((s) => s.name === 'אלעד');
  ok('admin.labels.setNumbers', { saleId, numbers: { [el.id]: '1002' } }, admin);
  assert.deepStrictEqual(J(g.Prep.factorySheets(saleId, {})).sheets[1].data.map((r) => r[0]), ['מספר תחנה', 1002, '', ''], 'the factory station number');
  assert.deepStrictEqual(f.sheets[1].data.slice(1).map((r) => r[4]), [3, 6, 9]);
  assert.ok(!/אברהם|לוי|כהן|0500/.test(JSON.stringify(f)), 'no customer details');
  assert.strictEqual(J(g.Prep.factorySheets(saleId, { pay: 'PAID_ANY' })).sheets[0].data[1][1], 4);
  if (CF) {
    const r = ok('admin.prep.factoryXlsx', { saleId }, admin);
    assert.ok(/^למפעל-.*\.xlsx$/.test(r.filename));
    const x = Buffer.from(r.base64, 'base64').toString('utf8');
    assert.ok(x.startsWith('PK') && x.includes('<cols>') && x.includes('סה&quot;כ קרטונים'));
  } else fails('admin.prep.factoryXlsx', { saleId }, admin, 'UNAVAILABLE');
  fails('admin.prep.factoryXlsx', { saleId }, cust.a, 'FORBIDDEN');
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
  assert.deepStrictEqual(l.map((x) => x.qtyText + '|' + x.n + '/' + x.of), ['|1/2', '|2/2'], 'no weight on labels, carton n of N');
});

test('label sheet: A4 with 15 labels (3×5), 70×50.8 mm; calibration saved and validated', () => {
  let L = ok('admin.labels.list', { saleId }, admin).layout;
  assert.deepStrictEqual([L.cols, L.rows, L.pitchX, L.pitchY, L.netW, L.netH, L.top, L.side, L.offsetX], [3, 5, 70, 50.8, 60, 50, 21.5, 0, 0]);
  assert.ok(L.side * 2 + L.cols * L.pitchX === 210 && Math.abs(L.top * 2 + L.rows * L.pitchY - 297) < 0.01, 'the sheet fills A4 and is centered');
  g.Db.upsert('Settings', { key: 'labelLayout', value: { offsetX: 1, top: 20, side: 15, pitchX: 60, pitchY: 50, sheet: '60x50' } });
  assert.strictEqual(ok('admin.labels.list', { saleId }, admin).layout.pitchX, 70, 'a calibration of the previous sheet is not used');
  ok('admin.settings.save', { settings: { labelLayout: { offsetX: -1.5, offsetY: 2, top: 20, side: 12, pitchX: 61, pitchY: 51 } } }, admin);
  L = ok('admin.labels.list', { saleId }, admin).layout;
  assert.deepStrictEqual([L.offsetX, L.offsetY, L.top, L.side, L.pitchX, L.pitchY, L.cols, L.rows], [-1.5, 2, 20, 12, 61, 51, 3, 5]);
  fails('admin.settings.save', { settings: { labelLayout: { offsetX: 99 } } }, admin, 'VALIDATION');
  fails('admin.settings.save', { settings: { labelLayout: { top: 40, pitchY: 54 } } }, admin, 'VALIDATION');
  fails('admin.settings.save', { settings: { labelLayout: { side: 30, pitchX: 64 } } }, admin, 'VALIDATION');
  ok('admin.settings.save', { settings: { labelLayout: '' } }, admin);
  assert.strictEqual(ok('admin.labels.list', { saleId }, admin).layout.top, 21.5, 'reset → defaults');
});

test('labels: one per carton, carton n of N per product in the order; name last-first and phone', () => {
  const d = ok('admin.labels.list', { saleId }, admin);
  const mine = d.labels.filter((l) => l.orderId === ord.a.id);
  assert.deepStrictEqual(mine.map((l) => l.productName + ' ' + l.n + '/' + l.of), ['עוף שלם 1/2', 'עוף שלם 2/2', 'כבד 1/1']);
  assert.strictEqual(mine[0].name, 'אברהם דוד');
  assert.strictEqual(mine[0].phone, '0500000001');
  assert.strictEqual(mine[0].stationName, 'ביתר');
  assert.strictEqual(mine[0].stationAddress, 'כתובת 1');
  // סדר: מוצר ← תחנה ← שם משפחה
  assert.deepStrictEqual(d.labels.filter((l) => l.productName === 'עוף שלם' && l.n === 1).map((l) => l.stationName + ':' + l.lastName), ['אלעד:כהן', 'ביתר:אברהם', 'ביתר:לוי']);
  assert.deepStrictEqual(d.products[0].stations.map((s) => s.stationName + ':' + s.count), ['אלעד:2', 'ביתר:4']);
});

test('label reprint: logged with who and when; does not add a carton or change the count', () => {
  const before = rows('OrderCartons').length;
  const d = ok('admin.labels.list', { saleId }, admin);
  const l = d.labels[0];
  const r = ok('admin.labels.logPrint', { saleId, count: 1, reprint: true, key: l.key, product: l.productName, orderRef: l.orderRef, carton: l.n + '/' + l.of, customer: l.name, slot: 3 }, admin);
  assert.strictEqual(r.reprints.length, 1);
  assert.strictEqual(r.reprints[0].by, 'בדיקה מנהל');
  assert.ok(r.reprints[0].atText);
  assert.strictEqual(r.reprints[0].carton, l.n + '/' + l.of);
  assert.strictEqual(rows('OrderCartons').length, before);
  const d2 = ok('admin.labels.list', { saleId }, admin);
  assert.strictEqual(d2.total, d.total);
  assert.strictEqual(d2.reprints.length, 1);
  const log = rows('AuditLog').filter((x) => x.action === 'LABEL_REPRINTED');
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].details.slot, 3);
  fails('admin.labels.logPrint', { saleId, count: 1, reprint: true, key: l.key }, cust.a, 'FORBIDDEN');
});

test('POS: a transaction from the catalog, price per line and total; a retry does not duplicate it', () => {
  const s = ok('admin.pos.setup', {}, admin);
  assert.ok(s.products.some((p) => p.id === chicken && !p.unit && p.price === 40));
  assert.strictEqual(s.sales[0].id, saleId);
  assert.strictEqual(s.stationFee, 3);
  const req = { opKey: 'k-test-0001', saleId, items: [{ productId: chicken, weightKg: 3.5 }, { productId: wings, qty: 2 }], customerFirstName: 'יוסי', customerLastName: 'מזדמן', customerPhone: '050-0000009' };
  tx = ok('admin.pos.create', req, admin);
  assert.strictEqual(tx.status, 'PENDING');
  assert.deepStrictEqual(tx.items.map((l) => l.amount), [140, 24]);
  assert.strictEqual(tx.fee, 3, 'station fee added by default');
  assert.strictEqual(tx.subtotal, 164);
  assert.strictEqual(tx.total, 167);
  assert.strictEqual(tx.customerName, 'מזדמן יוסי', 'last name first');
  assert.ok(/^[A-Z0-9]{8}$/.test(tx.ref));
  assert.ok(tx.payUrl.indexOf('Amount=167') > 0 && tx.payUrl.indexOf('AmountLock=1') > 0, tx.payUrl);
  assert.ok(decodeURIComponent(tx.payUrl).indexOf('ClientName=יוסי מזדמן') > 0, 'payer name for Nedarim: first last');
  assert.ok(decodeURIComponent(tx.payUrl).indexOf('קופה ' + tx.ref) > 0);
  const again = ok('admin.pos.create', req, admin);
  assert.strictEqual(again.id, tx.id, 'same key → same transaction');
  assert.strictEqual(again.total, 167, 'the fee is not added again');
  assert.strictEqual(rows('PosSales').length, 1);
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0005', customerLastName: '' }), admin, 'VALIDATION');
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0002', items: [{ productId: chicken, weightKg: 0 }] }), admin, 'VALIDATION');
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0003', items: [{ productId: wings, qty: 1.5 }] }), admin, 'VALIDATION');
  fails('admin.pos.create', Object.assign({}, req, { opKey: 'k-test-0004' }), cust.a, 'FORBIDDEN');
  assert.strictEqual(rows('Orders').filter((o) => o.status === 'CONFIRMED').length, 3, 'orders are untouched');
});

test('POS: marked paid only by a verified Nedarim update; a second payment is not recorded again', () => {
  let r = hook({ TransactionId: '900001', Amount: '167', Confirmation: '7700001', Comments: 'קופה ' + tx.ref });
  assert.strictEqual(r.ok, true);
  let x = ok('admin.pos.get', { id: tx.id }, admin);
  assert.strictEqual(x.status, 'PAID');
  assert.strictEqual(x.confirmation, '7700001');
  assert.strictEqual(x.paymentSource, 'NEDARIM_AUTO');
  assert.strictEqual(x.payUrl, '', 'no payment link once paid');
  hook({ TransactionId: '900001', Amount: '167', Confirmation: '7700001', Comments: 'קופה ' + tx.ref });   // אותו עדכון שוב
  hook({ TransactionId: '900002', Amount: '167', Confirmation: '7700002', Comments: 'קופה ' + tx.ref });   // חיוב נוסף
  x = ok('admin.pos.get', { id: tx.id }, admin);
  assert.strictEqual(x.status, 'PAID');
  assert.strictEqual(x.paidAmount, 167);
  assert.strictEqual(x.extraPayments.length, 1);
  assert.ok(rows('Alerts').some((a) => a.kind === 'POS_DUPLICATE'));
  assert.strictEqual(rows('Payments').filter((p) => p.transactionId === '900001').length, 0, 'not recorded as an order payment');
});

test('POS: manual marking needs a Nedarim confirmation number; failed → retry; cancel; refund keeps the record', () => {
  const t2 = ok('admin.pos.create', { opKey: 'k-test-0010', saleId, items: [{ productId: wings, qty: 1 }], stationFee: false }, admin);
  assert.deepStrictEqual([t2.fee, t2.total], [0, 12], 'the admin can drop the station fee');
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
  assert.ok(r.some((x) => x[6] === 'דמי תחנה' && x[9] === 3), 'station fee is a separate line');
  const rc = J(g.Pos.receiptRows(saleId));
  assert.deepStrictEqual(rc.map((x) => x[6]).sort(), [12, 167], 'paid and refunded POS transactions in the receipts');
});

test('prep report filters: order status, payment state and weights (all options)', () => {
  const k = ok('auth.register', { firstName: 'רות', lastName: 'בן', city: 'ביתר', street: 'רחוב 9', email: 'd@example.test', password: 'Passw0rd9', phone: '050-0000019', stationId: g.Db.get('SaleStations', stA).stationId }).token;
  const kid = rows('Customers').find((c) => c.email === 'd@example.test').id;
  g.Db.insert('Orders', { saleId, customerId: kid, customerName: 'רות בן', status: 'DRAFT', items: [], draftItems: [{ saleProductId: whole, qty: 1 }], draftStationId: stA });
  g.Db.reset();
  const all = ok('admin.prep.data', { saleId, statuses: ['CONFIRMED', 'DRAFT', 'CANCELLED'] }, admin);
  assert.strictEqual(all.orderCount, 3, 'only confirmed orders are counted');
  const conf = ok('admin.prep.data', { saleId }, admin);
  assert.deepStrictEqual(all.totals.map((t) => t.qty), conf.totals.map((t) => t.qty), 'drafts/cancelled are not in the totals');
  const a = all.stations[1].orders.find((o) => o.orderId === ord.a.id);
  assert.strictEqual(a.name, 'אברהם דוד');
  assert.strictEqual(a.payState, 'PAID');
  const dr = all.stations[1].orders.find((o) => o.status === 'DRAFT');
  assert.ok(dr && /לא אושר/.test(dr.statusLabel), 'draft listed and marked');
  assert.deepStrictEqual(dr.items.map((i) => i.productName + ':' + i.qty), ['עוף שלם:1']);
  assert.strictEqual(conf.stations[1].orders.filter((o) => o.status === 'DRAFT').length, 0);
  const z = all.stations[1].orders.find((o) => o.orderId === ord.z.id);
  assert.deepStrictEqual([z.payState, z.payLabel.indexOf('לא שולם') === 0], ['UNPAID', true]);
  assert.strictEqual(ok('admin.prep.data', { saleId, pay: 'UNPAID' }, admin).orderCount, 1);
  assert.strictEqual(ok('admin.prep.data', { saleId, pay: 'PAID_FULL' }, admin).orderCount, 2);
  assert.strictEqual(ok('admin.prep.data', { saleId, pay: 'OWING' }, admin).orderCount, 1);
  const miss = ok('admin.prep.data', { saleId, weights: 'MISSING' }, admin);
  assert.strictEqual(miss.orderCount, 3);
  const done = ok('admin.prep.data', { saleId, weights: 'COMPLETE' }, admin);
  assert.strictEqual(done.orderCount, 0);
  assert.strictEqual(done.totals.length, 0, 'no totals for excluded orders');
  void k;
});

test('admin lists: names are last name then first name, with the main phone', () => {
  const list = ok('admin.orders.list', { saleId }, admin);
  const a = list.find((o) => o.id === ord.a.id);
  assert.strictEqual(a.customerName, 'אברהם דוד');
  assert.strictEqual(a.customerPhone, '0500000001');
  assert.deepStrictEqual(list.map((o) => o.customerName), ['אברהם דוד', 'בן רות', 'כהן משה', 'לוי שרה']);
  const cs = ok('admin.customers.list', {}, admin).filter((c) => c.role !== 'admin');
  assert.deepStrictEqual(cs.map((c) => c.displayName), ['אברהם דוד', 'בן רות', 'כהן משה', 'לוי שרה']);
  const pays = ok('admin.payments.list', { saleId }, admin);
  const pa = pays.find((p) => p.orderId === ord.a.id);
  assert.deepStrictEqual([pa.customerName, pa.customerPhone], ['אברהם דוד', '0500000001']);
  const v = ok('admin.orders.get', { orderId: ord.a.id }, admin);
  assert.strictEqual(v.customer.name, 'אברהם דוד');
});

test('POS and stock on hand: a sale takes from the stock, too little blocks it, cancelling returns it', () => {
  ok('admin.stock.set', { saleId, items: [{ saleProductId: liver, qty: 5 }] }, admin);
  const sq = () => ok('admin.stock.list', { saleId }, admin).products.find((p) => p.id === liver).stockQty;
  const base = { saleId, customerFirstName: 'יוסי', customerLastName: 'מזדמן' };
  const n = g.Db.all('PosSales').length;
  fails('admin.pos.create', Object.assign({ opKey: 'k-stock-0001', items: [{ productId: wings, qty: 6 }] }, base), admin, 'STOCK');
  assert.strictEqual(g.Db.all('PosSales').length, n, 'no transaction when short');
  const t = ok('admin.pos.create', Object.assign({ opKey: 'k-stock-0002', items: [{ productId: wings, qty: 3 }] }, base), admin);
  assert.strictEqual(sq(), 2);
  ok('admin.pos.setStatus', { id: t.id, op: 'cancel', reason: 'בדיקה' }, admin);
  assert.strictEqual(sq(), 5, 'cancelled → back to stock');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
