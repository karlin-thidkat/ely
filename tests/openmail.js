'use strict';
/**
 * מייל פתיחת המכירה עם מודעה: צירוף, החלפה, דוגמה למנהל ושליחה ללקוחות.
 *   node tests/openmail.js  /  RUNTIME=cf node tests/openmail.js
 * כל הנתונים סינתטיים.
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
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) { const r = call(a, p, t); assert.ok(!r.ok, a + ' should fail'); if (code) assert.strictEqual(r.error.code, code); }
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };



g.Time.setNow(at(2026, 12, 1, 10, 0));
let admin, cust, saleId, nid, img;
const JPG = '/9j/4AAQSkZJRg==', opened = () => rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED');
const up = (data) => ok('admin.openMail.upload', { saleId, data: data || JPG }, admin).id;
console.log('Running open mail tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-0000009' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  const st = ok('admin.catalog.saveStation', { name: 'ירושלים', address: 'רחוב 1' }, admin).id;
  cust = ok('auth.register', { firstName: 'לקוח', lastName: 'אחד', city: 'עיר', street: 'א 1', stationId: st, email: 'a@example.test', password: 'Passw0rd1', phone: '050-0000001' }).token;
  saleId = ok('admin.sales.create', { name: 'מכירת <טבת>', openAt: '2026-12-06T08:00', closeAt: '2026-12-08T20:00', distributionAt: '2026-12-09T18:00' }, admin).id;
  nid = ok('admin.notices.save', { name: 'מודעת טבת', body: { title: 'נפתחה', text: 'טקסט' } }, admin).id;
});
test('preview: dates, order button, placeholders for the notice; nothing is sent', () => {
  const p = ok('admin.openMail.preview', { saleId, pages: 2 }, admin);
  assert.ok(p.html.indexOf('notice:1') > 0 && p.html.indexOf('notice:2') > 0 && p.html.indexOf('notice:3') < 0);
  assert.ok(p.html.indexOf(g.Time.fmtLong(at(2026, 12, 8, 20, 0))) > 0 && p.html.indexOf(g.Time.fmtLong(at(2026, 12, 9, 18, 0))) > 0 && /להזמנה באתר/.test(p.html));
  assert.ok(p.html.indexOf('<טבת>') < 0, 'the name is escaped');
  assert.ok(ok('admin.openMail.preview', { saleId, pages: 0 }, admin).html.indexOf('<img') < 0);
  assert.strictEqual(opened().length, 0);
});
test('upload and save: only a JPEG, only by the admin, replaced images are removed', () => {
  fails('admin.openMail.upload', { saleId, data: 'PHN2Zz4=' }, admin, 'VALIDATION');
  fails('admin.openMail.upload', { saleId, data: '/9j/' + 'A'.repeat(700001) }, admin, 'VALIDATION');
  fails('admin.openMail.upload', { saleId, data: JPG }, cust);
  fails('admin.openMail.save', { saleId, noticeId: nid, images: [] }, admin, 'VALIDATION');
  fails('admin.openMail.save', { saleId, noticeId: nid, images: ['nim_none'] }, admin, 'NOT_FOUND');
  ok('admin.openMail.save', { saleId, noticeId: nid, images: [up()] }, admin);
  img = up();
  assert.strictEqual(ok('admin.openMail.save', { saleId, noticeId: nid, images: [img] }, admin).openMail.name, 'מודעת טבת');
  assert.deepStrictEqual(rows('NoticeImages').map((r) => r.id), [img]);
  assert.deepStrictEqual(ok('admin.sales.get', { saleId }, admin).openMail.images, [img]);
});
test('a sample goes only to the admin', () => {
  ok('admin.openMail.test', { saleId }, admin);
  assert.deepStrictEqual(opened().map((r) => r.to), [ADMIN]);
  assert.ok(/^דוגמה: /.test(opened()[0].subject) && opened()[0].html.indexOf('https://shop.example.test/notice/' + img + '.jpg') > 0);
});
test('opening: the customer gets the notice; afterwards it is locked', () => {
  ok('admin.sales.publish', { saleId }, admin);
  g.Time.setNow(at(2026, 12, 6, 8, 1)); tick();
  const m = opened().filter((r) => r.to === 'a@example.test');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.indexOf('/notice/' + img + '.jpg') > 0 && /בתחנה ירושלים/.test(m[0].html));
  fails('admin.openMail.save', { saleId, noticeId: '' }, admin, 'STATE');
  fails('admin.openMail.upload', { saleId, data: JPG }, admin, 'STATE');
  assert.strictEqual(rows('NoticeImages').length, 1);
});
test('without a notice the mail has no picture; removing works', () => {
  saleId = ok('admin.sales.create', { name: 'שנייה', openAt: '2026-12-16T08:00', closeAt: '2026-12-17T20:00' }, admin).id;
  ok('admin.openMail.save', { saleId, noticeId: nid, images: [up()] }, admin);
  assert.strictEqual(ok('admin.openMail.save', { saleId, noticeId: '' }, admin).openMail, null);
  assert.strictEqual(rows('NoticeImages').length, 1, 'only the picture of the first sale stays');
  ok('admin.sales.openNow', { saleId }, admin);
  assert.ok(opened().filter((r) => /שנייה/.test(r.subject) && r.to === 'a@example.test').every((r) => r.html.indexOf('<img') < 0));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
