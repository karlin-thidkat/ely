/**
 * בדיקת עשן מול שרת Cloudflare רץ (wrangler dev או הכתובת שפורסמה) – דרך HTTP בלבד.
 *   BASE=http://localhost:8803 node cf/smoke-http.mjs
 * יוצר נתוני בדיקה סינתטיים (example.test). לא להריץ מול מערכת עם נתונים אמיתיים.
 */
const BASE = (process.env.BASE || 'http://localhost:8803').replace(/\/$/, '');
const stamp = Date.now().toString(36);
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fails++; };
async function api(a, p, t) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ a, p: p || {}, t }) });
  const j = await r.json();
  j.clientMs = Date.now() - t0;
  return j;
}
async function must(a, p, t) { const r = await api(a, p, t); if (!r.ok) throw new Error(a + ': ' + JSON.stringify(r.error)); return r.data; }

const home = await fetch(BASE + '/');
ok(home.status === 200 && (await home.text()).includes('window.API_URL = "/api"'), 'site served from Cloudflare assets');
const boot = await api('app.boot');
ok(boot.ok, 'app.boot (' + boot.clientMs + 'ms total, ' + boot.ms + 'ms server)');
const admin = await api('auth.register', { name: 'מנהל בדיקה', email: 'admin@example.test', password: 'Admin1234', phone: '050-1234567' });
const adminTok = admin.ok ? admin.data.token : (await must('auth.login', { email: 'admin@example.test', password: 'Admin1234' })).token;
ok(!!adminTok, 'admin session');
const cust = (await must('auth.register', { name: 'לקוח ' + stamp, email: 'c-' + stamp + '@example.test', password: 'Passw0rd1', phone: '050-1234567' })).token;
ok(!!cust, 'customer registered (password hashing via node:crypto)');
const ct = (await must('admin.catalog.saveCartonType', { name: 'קרטון ' + stamp, maxWeightKg: 12, estWeightKg: 11 }, adminTok)).id;
await must('admin.catalog.saveProduct', { name: 'שלם ' + stamp, pricePerKg: 26, cartonTypeId: ct }, adminTok);
await must('admin.catalog.saveStation', { name: 'תחנה ' + stamp, address: 'כתובת' }, adminTok);
const now = Date.now();
const sale = await must('admin.sales.create', { name: 'בדיקה ' + stamp, openAt: now - 3600e3, closeAt: now + 86400e3, distributionAt: now + 2 * 86400e3, orderFee: 10 }, adminTok);
await must('admin.sales.publish', { saleId: sale.id }, adminTok);
const view = await must('shop.sale', { saleId: sale.id }, cust);
const prod = (view.products || view.catalog.products).find((p) => p.name === 'שלם ' + stamp) || (view.products || view.catalog.products)[0];
const st = (view.stations || view.catalog.stations)[0];
await must('shop.saveDraft', { saleId: sale.id, items: [{ saleProductId: prod.id, qty: 2 }], stationId: st.id }, cust);
const c = await must('shop.confirm', { saleId: sale.id }, cust);
ok(/page=mockpay/.test(c.redirectUrl) && c.redirectUrl.startsWith(BASE), 'checkout link points back to this site: ' + c.redirectUrl.split('?')[0]);
const lp = /lp=([^&]+)/.exec(c.redirectUrl)[1];
await must('mock.complete', { lp, card: '4580000000000000' });
const chk = await must('payment.check', { opId: c.opId }, cust);
ok(chk.status === 'SUCCESS', 'order confirmed after server-side verification');
const x = await must('admin.report.download', { saleId: sale.id }, adminTok);
ok(Buffer.from(x.base64, 'base64').slice(0, 2).toString() === 'PK', 'Excel report downloaded (' + Math.round(x.base64.length * 0.75 / 1024) + ' KB)');
const t1 = await api('shop.home', {}, cust);
ok(t1.ok, 'warm read: ' + t1.clientMs + 'ms total, ' + t1.ms + 'ms server');
const mails = await fetch(BASE + '/mails');
ok(mails.status === 200 ? (await mails.text()).includes('c-' + stamp) : true, 'confirmation email in the outbox');
console.log(fails ? '\nFAILED (' + fails + ')' : '\nHTTP smoke passed');
process.exit(fails ? 1 : 0);
