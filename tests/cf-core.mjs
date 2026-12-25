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

await test('password reset code jumps the queue: sent before older pending emails', async () => {
  const now = Date.now();
  for (let i = 0; i < 30; i++) db.sql.exec("INSERT INTO _outbox (to_addr, subject, html, from_name, reply_to, status, attempts, created_at, next_at) VALUES ('x@example.test', 's', 'h', '', '', 'PENDING', 0, ?, ?)", now, now);
  await ok('auth.requestReset', { email: 'c1@example.test' });
  await core.tick();
  await core.flushOutbox();
  const reset = db.sql.exec("SELECT status, prio FROM _outbox WHERE to_addr = 'c1@example.test' ORDER BY id DESC LIMIT 1").toArray()[0];
  assert.strictEqual(Number(reset.prio), 1);
  assert.strictEqual(reset.status, 'SENT', 'the code went out in the first round');
  const left = Number(db.sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'PENDING'").toArray()[0].n);
  assert.ok(left > 0, 'older emails still waiting');
  while (await core.flushOutbox()) { /* מרוקנים את התור לבדיקות הבאות */ }
  db.sql.exec("UPDATE _outbox SET status = 'SENT' WHERE status = 'PENDING'");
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

await test('saved backups: nightly after a sale event (once), manual, download, admin only', async () => {
  const same = async (id) => { const b = await ok('admin.backup.get', { id }, adminTok); return Buffer.from(b.base64, 'base64'); };
  await core.daily();
  const n0 = (await ok('admin.backup.list', {}, adminTok)).length;
  // סוגרים את האירוע לפני שעה – הלילה הבא יוצר גיבוי אחד בלבד
  await core.run((app) => { app.Db.all('Sales').forEach((s) => { if (s.status !== 'DRAFT') app.Db.update('Sales', s.id, { distributionAt: Date.now() - 7 * 3600000 }); }); });
  await core.daily(); await core.daily();
  const l = await ok('admin.backup.list', {}, adminTok);
  assert.strictEqual(l.length, n0 + 1, 'one backup per event');
  assert.ok(l[0].reason.includes('אחרי החלוקה') && l[0].size > 1000);
  const r = await ok('admin.backup.now', {}, adminTok);
  assert.strictEqual(r.list.length, n0 + 2);
  const bytes = await same(r.list[0].id);
  assert.strictEqual(bytes.slice(0, 2).toString(), 'PK');
  assert.strictEqual(bytes.length, r.list[0].size - ((3 - bytes.length % 3) % 3) , 'the parts were joined back in full');
  assert.ok(bytes.toString('utf8').includes('<sheet name="Orders"') && !bytes.toString('utf8').includes('passwordHash'));
  const cust = (await ok('auth.login', { email: 'c1@example.test', password: 'Passw0rd1' })).token;
  assert.strictEqual((await api('admin.backup.get', { id: r.list[0].id }, cust)).error.code, 'FORBIDDEN');
  assert.strictEqual((await api('admin.backup.get', { id: 999 }, adminTok)).error.code, 'NOT_FOUND');
});

await test('saved backups: large content is split and only the newest are kept', async () => {
  await ok('admin.settings.save', { settings: { backupKeep: 2 } }, adminTok);
  await core.run((app) => { for (let i = 0; i < 40; i++) app.Audit.log(null, 'BIG', 'Test', String(i), { x: 'א'.repeat(20000) }); });
  await ok('admin.backup.now', {}, adminTok);
  const l = (await ok('admin.backup.now', {}, adminTok)).list;
  assert.strictEqual(l.length, 2);
  const parts = db.sql.exec('SELECT COUNT(*) AS n, COUNT(DISTINCT backup_id) AS b FROM _backup_parts').toArray()[0];
  assert.ok(Number(parts.n) > 2 && Number(parts.b) === 2);
  const b = Buffer.from((await ok('admin.backup.get', { id: l[0].id }, adminTok)).base64, 'base64');
  assert.ok(b.length > 1000000 && b.slice(-22, -18).toString('latin1') === 'PK\x05\x06', 'complete zip');
});

await test('reset: typed confirmation required; sales data cleared, customers and catalog kept', async () => {
  const bad = await api('admin.maintenance.reset', { scope: 'sales', confirm: 'כן' }, adminTok);
  assert.strictEqual(bad.error.code, 'VALIDATION');
  const cust = await api('admin.maintenance.reset', { scope: 'sales', confirm: 'מחק הכול' }, (await ok('auth.login', { email: 'c1@example.test', password: 'Passw0rd1' })).token);
  assert.strictEqual(cust.error.code, 'FORBIDDEN');
  const custBefore = count('Customers');
  await ok('admin.maintenance.reset', { scope: 'sales', confirm: 'מחק הכול' }, adminTok);
  assert.strictEqual(count('Orders'), 0);
  assert.strictEqual((await ok('admin.backup.list', {}, adminTok)).length, 2, 'saved backups survive a reset');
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

await test('email list for the admin: customer name, the real outbox status and the sending account', async () => {
  const find = async (q) => (await ok('admin.emails.list', { limit: 500 }, adminTok)).find((r) => r.id === q);
  await ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח מיילים', email: 'mails@example.test', password: 'Passw0rd1', phone: '050-0000009' });
  await ok('auth.requestReset', { email: 'mails@example.test' });
  await core.tick();
  const tbl = db.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%EmailQueue'").toArray()[0].name;
  const q = db.sql.exec('SELECT data FROM "' + tbl + '"').toArray().map((x) => JSON.parse(x.data)).filter((x) => x.status === 'SENT' && x.outboxId > 0 && x.type !== 'ADMIN_ALERT').pop();
  assert.ok(q, 'an email that reached the outbox');
  const keep = db.sql.exec('SELECT status, via, sent_at, last_error FROM _outbox WHERE id = ?', q.outboxId).toArray()[0];
  const set = (st, via, err) => db.sql.exec('UPDATE _outbox SET status = ?, via = ?, sent_at = ?, last_error = ? WHERE id = ?', st, via, st === 'SENT' ? Date.now() : null, err, q.outboxId);
  set('SENT', 4, null);
  let r = await find(q.id);
  assert.strictEqual(r.status, 'SENT'); assert.strictEqual(r.via, 4); assert.ok(r.customerName, 'customer name'); assert.ok(r.sentAtText);
  set('PENDING', null, 'quota');
  r = await find(q.id);
  assert.strictEqual(r.status, 'PENDING', 'still waiting in the outbox – not shown as sent'); assert.strictEqual(r.via, 0); assert.strictEqual(r.sentAtText, ''); assert.strictEqual(r.lastError, 'quota');
  set('FAILED', 5, 'forbidden');
  assert.strictEqual((await find(q.id)).status, 'FAILED');
  db.sql.exec('UPDATE _outbox SET status = ?, via = ?, sent_at = ?, last_error = ? WHERE id = ?', keep.status, keep.via, keep.sent_at, keep.last_error, q.outboxId);
});

await test('admin test email: queued for the chosen account, status readable; customers cannot use it', async () => {
  const r = await ok('admin.emails.test', { to: 'probe@example.test', relay: 2 }, adminTok);
  assert.strictEqual(r.relay, 2);
  const row = db.sql.exec('SELECT via, to_addr FROM _outbox WHERE id = ?', r.id).toArray()[0];
  assert.strictEqual(row.via, 2);
  const st = await ok('admin.emails.testStatus', { id: r.id }, adminTok);
  assert.ok(st && st.status);
  const bad = await api('admin.emails.test', { to: 'not-an-email', relay: 1 }, adminTok);
  assert.strictEqual(bad.ok, false);
  const anon = await api('admin.emails.test', { to: 'probe@example.test', relay: 1 });
  assert.strictEqual(anon.ok, false);
  db.sql.exec('DELETE FROM _outbox WHERE id = ?', r.id);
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

await test('two Gmail accounts: the second sends when the first reaches its daily quota; the standalone relay script verifies signatures', async () => {
  const vm = require('node:vm');
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  // חשבון 1: השליח של האתר הישן (harness), עם מכסה קטנה
  const { load } = require('./harness.js');
  const S1 = 'relay1-' + Date.now(), S2 = 'relay2-' + Date.now();
  const gas = load({ props: { ENV: 'dev', MAIL_RELAY_SECRET: S1 } });
  gas.setup();
  let quota1 = 2;
  // חשבון 2: הקובץ העצמאי tools/mail-relay.gs, בסביבת Apps Script מדומה
  const sent2 = [];
  const props2 = { MAIL_RELAY_SECRET: S2 };
  const cache2 = {};
  const ctx = vm.createContext({
    ContentService: { createTextOutput: (t) => ({ setMimeType() { return this; }, getContent: () => t }), MimeType: { JSON: 'json' } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props2[k] || null, setProperty: (k, v) => { props2[k] = v; } }) },
    Utilities: { Charset: { UTF_8: 'utf8' }, getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (v, k) => Array.from(crypto.createHmac('sha256', k).update(v, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache2[k] || null, put: (k, v) => { cache2[k] = v; } }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (o) => sent2.push(o) },
    Logger: { log() {} }, Date, JSON, String, Math, Number
  });
  vm.runInContext(fs.readFileSync(new URL('../tools/mail-relay.gs', import.meta.url), 'utf8'), ctx);
  const R1 = 'https://script.example.test/one/exec', R2 = 'https://script.example.test/two/exec';
  const fetch2 = async (url, init) => {
    const params = Object.fromEntries(new URL(url).searchParams.entries());
    if (url.startsWith(R1)) {
      if (quota1 <= 0) return new Response(JSON.stringify({ ok: false, error: 'quota' }), { status: 200 });
      quota1--;
      return new Response(gas.Web.post({ parameter: params, postData: { contents: init.body } }).getContent(), { status: 200 });
    }
    if (url.startsWith(R2)) return new Response(ctx.doPost({ parameter: params, postData: { contents: init.body } }).getContent(), { status: 200 });
    return fakeFetch(url, init);
  };
  const db3 = createSql(':memory:');
  const env3 = Object.assign({}, env, { MAIL_PROVIDER: 'google', GAS_RELAY_URL: R1, GAS_RELAY_SECRET: S1, GAS_RELAY_URL_2: R2, GAS_RELAY_SECRET_2: S2 });
  const c3 = new AppCore({ sql: db3.sql, transactionSync: db3.transactionSync, env: env3, fetchImpl: fetch2, log: () => {} });
  const r3 = async (a, p) => JSON.parse((await c3.post({}, JSON.stringify({ a, p }))).body);
  for (let i = 1; i <= 5; i++) {
    await r3('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + i, email: 'two' + i + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i });
    await r3('auth.requestReset', { email: 'two' + i + '@example.test' });
  }
  await c3.tick();
  await c3.flushOutbox();
  const rows = db3.sql.exec('SELECT status, via FROM _outbox ORDER BY id').toArray();
  assert.ok(rows.length >= 5, 'messages queued');
  assert.ok(rows.every((x) => x.status === 'SENT'), 'all sent: ' + JSON.stringify(rows));
  assert.strictEqual(rows.filter((x) => x.via === 1).length, 2, 'first account until its quota');
  assert.strictEqual(rows.filter((x) => x.via === 2).length, rows.length - 2, 'the rest from the second account');
  assert.ok(sent2.every((m) => /@example\.test$/.test(m.to)) && sent2.length === rows.length - 2);
  // שני החשבונות במכסה – ההודעה ממתינה למחר, בלי להיחשב כישלון
  ctx.MailApp.getRemainingDailyQuota = () => 0;
  await r3('auth.requestReset', { email: 'two1@example.test' });
  await c3.tick();
  await c3.flushOutbox();
  const last = db3.sql.exec('SELECT status, attempts, next_at FROM _outbox ORDER BY id DESC LIMIT 1').toArray()[0];
  assert.strictEqual(last.status, 'PENDING');
  assert.strictEqual(Number(last.attempts), 0, 'quota is not counted as a failed attempt');
  assert.ok(Number(last.next_at) > Date.now(), 'waits for the quota to renew');
  assert.ok(Number(last.next_at) <= Date.now() + 3600000 + 5000, 'retried within an hour, not tomorrow');
  // המכסה התפנתה: חשבון שסומן «מלא» מושהה רק לשעה. סימון ישן (תחילת היום) לא חוסם, וגם 100 מיילים מקומיים לא חוסמים
  ctx.MailApp.getRemainingDailyQuota = () => 100; quota1 = 100;
  db3.sql.exec("UPDATE _props SET v = ? WHERE k LIKE 'relayfull:%'", String(Date.now() - 2 * 3600000));
  db3.sql.exec("UPDATE _outbox SET next_at = 0 WHERE status = 'PENDING'");
  await c3.flushOutbox();
  assert.strictEqual(db3.sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'PENDING'").toArray()[0].n, 0, 'sent once the pause is over');
  // חתימה שגויה – הקובץ העצמאי מסרב
  const bad = JSON.parse(ctx.doPost({ parameter: { hook: 'mail' }, postData: { contents: JSON.stringify({ ts: Date.now(), to: 'x@example.test', subject: 's', html: 'h', sig: 'abc' }) } }).getContent());
  assert.strictEqual(bad.error, 'forbidden');
  // מייל בדיקה של המנהל דרך חשבון מסוים: נשלח רק ממנו, ותוצאה אחת
  ctx.MailApp.getRemainingDailyQuota = () => 100;
  const ins = (via) => { db3.sql.exec("INSERT INTO _outbox (to_addr, subject, html, from_name, reply_to, status, attempts, created_at, next_at, via) VALUES ('t@example.test', 'test', 'x', '', '', 'PENDING', 0, 0, 0, ?)", via); return Number(db3.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id); };
  const n2 = sent2.length;
  const id2 = ins(2);
  await c3.flushOutbox();
  assert.strictEqual(db3.sql.exec('SELECT status FROM _outbox WHERE id = ?', id2).toArray()[0].status, 'SENT');
  assert.strictEqual(sent2.length, n2 + 1, 'sent from account 2');
  // חשבון 2 עם סוד שגוי – נכשל מיד עם השגיאה, בלי לעבור לחשבון 1
  c3.setEnv(Object.assign({}, env3, { GAS_RELAY_SECRET_2: 'wrong' }));
  const idBad = ins(2);
  await c3.flushOutbox();
  const rb = db3.sql.exec('SELECT status, last_error FROM _outbox WHERE id = ?', idBad).toArray()[0];
  assert.strictEqual(rb.status, 'FAILED');
  assert.ok(/forbidden/.test(rb.last_error));
  // חשבון שלישי: נכנס לשימוש כשמוגדרים כתובת וסוד; מייל בדיקה דרכו
  const { googleRelays } = await import('../cf/runtime/mail.js');
  assert.deepStrictEqual(googleRelays(Object.assign({}, env3, { GAS_RELAY_URL_3: R2 })).map((r) => r.i), [1, 2], 'no secret – not used');
  assert.deepStrictEqual(googleRelays(Object.assign({}, env3, { GAS_RELAY_URL_3: R2, GAS_RELAY_SECRET_3: S2 })).map((r) => r.i), [1, 2, 3]);
  c3.setEnv(Object.assign({}, env3, { GAS_RELAY_URL_3: R2, GAS_RELAY_SECRET_3: S2 }));
  const n3 = sent2.length, id3 = ins(3);
  await c3.flushOutbox();
  assert.strictEqual(db3.sql.exec('SELECT status FROM _outbox WHERE id = ?', id3).toArray()[0].status, 'SENT');
  assert.strictEqual(sent2.length, n3 + 1, 'sent through account 3');
  // חשבון 3 עם סוד שגוי: מיילים רגילים עוברים לחשבון אחר ונשלחים, ונוצרת התראה
  c3.setEnv(Object.assign({}, env3, { GAS_RELAY_URL_3: R2, GAS_RELAY_SECRET_3: 'wrong' }));
  db3.sql.exec("UPDATE _outbox SET via = 1 WHERE via IS NULL");
  db3.sql.exec("INSERT INTO _outbox (to_addr, subject, html, from_name, reply_to, status, attempts, created_at, next_at) VALUES ('f@example.test', 'fb', 'x', '', '', 'PENDING', 0, 0, 0)");
  const idFb = Number(db3.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id);
  // חשבון 3 שלח הכי פחות – הוא ייבחר ראשון ויחזיר forbidden
  db3.sql.exec("UPDATE _outbox SET sent_at = CASE WHEN via = 3 THEN 0 ELSE ? END WHERE status = 'SENT'", Date.now());
  await c3.flushOutbox();
  const fb = db3.sql.exec('SELECT status, via FROM _outbox WHERE id = ?', idFb).toArray()[0];
  assert.strictEqual(fb.status, 'SENT', 'fell back to another account');
  assert.notStrictEqual(fb.via, 3);
  const alerts = db3.sql.exec('SELECT data FROM "t_Alerts"').toArray().map((x) => JSON.parse(x.data)).filter((x) => x.kind === 'EMAIL_RELAY_ERROR');
  assert.strictEqual(alerts.length, 1, 'one alert for the broken account');
  assert.ok(/Gmail 3/.test(alerts[0].message) && /GAS_RELAY_SECRET_3/.test(alerts[0].message), alerts[0].message);
  // סיכום לפי חשבון במסך המיילים
  const stats = await c3.run((app) => app.Email.relayStats());
  assert.deepStrictEqual(stats.relays.map((r) => r.i), [1, 2, 3]);
  assert.ok(stats.relays.every((r) => typeof r.sent24 === 'number'));
  assert.strictEqual(stats.relays.reduce((t, r) => t + r.sent24, 0), Number(db3.sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'SENT' AND sent_at >= ?", Date.now() - 86400000).toArray()[0].n));
  assert.ok(stats.relays[0].sent24 > 0 && stats.relays[0].freesAtText, JSON.stringify(stats.relays[0]));
  // חשבון 2 לא מוגדר
  c3.setEnv(Object.assign({}, env3, { GAS_RELAY_URL_2: '' }));
  const idNo = ins(2);
  await c3.flushOutbox();
  assert.strictEqual(db3.sql.exec('SELECT status FROM _outbox WHERE id = ?', idNo).toArray()[0].status, 'FAILED');
});

await test('card charge: sent to Nedarim at most once, even when the server fails right after sending', async () => {
  const d = createSql(':memory:'), sent = [];
  let answer = null;
  const cEnv = Object.assign({}, env, { ENV: 'prod', CARDCOM_MODE: 'off', CARD_CHARGE_MODE: 'live', NEDARIM_MOSAD: '1', NEDARIM_API_VALID: 'test-only', NEDARIM_CHARGE_URL: 'https://relay.example.test/charge' });
  const c = new AppCore({ sql: d.sql, transactionSync: d.transactionSync, env: cEnv, log: () => {}, fetchImpl: async (url, init) => { sent.push({ url, body: init.body }); return answer(); } });
  const reply = (o) => () => new Response(JSON.stringify(o), { status: 200 });
  const run = (fn) => c.run((app) => app.Util.withLock(() => { const r = fn(app); app.Db.flushCache(); return r; }));
  await run((app) => {
    app.Settings.save({ id: 'system', role: 'system' }, { paymentLinkUrl: 'https://nedar.im/TEST1' });
    app.Db.insert('Sales', { id: 's1', name: 'מכירה', status: 'WEIGHTS_OPEN', payMode: 'CARD', openAt: 1, closeAt: 2 });
    ['ok', 'crash', 'net', 'no'].forEach((k) => {
      app.Db.insert('Customers', { id: 'c_' + k, name: 'לקוח בדיקה', email: k + '@example.test', phone: '0500000000', role: 'customer' });
      app.Db.insert('PaymentMethods', { customerId: 'c_' + k, token: 'tok_' + k, tokenExpiryMMYY: '1249', last4: '1111', active: true, consentAt: 1 });
      app.Db.insert('Orders', { id: 'o_' + k, saleId: 's1', customerId: 'c_' + k, status: 'CONFIRMED', weightsStatus: 'FINISHED', paymentStatus: 'CARD_READY', finalAmount: 375, cardOkAmount: 375, chargeRound: 1, items: [] });
    });
  });
  const charge = (k) => run((app) => app.Cards.charge({ id: 'adm', role: 'admin' }, { orderId: 'o_' + k, expected: 375 }));
  const good = reply({ Status: 'OK', TransactionId: '900', Confirmation: '0011', Amount: '375', LastNum: '1111' });

  answer = good;
  assert.strictEqual((await charge('ok')).state, 'CHARGED');
  assert.strictEqual(sent.length, 1);
  const q = new URLSearchParams(sent[0].body);
  assert.strictEqual(q.get('Token'), 'tok_ok'); assert.strictEqual(q.get('Amount'), '375'); assert.strictEqual(q.get('Tashloumim'), '1'); assert.strictEqual(q.get('Tokef'), '1249');
  await assert.rejects(charge('ok')); assert.strictEqual(sent.length, 1);

  // נדרים חייבו, והשרת נפל לפני שהתוצאה נשמרה: ההזמנה חזרה להיות «ממתין», ובכל זאת לא נשלח חיוב שני
  await assert.rejects(run((app) => { app.Cards.charge({ id: 'adm', role: 'admin' }, { orderId: 'o_crash', expected: 375 }); throw new Error('crash'); }));
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(await c.run((app) => app.Db.get('Orders', 'o_crash').paymentStatus), 'CARD_READY');
  assert.strictEqual((await charge('crash')).state, 'UNSURE');
  assert.strictEqual(sent.length, 2, 'not sent again');

  answer = () => { throw new Error('timeout'); };
  assert.strictEqual((await charge('net')).state, 'UNSURE');
  await assert.rejects(charge('net')); assert.strictEqual(sent.length, 3);

  answer = reply({ Status: 'Error', Message: 'סורב' });
  assert.strictEqual((await charge('no')).state, 'DECLINED');
  answer = good; assert.strictEqual((await charge('no')).state, 'CHARGED', 'after an explicit refusal a new attempt is allowed');
  assert.strictEqual(sent.length, 5);
  assert.ok(!d.sql.exec('SELECT url FROM _fetchlog').toArray().some((x) => x.url.includes('tok_')), 'no token in the log');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
