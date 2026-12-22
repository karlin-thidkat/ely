'use strict';
/**
 * השוואת קובץ נדרים מול כל המכירות: קריאה בלבד, כל סוגי אי-ההתאמה, סיכום לכל מכירה.
 *   node tests/reconcile.js            (Apps Script)
 *   RUNTIME=cf node tests/reconcile.js (Cloudflare)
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
const items = (pid, qty) => [{ saleProductId: pid, qty }];
const uiSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'ui', 'App.html'), 'utf8');
const part = (n) => new RegExp('// <' + n + '>[^\\n]*\\n([\\s\\S]*?)// </' + n + '>').exec(uiSrc)[1];
const ui = new Function(part('paste-parser') + part('reconcile-parser') + '; return { rows: reconcileRows, date: cellDate };')();

setNow(at(2026, 12, 1, 10, 0));
let admin;
const names = ['good', 'fake', 'diff', 'soft', 'cash', 'dup', 'late', 'wrong', 'other', 'inst'];
const cust = {}, A = { ord: {} }, B = { ord: {} };
const ref = (s, k) => g.Payments.orderRef(g.Db.get('Orders', s.ord[k]));
const mark = (s, k, amount, extra) => ok('admin.payments.markPaid', Object.assign({ orderId: s.ord[k], amount }, extra), admin);
const HDR = ['תאריך', 'תורם', 'עבור', 'סכום', 'מספר אישור', 'סטטוס'];
const tx = (date, avour, amount, conf, status) => [date, 'משלם', avour, String(amount), conf, status || 'אושר'];
const run = (r) => ok('admin.debts.reconcile', { rows: r }, admin);
const kind = (d, k) => d.items.filter((i) => i.kind === k);

function makeSale(s, name, from, to, who) {
  s.id = ok('admin.sales.create', { name, openAt: '2026-12-' + from + 'T08:00', closeAt: '2026-12-' + to + 'T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId: s.id }, admin);
  ok('admin.sales.publish', { saleId: s.id }, admin);
  setNow(at(2026, 12, Number(from), 8, 1)); tick();
  who.forEach((k) => {
    ok('shop.saveDraft', { saleId: s.id, items: items(v.products[0].id, 1), stationId: v.stations[0].id }, cust[k]);
    s.ord[k] = ok('shop.confirm', { saleId: s.id }, cust[k]).order.id;
  });
}

console.log('Running reconcile tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: two sales with payments of every kind', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  names.forEach((k, i) => { cust[k] = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token; });
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  makeSale(A, 'ראשונה', '06', '09', names.filter((k) => k !== 'late'));
  mark(A, 'good', 415, { reference: '001001' });
  mark(A, 'fake', 415);
  mark(A, 'diff', 415, { reference: '1003' });
  mark(A, 'soft', 415);
  mark(A, 'cash', 415, { method: 'CASH' });
  mark(A, 'dup', 415, { reference: '1006' });
  mark(A, 'wrong', 415, { reference: '1008' });
  mark(A, 'inst', 415, { reference: '1010' });
  setNow(at(2026, 12, 9, 20, 5)); tick();
  makeSale(B, 'שנייה', '13', '16', ['good', 'late']);
  mark(B, 'good', 415, { reference: '2001' });
  setNow(at(2026, 12, 15, 9, 0));
  mark(B, 'late', 415, { reference: '2002' });
});

let file;
test('file parsing: dates, statuses, sheets without a table, rows repeated in another sheet', () => {
  assert.strictEqual(ui.date('5/12/2026 10:00'), '2026-12-05');
  assert.strictEqual(ui.date('46363.5'), '2026-12-07');
  assert.strictEqual(ui.date('סה"כ'), '');
  const main = [['תוצאות מסוננות'], ['סה"כ', '9 עסקאות', undefined, '1,234'], HDR,
    tx('06/12/2026 10:00', 'הזמנה ' + ref(A, 'good'), 415, '1001'),
    tx('07/12/2026 10:01', 'הזמנה ' + ref(A, 'diff'), '₪400.00', '1003'),
    tx('07/12/2026 10:02', 'הזמנה ' + ref(A, 'soft'), 415, '1004'),
    tx('07/12/2026 10:03', 'הזמנה ' + ref(A, 'cash'), 415, '1005'),
    tx('07/12/2026 10:04', 'הזמנה ' + ref(A, 'dup'), 415, '1006'),
    tx('07/12/2026 10:05', 'הזמנה ' + ref(A, 'fake'), 415, '', 'סירוב'),
    tx('07/12/2026 10:06', 'הזמנה ' + ref(A, 'other'), 415, '1008'),
    tx('07/12/2026 10:07', 'הזמנה ' + ref(A, 'inst'), 215, '1010'),
    tx('07/12/2026 10:08', 'הזמנה ' + ref(A, 'inst'), 200, '1010'),
    tx('08/12/2026 10:00', 'תרומה "כללית"', 50, '7777'),
    tx('08/12/2026 11:00', 'הזמנה ' + ref(A, 'good'), -20, '1099'),
    tx('13/12/2026 12:00', 'הזמנה ' + ref(B, 'good'), 415, '2001'),
    ['', '', '', '2740', '', '']];
  const r = J(ui.rows([{ name: 'א', rows: main }, { name: 'הערות', rows: [['טקסט']] }, { name: 'ב', rows: [HDR, main[3]] }]));
  assert.strictEqual(r.sheets, 2);
  assert.strictEqual(r.repeated, 1);
  assert.deepStrictEqual(r.rows[0], [ref(A, 'good'), '1001', '415', 'משלם', '2026-12-06', '']);
  assert.strictEqual(r.rows[5][5], 'סירוב');
  file = r.rows;
});

test('every mismatch is listed once, with the right kind', () => {
  // נרשם פעמיים (כמו ייבוא נוסף על סימון ידני)
  const o = g.Db.get('Orders', A.ord.dup);
  g.Db.insert('Payments', { id: 'imp_9999', orderId: o.id, customerId: o.customerId, saleId: A.id, type: 'CHARGE', amount: 415, status: 'SUCCESS', transactionId: '9999', payload: { imported: true, confirmation: '9999' }, actorId: 'x' });
  const d = run(file);
  const one = (k) => { const l = kind(d, k); assert.strictEqual(l.length, 1, k + ': ' + JSON.stringify(l)); return l[0]; };
  const miss = kind(d, 'MISSING').map((i) => i.ref).sort();
  assert.deepStrictEqual(miss, [ref(A, 'fake')], JSON.stringify(kind(d, 'MISSING')));
  assert.ok(/סירוב/.test(one('MISSING').note));
  assert.ok(/סומן ידנית/.test(one('MISSING').note));
  const df = one('DIFF'); assert.deepStrictEqual([df.siteAmount, df.fileAmount, df.ref], [415, 400, ref(A, 'diff')]);
  const nr = one('NOT_RECORDED'); assert.strictEqual(nr.ref, ref(A, 'cash')); assert.ok(/מזומן/.test(nr.note), nr.note);
  const wr = one('WRONG_ORDER'); assert.ok(wr.note.includes(ref(A, 'wrong')) && wr.note.includes(ref(A, 'other')));
  assert.strictEqual(one('NO_ORDER').fileAmount, 50);
  assert.strictEqual(one('REFUND').fileAmount, -20);
  const per = kind(d, 'PERIOD');
  assert.deepStrictEqual(per.map((i) => i.ref).sort(), [ref(A, 'dup'), ref(B, 'late')].sort(), 'recorded after the last date in the file');
  assert.ok(/פעמיים/.test(per.find((i) => i.ref === ref(A, 'dup')).note));
  assert.deepStrictEqual([d.fromText, d.toText], ['06/12/2026', '13/12/2026']);
  assert.strictEqual(d.totals.byAmount, 1, 'soft: matched by order and amount');
  assert.strictEqual(d.totals.notApproved, 1);
  assert.strictEqual(d.totals.ignored, 1, 'the total row is not a transaction');
  assert.strictEqual(d.totals.file, 415 + 400 + 415 + 415 + 415 + 415 + 415 + 50 - 20 + 415);
});

test('totals per sale', () => {
  const d = run(file), s = (x) => d.sales.find((y) => y.id === x.id);
  assert.deepStrictEqual(d.sales.map((x) => x.name), ['שנייה', 'ראשונה']);
  const a = s(A), b = s(B);
  assert.strictEqual(a.orders, 9); assert.strictEqual(a.charge, 9 * 415);
  assert.deepStrictEqual(a.outside, { CASH: 415 });
  assert.strictEqual(a.site, 415 * 8);
  assert.strictEqual(a.file, 415 * 6 + 400 - 20);
  assert.strictEqual(a.missing, 415); assert.strictEqual(a.notRecorded, 415);
  assert.strictEqual(b.file, 415);
  assert.strictEqual(d.sum.charge, 11 * 415);
});

test('a longer file: a payment recorded late but in range is reported missing', () => {
  const d = run(file.concat([['ZZZZ9999', '8888', '10', '', '2026-12-20', '']]));
  assert.strictEqual(kind(d, 'PERIOD').length, 0);
  assert.deepStrictEqual(kind(d, 'MISSING').map((i) => i.ref).sort(), [ref(A, 'fake'), ref(A, 'dup'), ref(B, 'late')].sort());
});

test('read only, admin only, empty file refused', () => {
  const T = ['Payments', 'Orders', 'Credits', 'EmailQueue', 'AuditLog', 'Alerts'];
  const before = JSON.stringify(T.map(rows));
  run(file);
  assert.strictEqual(JSON.stringify(T.map(rows)), before);
  fails('admin.debts.reconcile', { rows: file }, cust.good, 'FORBIDDEN');
  fails('admin.debts.reconcile', { rows: [] }, admin, 'VALIDATION');
  fails('admin.debts.reconcile', { rows: [['', '', '99', '', '', '']] }, admin, 'VALIDATION');
});

test('installments: one row of «1/2» is compared as the whole transaction, «2/2» is not counted again', () => {
  const H = HDR.concat(['תשלומים']), r = ui.rows([{ name: 'a', rows: [H,
    tx('2026-12-07', 'הזמנה ' + ref(A, 'good'), 207.5, '1001').concat(['1/2']), tx('2027-01-07', 'הזמנה ' + ref(A, 'good'), 207.5, '1001').concat(['2/2'])] }]);
  assert.strictEqual(r.rows.length, 1);
  const d = run(r.rows);
  assert.strictEqual(d.totals.file, 415); assert.strictEqual(kind(d, 'DIFF').length, 0); assert.strictEqual(d.totals.matched, 1);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
