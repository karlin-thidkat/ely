/**
 * שרת תצוגה מקומי לגרסת Cloudflare – אותה ליבה בדיוק (cf/runtime/core.js) מעל node:sqlite בזיכרון,
 * כך שאפשר להריץ עליה את בדיקת הממשק (dev/ui-smoke.js) בלי חשבון Cloudflare.
 *
 *   PORT=8802 node dev/preview-cf.mjs     → http://localhost:8802/
 *   /mails – תיבת היוצא
 *   CARDS=1 – מכירה נוספת בשיטת «כרטיס שמור, חיוב אחרי השקילה» (כרטיסים מדומים), עם הזמנות בכל המצבים
 * משתמשי הדגמה (מקומיים בלבד): admin@example.test / Admin1234 , customer@example.test / Demo1234 ,
 *   nophone@example.test / Demo1234 (בלי טלפון ובלי שם – כמו כניסה ראשונה עם Google)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { buildApp, buildPublic } = require('../cf/build.cjs');
const { createSql } = require('../cf/sqlite-node.cjs');
const { buildSite } = require('./site.js');
buildApp();
buildPublic();
const { AppCore } = await import('../cf/runtime/core.js');

const PORT = Number(process.env.PORT || 8802);
const ORIGIN = 'http://localhost:' + PORT;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'cf', 'public');

const db = createSql(':memory:');
const core = new AppCore({
  sql: db.sql, transactionSync: db.transactionSync, log: () => {},
  env: { ENV: 'dev', ...(process.env.CARDS ? { CARDCOM_MODE: 'off', CARD_CHARGE_MODE: 'mock' } : {}), ADMIN_EMAILS: 'admin@example.test', WEBAPP_URL: ORIGIN + '/api', FRONTEND_URL: ORIGIN + '/', MAIL_PROVIDER: 'log',
    GOOGLE_CLIENT_ID: 'preview-client-id.apps.googleusercontent.com' }
});
const A = async (action, p, t) => {
  const r = JSON.parse((await core.post({}, JSON.stringify({ a: action, p: p || {}, t }))).body);
  if (!r.ok) throw new Error(action + ': ' + JSON.stringify(r.error));
  return r.data;
};

async function seed() {
  const admin = (await A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל הדגמה', email: 'admin@example.test', password: 'Admin1234', phone: '050-1234567' })).token;
  await A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח הדגמה', email: 'customer@example.test', password: 'Demo1234', phone: '050-0000000' });
  // חשבון ותיק בלי טלפון ובלי שם מלא – לבדיקת החלון החוסם
  const np = (await A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח בלי טלפון', email: 'nophone@example.test', password: 'Demo1234', phone: '050-0000001' })).user.id;
  await core.run((app) => { app.Db.update('Customers', np, { phone: '', name: 'nophone@example.test' }); });
  await A('admin.settings.save', { settings: {
    businessName: 'מכירת עופות', subtitle: 'השחיטה המיוחדת · איגוד רבני קארלין',
    footerText: 'השחיטה המיוחדת שע"י איגוד רבני קארלין · צדקת רבי יוחנן',
    termsUrl: 'https://example.com/terms', accessibilityUrl: 'https://example.com/accessibility' } }, admin);
  const big = (await A('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 12, estWeightKg: 11 }, admin)).id;
  const P = (name, icon, price, description, sortOrder) =>
    A('admin.catalog.saveProduct', { name, icon, pricePerKg: price, description, category: 'עוף שלם ומפורק', cartonTypeId: big, sortOrder }, admin);
  await P('שלם', '🐔', 26, 'מכיל 8 מגשים', 1);
  await P('מחולק', '✂️', 26.5, 'מכיל 8 מגשים', 2);
  await P('חלקי מפורק ארוז', '📦', 30, 'ארוז · מכיל 8 מגשים', 3);
  await P('מפורק תפזורת', '🍗', 30, 'בתפזורת · מכיל 8 מגשים', 4);
  const small = (await A('admin.catalog.saveCartonType', { name: 'קרטון חלקים', maxWeightKg: 6, estWeightKg: 5 }, admin)).id;
  await A('admin.catalog.saveProduct', { name: 'חזה עוף', icon: '🥩', category: 'חלקים', description: 'ללא עור', cartonTypeId: small, pricePerKg: 54.9, sortOrder: 5 }, admin);
  await A('admin.catalog.saveProduct', { name: 'כנפיים', icon: '🍗', category: 'חלקים', cartonTypeId: small, pricePerKg: 24.9, sortOrder: 6 }, admin);
  await A('admin.catalog.saveProduct', { name: 'כבד עוף', icon: '🥘', category: 'חלקים', description: 'ארוז', soldBy: 'UNIT', unitPrice: 12.5, unitLabel: '250 גרם', sortOrder: 7 }, admin);
  await A('admin.catalog.saveStation', { name: 'תחנה צפונית', address: 'כתובת לדוגמה 1' }, admin);
  await A('admin.catalog.saveStation', { name: 'תחנה דרומית', address: 'כתובת לדוגמה 2' }, admin);
  const now = Date.now();
  const sale = await A('admin.sales.create', { name: 'מכירת הדגמה', openAt: now - 3600e3, closeAt: now + 3 * 86400e3, distributionAt: now + 5 * 86400e3, orderFee: 15 }, admin);
  await A('admin.sales.publish', { saleId: sale.id }, admin);
}
await seed();

/** הדגמת החיוב אחרי השקילה: מכירה פתוחה, ומכירה שכבר נשקלה עם הזמנה בכל מצב. */
async function seedCards() {
  const admin = (await A('auth.login', { email: 'admin@example.test', password: 'Admin1234' })).token;
  const now = Date.now(), DAY = 86400e3;
  await A('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const mk = async (name, closeAt) => {
    const id = (await A('admin.sales.create', { name, openAt: now - 3600e3, closeAt, distributionAt: now + 5 * DAY, orderFee: 15, payMode: 'CARD' }, admin)).id;
    await A('admin.sales.publish', { saleId: id }, admin);
    return id;
  };
  await mk('מכירה עם כרטיס שמור', now + 2 * DAY);
  const saleId = await mk('מכירה שנשקלה', now + DAY);
  const v = await A('admin.sales.get', { saleId }, admin), who = [];
  const home = (await A('app.boot')).stations[0].id;
  await core.run((app) => app.Db.where('Customers', (c) => c.email === 'customer@example.test').forEach((c) => app.Db.update('Customers', c.id, { stationId: home })));
  const names = ['אברהם לדוגמה', 'דוד לדוגמה', 'חיים לדוגמה', 'יוסף לדוגמה', 'לקוח הדגמה', 'משה לדוגמה', 'נתן לדוגמה', 'שלמה לדוגמה', 'ראובן לדוגמה'];
  const demo = ['ok', 'ok', 'ok', 'ok', 'ok', 'decline', 'lost', 'ok', 'ok'];
  for (let i = 0; i < names.length; i++) {
    const t = i === 4 ? (await A('auth.login', { email: 'customer@example.test', password: 'Demo1234' })).token
      : (await A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה ' + i, name: names[i], email: 'card' + i + '@example.test', password: 'Demo1234', phone: '050-100000' + i, stationId: home })).token;
    await A('shop.card.save', { consent: true, demo: demo[i] }, t);
    await A('shop.saveDraft', { saleId, items: [{ saleProductId: v.products[i % 4].id, qty: 1 + i % 2 }], stationId: v.stations[i % 2].id }, t);
    who.push({ t, id: (await A('shop.confirm', { saleId }, t)).order.id });
  }
  await A('admin.sales.closeNow', { saleId }, admin);
  await A('admin.sales.openWeightsNow', { saleId }, admin);
  for (let i = 0; i < who.length - 1; i++) {
    const o = await A('admin.orders.get', { orderId: who[i].id }, admin);
    await A('admin.weights.save', { orderId: who[i].id, weights: o.cartons.map((c, n) => ({ cartonId: c.id, weightKg: 10.4 + n * 0.7 + i / 10 })) }, admin);
  }
  await core.tick();
  await core.run((app) => app.Db.update('Orders', who[7].id, { cardAskAt: now - 4.2 * DAY }));   // לא ענה 4 ימים
  for (const i of [0, 1, 2, 5, 6]) await A('weights.finish', { orderId: who[i].id }, who[i].t);
  const w = await A('weights.get', { orderId: who[3].id }, who[3].t);
  await A('weights.report', { cartonId: w.cartons[0].id, weightKg: 9.5 }, who[3].t);
  const rows = (await A('admin.cards.list', { saleId }, admin)).rows;
  for (const i of [5, 6]) await A('admin.cards.charge', { orderId: who[i].id, expected: rows.find((r) => r.orderId === who[i].id).due }, admin);
}
if (process.env.CARDS) await seedCards();

const body = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); });
const TYPES = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

http.createServer(async (req, res) => {
  const u = new URL(req.url, ORIGIN);
  try {
    if (u.pathname === '/api') {
      const out = await core.post(Object.fromEntries(u.searchParams.entries()), req.method === 'POST' ? await body(req) : '');
      if (core.host.outboxDirty) { core.host.outboxDirty = false; core.flushOutbox(); }
      res.writeHead(200, { 'Content-Type': out.type });
      return res.end(out.body);
    }
    const pic = /^\/notice\/(nim_[a-z0-9]+)\.jpg$/.exec(u.pathname), img = pic && core.noticeImage(pic[1]);
    if (img) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.from(img, 'base64')); }
    if (u.pathname === '/mails') {
      const list = core.recentMails(50);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta charset="utf-8"><body dir="rtl"><h1>תיבת יוצא (' + list.length + ')</h1>' + list.map((m) =>
        '<div style="border:1px solid #ccc;margin:10px;padding:10px"><b>' + esc(m.to_addr) + '</b> – ' + esc(m.subject) + '<div>' + m.html + '</div></div>').join(''));
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      let extraHead = '';
      const as = u.searchParams.get('as');
      if (as === 'admin' || as === 'customer') {
        const tok = (await A('auth.login', as === 'admin' ? { email: 'admin@example.test', password: 'Admin1234' } : { email: 'customer@example.test', password: 'Demo1234' })).token;
        extraHead = '<script>try{localStorage.setItem("poultry_session",' + JSON.stringify(tok) + ')}catch(e){}</script>';
      }
      const pick = (...n) => n.find((f) => fs.existsSync(path.join(PUB, 'assets', f)));
      const logo = pick('logo.webp', 'logo.png'), side = pick('brand-column.webp', 'brand-column.png');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(buildSite({ apiUrl: '/api', logoUrl: logo ? 'assets/' + logo : '', sideUrl: side ? 'assets/' + side : '', extraHead }));
    }
    const f = path.join(PUB, path.normalize(u.pathname).replace(/^([\\/]*\.\.[\\/])+/, ''));
    if (f.startsWith(PUB) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
      return res.end(fs.readFileSync(f));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end(String(e));
  }
}).listen(PORT, () => console.log('Cloudflare-runtime preview: ' + ORIGIN + '/'));

setInterval(() => { core.tick().then(() => core.flushOutbox()).catch((e) => console.error('tick', e.message)); }, 60000);
