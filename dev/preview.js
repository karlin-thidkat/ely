'use strict';
/**
 * שרת תצוגה מקומי – מריץ את קוד השרת האמיתי (src/*.gs) מול שירותי Google מדומים בזיכרון,
 * ומגיש את האתר הסטטי בדיוק כמו ב-GitHub Pages (הדף מדבר עם השרת דרך POST ל-/exec).
 * מיועד לפיתוח והדגמה בלבד – הנתונים נמחקים בכל הפעלה.
 *
 *   node dev/preview.js           → http://localhost:8787/
 *   http://localhost:8787/mails   → הודעות הדוא"ל שנשלחו (לדוגמה קוד שחזור סיסמה)
 *
 * משתמשי הדגמה (מקומיים בלבד): admin@example.test / Admin1234 , customer@example.test / Demo1234
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { load } = require('../tests/harness');
const { buildSite } = require('./site');

const PORT = Number(process.env.PORT || 8787);
const ORIGIN = 'http://localhost:' + PORT;
const API = ORIGIN + '/exec';
const ASSETS = path.join(__dirname, '..', 'assets');

const g = load({
  props: {
    ENV: 'dev', ADMIN_EMAILS: 'admin@example.test', WEBAPP_URL: API, FRONTEND_URL: ORIGIN + '/',
    // ערכי דמה כדי שכפתור Google יוצג בתצוגה (ההתחברות עצמה לא תעבוד מקומית)
    GOOGLE_CLIENT_ID: 'preview-client-id.apps.googleusercontent.com'
  }
});
g.setup();
seed();

function seed() {
  const A = (action, p, t) => {
    const r = g.Api.handle(action, p || {}, t);
    if (!r.ok) throw new Error(action + ': ' + JSON.stringify(r.error));
    return JSON.parse(JSON.stringify(r.data));
  };
  const admin = A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל הדגמה', email: 'admin@example.test', password: 'Admin1234', phone: '050-1234567' }).token;
  A('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח הדגמה', email: 'customer@example.test', password: 'Demo1234', phone: '050-0000000' });
  A('admin.settings.save', {
    settings: {
      businessName: 'מכירת עופות', subtitle: 'השחיטה המיוחדת · איגוד רבני קארלין',
      footerText: 'השחיטה המיוחדת שע"י איגוד רבני קארלין · צדקת רבי יוחנן',
      termsUrl: 'https://example.com/terms', accessibilityUrl: 'https://example.com/accessibility'
    }
  }, admin);
  const big = A('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 12, estWeightKg: 11 }, admin).id;
  const P = (name, icon, price, description, sortOrder) =>
    A('admin.catalog.saveProduct', { name, icon, pricePerKg: price, description, category: 'עוף שלם ומפורק', cartonTypeId: big, sortOrder }, admin);
  P('שלם', '🐔', 26, 'מכיל 8 מגשים', 1);
  P('מחולק', '✂️', 26.5, 'מכיל 8 מגשים', 2);
  P('חלקי מפורק ארוז', '📦', 30, 'ארוז · מכיל 8 מגשים', 3);
  P('מפורק תפזורת', '🍗', 30, 'בתפזורת · מכיל 8 מגשים', 4);
  const small = A('admin.catalog.saveCartonType', { name: 'קרטון חלקים', maxWeightKg: 6, estWeightKg: 5 }, admin).id;
  A('admin.catalog.saveProduct', { name: 'חזה עוף', icon: '🥩', category: 'חלקים', description: 'ללא עור', cartonTypeId: small, pricePerKg: 54.9, sortOrder: 5 }, admin);
  A('admin.catalog.saveProduct', { name: 'כנפיים', icon: '🍗', category: 'חלקים', cartonTypeId: small, pricePerKg: 24.9, sortOrder: 6 }, admin);
  A('admin.catalog.saveStation', { name: 'תחנה צפונית', address: 'כתובת לדוגמה 1' }, admin);
  A('admin.catalog.saveStation', { name: 'תחנה דרומית', address: 'כתובת לדוגמה 2' }, admin);
  const now = Date.now();
  const sale = A('admin.sales.create', {
    name: 'מכירת הדגמה', openAt: now - 3600e3, closeAt: now + 3 * 86400e3, distributionAt: now + 5 * 86400e3, orderFee: 15
  }, admin);
  A('admin.sales.publish', { saleId: sale.id }, admin);
}

function loginAs(email, password) {
  return g.Util.withLock(() => g.Auth.login({ email, password })).token;
}
function body(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); });
}
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, ORIGIN);
  try {
    if (req.method === 'POST' && u.pathname === '/exec') {
      // כמו Apps Script: Webhook לפי פרמטר, אחרת קריאת API בגוף הבקשה
      const out = g.Web.post({ parameter: Object.fromEntries(u.searchParams.entries()), postData: { contents: await body(req) } });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      return res.end(out.getContent());
    }
    if (u.pathname.startsWith('/assets/')) {
      const f = path.join(ASSETS, path.normalize(u.pathname.slice('/assets/'.length)).replace(/^(\.\.[\\/])+/, ''));
      if (f.startsWith(ASSETS) && fs.existsSync(f)) {
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
        return res.end(fs.readFileSync(f));
      }
      res.writeHead(404); return res.end();
    }
    if (u.pathname === '/mails') {
      const list = g.__store.mails.slice().reverse().map((m) => '<div style="border:1px solid #ccc;margin:10px;padding:10px"><b>' +
        m.to.replace(/</g, '&lt;') + '</b> – ' + m.subject.replace(/</g, '&lt;') + '<div>' + m.htmlBody + '</div></div>').join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta charset="utf-8"><body dir="rtl"><h1>דוא"ל שנשלח (' + g.__store.mails.length + ')</h1>' + list);
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      // ?as=admin / ?as=customer – כניסה מהירה לבדיקות (בשרת התצוגה בלבד)
      let extraHead = '';
      const as = u.searchParams.get('as');
      if (as === 'admin' || as === 'customer') {
        const tok = as === 'admin' ? loginAs('admin@example.test', 'Admin1234') : loginAs('customer@example.test', 'Demo1234');
        extraHead = '<script>try{localStorage.setItem("poultry_session",' + JSON.stringify(tok) + ')}catch(e){}</script>';
      }
      const pick = (...n) => n.find((f) => fs.existsSync(path.join(ASSETS, f)));
      const logo = pick('logo.webp', 'logo.png'), side = pick('brand-column.webp', 'brand-column.png');
      const logoUrl = logo ? 'assets/' + logo : '', sideUrl = side ? 'assets/' + side : '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(buildSite({ apiUrl: API, logoUrl, sideUrl, extraHead }));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end(String(e));
  }
});

setInterval(() => { try { g.Db.reset(); g.Scheduler.run(); } catch (e) { console.error('tick', e.message); } }, 60000);

server.listen(PORT, () => {
  console.log('Preview: ' + ORIGIN + '/');
  console.log('Emails:  ' + ORIGIN + '/mails');
  console.log('Demo users (local only): admin@example.test / Admin1234 · customer@example.test / Demo1234');
});
