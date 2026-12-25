'use strict';
/**
 * «מודעות»: שמירה, עדכון, מחיקה והרשאות.
 *   node tests/notices.js  /  RUNTIME=cf node tests/notices.js
 */
const assert = require('assert');
const CF = process.env.RUNTIME === 'cf';
const { load } = require(CF ? './harness-cf' : './harness');
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e && e.stack || e)); }
}
const J = (x) => JSON.parse(JSON.stringify(x));
const g = load({ props: { ENV: 'dev', ADMIN_EMAILS: 'admin@example.test', WEBAPP_URL: 'https://app.test/exec' } });
if (!CF) g.setup();
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
const ok = (a, p, t) => { const r = call(a, p, t); if (!r.ok) throw new Error(a + ': ' + JSON.stringify(r.error)); return r.data; };
const code = (a, p, t) => { const r = call(a, p, t); assert.ok(!r.ok, a + ' should fail'); return r.error.code; };
const reg = (email, n) => ok('auth.register', { name: 'משתמש לדוגמה', email, password: 'Demo1234', phone: '05000000' + n, city: 'עיר', street: 'רחוב 1' }).token;
const admin = reg('admin@example.test', '01'), cust = reg('customer@example.test', '02');
const body = { date: 'פרשת לדוגמה', title: 'הודעה', text: '**שורה**\r\n* מוצר - 10 ₪\n---\nעמוד שני', sign: 'בברכה\nהחותם' };
let id;

test('רק מנהל', () => {
  ['list', 'save', 'remove'].forEach((a) => {
    assert.strictEqual(code('admin.notices.' + a, { body }), 'AUTH');
    assert.notStrictEqual(code('admin.notices.' + a, { body }, cust), 'VALIDATION');
  });
});
test('שמירה: שם ריק = הכותרת, ברירות מחדל, שורות נשמרות', () => {
  const n = ok('admin.notices.save', { body }, admin); id = n.id;
  assert.strictEqual(n.name, 'הודעה');
  assert.deepStrictEqual(n.body, { date: 'פרשת לדוגמה', title: 'הודעה', text: '**שורה**\n* מוצר - 10 ₪\n---\nעמוד שני', sign: 'בברכה\nהחותם', bh: true, shabbat: true, size: 18, align: 'center' });
});
test('עדכון לא יוצר מודעה נוספת', () => {
  ok('admin.notices.save', { id, name: 'שם חדש', body: Object.assign({}, body, { shabbat: false, size: 'large', align: 'justify' }) }, admin);
  const l = ok('admin.notices.list', {}, admin);
  assert.strictEqual(l.length, 1);
  assert.strictEqual(l[0].name, 'שם חדש');
  assert.strictEqual(l[0].body.shabbat, false); assert.strictEqual(l[0].body.size, 22); assert.strictEqual(l[0].body.align, 'justify');
});
test('גודל אות: מספר נשמר, חריג נחתך לטווח, סימני גודל לא נכנסים לשם', () => {
  const s = (size) => ok('admin.notices.save', { id, name: 'שם חדש', body: Object.assign({}, body, { size }) }, admin).body.size;
  assert.deepStrictEqual([25, 500, 1, 'x'].map(s), [25, 48, 10, 18]);
  assert.strictEqual(ok('admin.notices.save', { id, body: { title: '{r}{@https://example.test/|{130:**גדול**}} רגיל' } }, admin).name, 'גדול רגיל');
});
test('ריקה, ארוכה מדי או לא קיימת – נדחית', () => {
  assert.strictEqual(code('admin.notices.save', { name: 'א', body: { text: '  ' } }, admin), 'VALIDATION');
  assert.strictEqual(code('admin.notices.save', { name: 'א', body: { text: 'א'.repeat(40001) } }, admin), 'VALIDATION');
  assert.strictEqual(code('admin.notices.save', { id: 'ntc_none', body }, admin), 'NOT_FOUND');
});
test('תזכורת: נשמרת עם הסוג שלה, ועדכון לא משנה אותו', () => {
  const r = ok('admin.notices.save', { kind: 'REMIND', name: 'העופות הגיעו', body }, admin);
  assert.strictEqual(r.kind, 'REMIND');
  assert.strictEqual(ok('admin.notices.save', { id: r.id, name: 'עודכן', body }, admin).kind, 'REMIND');
  assert.strictEqual(ok('admin.notices.save', { id, kind: 'REMIND', name: 'שם חדש', body }, admin).kind, '', 'מודעה רגילה נשארת בלשונית שלה');
  ok('admin.notices.remove', { id: r.id }, admin);
});
test('עיר לתחנה: שמירה מרוכזת בלי לשנות פרטים אחרים, רק מנהל', () => {
  const s = ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב 1', city: 'עיר א', minCartons: 5 }, admin);
  assert.strictEqual(s.city, 'עיר א');
  assert.ok(['AUTH', 'FORBIDDEN'].includes(code('admin.catalog.saveCities', { cities: { [s.id]: 'עיר ב' } }, cust)));
  assert.strictEqual(ok('admin.catalog.saveCities', { cities: { [s.id]: ' עיר ב ' } }, admin).updated, 1);
  assert.strictEqual(ok('admin.catalog.saveCities', { cities: { [s.id]: 'עיר ב' } }, admin).updated, 0);
  const get = () => ok('admin.catalog', {}, admin).stations.find((x) => x.id === s.id);
  assert.deepStrictEqual([get().city, get().address, get().minCartons], ['עיר ב', 'רחוב 1', 5]);
  ok('admin.catalog.saveStation', { id: s.id, name: 'תחנה', address: 'רחוב 1' }, admin);
  assert.strictEqual(get().city, 'עיר ב', 'מסך ישן בלי שדה עיר לא מוחק אותה');
  assert.strictEqual(code('admin.catalog.saveCities', { cities: { none: 'א' } }, admin), 'NOT_FOUND');
});
test('איפוס נתוני מכירות לא מוחק מודעות', () => {
  g.resetSalesData();
  assert.strictEqual(ok('admin.notices.list', {}, CF ? admin : ok('auth.login', { email: 'admin@example.test', password: 'Demo1234' }).token).length, 1);
});
test('מחיקה', () => {
  const t = ok('auth.login', { email: 'admin@example.test', password: 'Demo1234' }).token;
  ok('admin.notices.remove', { id }, t);
  assert.strictEqual(ok('admin.notices.list', {}, t).length, 0);
  assert.strictEqual(code('admin.notices.remove', { id }, t), 'NOT_FOUND');
});
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
