/**
 * בדיקות לליבת גרסת Cloudflare (cf/runtime/core.js): הרצה חוזרת לקריאות חיצוניות, טרנזקציות,
 * תיבת דואר יוצא, הורדת Excel, ייצוא נתונים ואיפוס. כל הנתונים סינתטיים (example.test).
 *   node tests/cf-core.mjs
 */
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { buildApp } = require('../cf/build.cjs');
const { createSql } = require('../cf/sqlite-node.cjs');
buildApp();
const { AppCore } = await import('../cf/runtime/core.js');

const results = [];
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; results.push('  ✓ ' + name); }
  catch (e) { failed++; results.push('  ✗ ' + name + '\n      ' + String(e && e.stack || e).split('\n').slice(0, 5).join('\n      ')); }
}

const CID = 'test-client.apps.googleusercontent.com';
const ADMIN = 'admin@example.test';
const env = { ENV: 'dev', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.example.test/api', FRONTEND_URL: 'https://app.example.test/', GOOGLE_CLIENT_ID: CID, MAIL_PROVIDER: 'log' };
let tokenInfo = null;
const calls = [];
let mailFail = false;
async function fakeFetch(url, init) {
  calls.push({ url, init });
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return new Response(JSON.stringify(tokenInfo), { status: 200 });
  }
  if (url.startsWith('https://api.resend.com/')) {
    return mailFail ? new Response('down', { status: 503 }) : new Response('{"id":"x"}', { status: 200 });
  }
  throw new Error('unexpected fetch ' + url);
}
const db = createSql(':memory:');
const core = new AppCore({ sql: db.sql, transactionSync: db.transactionSync, env, fetchImpl: fakeFetch, log: () => {} });
const api = async (a, p, t) => JSON.parse((await core.post({}, JSON.stringify({ a, p: p || {}, t }))).body);
const ok = async (a, p, t) => { const r = await api(a, p, t); if (!r.ok) throw new Error(a + ': ' + JSON.stringify(r.error)); return r.data; };
const count = (table) => Number(db.sql.exec('SELECT COUNT(*) AS n FROM "t_' + table + '"').toArray()[0].n);

let adminTok, saleId;

await test('setup: tables and internal secrets exist; boot works over /api', async () => {
  assert.ok(count('Customers') === 0);
  const props = db.sql.exec('SELECT k FROM _props').toArray().map((r) => r.k);
  assert.ok(props.includes('PASSWORD_PEPPER') && props.includes('WEBHOOK_SECRET'));
  const boot = await ok('app.boot');
  assert.strictEqual(boot.googleClientId, CID);
  assert.strictEqual(boot.mockPayments, true);
});

await test('registration + email goes to the outbox after commit, flushed by the sender', async () => {
  adminTok = (await ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' })).token;
  await ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח בדיקה', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-1234567' });
  await ok('auth.requestReset', { email: 'c1@example.test' });
  await core.tick();
  const pending = db.sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'PENDING'").toArray()[0].n;
  assert.ok(Number(pending) >= 1, 'reset code queued in the outbox');
  assert.strictEqual(await core.flushOutbox(), false);
  assert.ok(core.recentMails(5).every((m) => m.status === 'SENT'));
});

await test('mail provider failure → retried later, then FAILED with an admin alert', async () => {
  core.setEnv(Object.assign({}, env, { MAIL_PROVIDER: 'resend', MAIL_FROM: 'noreply@example.test', RESEND_API_KEY: 'test-key' }));
  mailFail = true;
  await ok('auth.requestReset', { email: 'c1@example.test' });
  await core.tick();
  for (let i = 0; i < 5; i++) {
    await core.flushOutbox();
    db.sql.exec("UPDATE _outbox SET next_at = 0 WHERE status = 'PENDING'");
  }
  const last = db.sql.exec('SELECT status, attempts FROM _outbox ORDER BY id DESC LIMIT 1').toArray()[0];
  assert.strictEqual(last.status, 'FAILED');
  assert.strictEqual(Number(last.attempts), 5);
  const alerts = await ok('admin.alerts.list', {}, adminTok);
  assert.ok(alerts.some((a) => a.kind === 'EMAIL_FAILED'));
  mailFail = false;
  core.setEnv(env);
});

await test('Google sign-in through the replay mechanism (external call made once, request re-run with the answer)', async () => {
  const base = { aud: CID, iss: 'https://accounts.google.com', exp: String(Math.floor(Date.now() / 1000) + 600), email_verified: 'true' };
  tokenInfo = Object.assign({}, base, { sub: 'g-1', email: 'newgoogle@example.test', name: 'לקוח גוגל' });
  calls.length = 0;
  const before = count('Customers');
  const r = await ok('auth.googleIdToken', { credential: 'aaa.bbb.ccc' });
  assert.ok(r.token && r.user.email === 'newgoogle@example.test' && r.user.hasGoogle);
  assert.strictEqual(calls.length, 1, 'Google was called exactly once');
  assert.strictEqual(count('Customers'), before + 1, 'exactly one customer created (the aborted attempt left nothing)');
  const me = await ok('app.boot', {}, r.token);
  assert.strictEqual(me.user.email, 'newgoogle@example.test', 'session token from the final attempt is valid');
  tokenInfo = Object.assign({}, base, { sub: 'g-2', email: 'c1@example.test' });
  const link = await ok('auth.googleIdToken', { credential: 'aaa.bbb.ccc' });
  assert.ok(link.linkToken && !link.token, 'existing password account is not taken over');
  tokenInfo = Object.assign({}, base, { sub: 'g-3', email: 'x@example.test', aud: 'someone-else' });
  const bad = await api('auth.googleIdToken', { credential: 'aaa.bbb.ccc' });
  assert.strictEqual(bad.error.code, 'GOOGLE');
  const log = db.sql.exec('SELECT url FROM _fetchlog').toArray();
  assert.ok(log.length >= 3 && log.every((x) => x.url.indexOf('?') < 0), 'external calls logged without the token');
});

await test('a crash inside a request rolls back everything it wrote (DB and memory)', async () => {
  const before = count('Stations');
  await assert.rejects(core.run((app) => {
    app.Db.insert('Stations', { name: 'תחנה זמנית', active: true });
    throw new Error('boom');
  }), /boom/);
  assert.strictEqual(count('Stations'), before, 'nothing saved');
  const n = await core.run((app) => app.Db.all('Stations').length);
  assert.strictEqual(n, before, 'in-memory table reloaded');
});

await test('full sale with mock payments; Excel report download is a real xlsx with 8 sheets and no tokens', async () => {
  const ct = (await ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 12, estWeightKg: 11 }, adminTok)).id;
  await ok('admin.catalog.saveProduct', { name: 'שלם', pricePerKg: 26, cartonTypeId: ct }, adminTok);
  await ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, adminTok);
  const now = Date.now();
  const sale = await ok('admin.sales.create', { name: 'מכירת בדיקה', openAt: now - 3600e3, closeAt: now + 86400e3, distributionAt: now + 2 * 86400e3, orderFee: 10 }, adminTok);
  saleId = sale.id;
  await ok('admin.sales.publish', { saleId }, adminTok);
  const cust = (await ok('auth.login', { email: 'c1@example.test', password: 'Passw0rd1' })).token;
  const view = await ok('shop.sale', { saleId }, cust);
  const prod = (view.products || view.catalog.products)[0];
  const station = (view.stations || view.catalog.stations)[0];
  await ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod.id, qty: 2 }], stationId: station.id }, cust);
  const c = await ok('shop.confirm', { saleId }, cust);
  const lp = /lp=([^&]+)/.exec(c.redirectUrl)[1];
  await ok('mock.complete', { lp, card: '4580000000000000' });
  const chk = await ok('payment.check', { opId: c.opId }, cust);
  assert.strictEqual(chk.status, 'SUCCESS');
  const x = await ok('admin.report.download', { saleId }, adminTok);
  assert.ok(/\.xlsx$/.test(x.filename));
  const bytes = Buffer.from(x.base64, 'base64');
  assert.strictEqual(bytes.slice(0, 2).toString(), 'PK', 'zip container');
  const text = bytes.toString('utf8');
  ['הזמנות ולקוחות', 'ריכוז לפי תחנות', 'משקלים וחיובים סופיים', 'קופה – מכירות מזדמנות'].forEach((n) => assert.ok(text.includes(n), 'sheet ' + n));
  assert.strictEqual((text.match(/<sheet name=/g) || []).length, 8);
  assert.ok(text.includes('לקוח'), 'customer name in the report');
  assert.ok(!text.includes('mtok_'), 'no card tokens');
  assert.ok(!text.includes('c1@example.test'), 'no customer contact details');
});

await test('backup export: every table as a sheet, without password hashes or tokens', async () => {
  const x = await ok('admin.backup.export', {}, adminTok);
  const text = Buffer.from(x.base64, 'base64').toString('utf8');
  assert.ok(text.includes('<sheet name="Orders"') && text.includes('<sheet name="Customers"'));
  assert.ok(!text.includes('passwordHash') && !text.includes('mtok_'));
});

await test('reset: typed confirmation required; sales data cleared, customers and catalog kept', async () => {
  const bad = await api('admin.maintenance.reset', { scope: 'sales', confirm: 'כן' }, adminTok);
  assert.strictEqual(bad.error.code, 'VALIDATION');
  const cust = await api('admin.maintenance.reset', { scope: 'sales', confirm: 'מחק הכול' }, (await ok('auth.login', { email: 'c1@example.test', password: 'Passw0rd1' })).token);
  assert.strictEqual(cust.error.code, 'FORBIDDEN');
  const custBefore = count('Customers');
  await ok('admin.maintenance.reset', { scope: 'sales', confirm: 'מחק הכול' }, adminTok);
  assert.strictEqual(count('Orders'), 0);
  assert.strictEqual(count('Sales'), 0);
  assert.strictEqual(count('Customers'), custBefore);
  assert.ok(count('Products') > 0);
  assert.strictEqual((await ok('admin.sales.list', {}, adminTok)).length, 0, 'memory agrees with the database');
});

await test('requests are serialized: concurrent confirms cannot interleave', async () => {
  const order = [];
  await Promise.all([
    core.run(() => { order.push('a1'); return 1; }).then(() => order.push('a2')),
    core.run(() => { order.push('b1'); return 2; }).then(() => order.push('b2'))
  ]);
  assert.deepStrictEqual(order.slice(0, 1), ['a1']);
  assert.ok(order.indexOf('b1') > order.indexOf('a1'));
});

await test('mail via Google: Cloudflare → signed request → the real Apps Script relay → MailApp', async () => {
  const { load } = require('./harness.js');
  const SECRET = 'relay-test-secret-' + Date.now();
  const gas = load({ props: { ENV: 'dev', MAIL_RELAY_SECRET: SECRET } });
  gas.setup();
  const RELAY = 'https://script.example.test/exec';
  let relayCalls = 0;
  const relayFetch = async (url, init) => {
    if (url.startsWith(RELAY)) {
      relayCalls++;
      const params = Object.fromEntries(new URL(url).searchParams.entries());
      const out = gas.Web.post({ parameter: params, postData: { contents: init.body } }).getContent();
      return new Response(out, { status: 200 });
    }
    return fakeFetch(url, init);
  };
  const db2 = createSql(':memory:');
  const env2 = Object.assign({}, env, { MAIL_PROVIDER: 'google', GAS_RELAY_URL: RELAY, GAS_RELAY_SECRET: SECRET });
  const c2 = new AppCore({ sql: db2.sql, transactionSync: db2.transactionSync, env: env2, fetchImpl: relayFetch, log: () => {} });
  const r2 = async (a, p) => JSON.parse((await c2.post({}, JSON.stringify({ a, p }))).body);
  await r2('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח בדיקה', email: 'relay@example.test', password: 'Passw0rd1', phone: '050-1234567' });
  await r2('auth.requestReset', { email: 'relay@example.test' });
  await c2.tick();
  await c2.flushOutbox();
  assert.ok(relayCalls >= 1, 'relay called');
  assert.ok(gas.__store.mails.some((m) => m.to === 'relay@example.test'), 'Gmail (MailApp) received the message');
  assert.ok(c2.recentMails(5).every((m) => m.status === 'SENT'));
  // wrong secret → rejected by Apps Script, kept for retry (not lost)
  c2.setEnv(Object.assign({}, env2, { GAS_RELAY_SECRET: 'wrong' }));
  const before = gas.__store.mails.length;
  await r2('auth.requestReset', { email: 'relay@example.test' });
  await c2.tick();
  await c2.flushOutbox();
  assert.strictEqual(gas.__store.mails.length, before, 'forged request not sent');
  const last = db2.sql.exec('SELECT status, last_error FROM _outbox ORDER BY id DESC LIMIT 1').toArray()[0];
  assert.strictEqual(last.status, 'PENDING');
  assert.ok(/forbidden/.test(last.last_error));
  // Apps Script without the secret configured → relay disabled
  delete gas.__store.props.MAIL_RELAY_SECRET; gas.Config.reset();
  const off = JSON.parse(gas.Web.post({ parameter: { hook: 'mail' }, postData: { contents: '{}' } }).getContent());
  assert.strictEqual(off.error, 'disabled');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
