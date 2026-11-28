'use strict';
/**
 * שרת תצוגה מקומי – מריץ את קוד השרת האמיתי (src/*.gs) מול שירותי Google מדומים בזיכרון,
 * ומגיש את דפי ה-HTML האמיתיים. מיועד לפיתוח והדגמה בלבד – הנתונים נמחקים בכל הפעלה.
 *
 *   node dev/preview.js           → http://localhost:8787/exec
 *   http://localhost:8787/mails   → הודעות הדוא"ל שנשלחו (לדוגמה קוד שחזור סיסמה)
 *
 * משתמשי הדגמה (מקומיים בלבד): admin@example.test / Admin1234 , customer@example.test / Demo1234
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { load } = require('../tests/harness');

const PORT = Number(process.env.PORT || 8787);
const BASE = 'http://localhost:' + PORT + '/exec';
const UI = path.join(__dirname, '..', 'src', 'ui');

const g = load({ props: { ENV: 'dev', ADMIN_EMAILS: 'admin@example.test', WEBAPP_URL: BASE } });
g.setup();
seed();

function seed() {
  const A = (action, p, t) => {
    const r = g.Api.handle(action, p || {}, t);
    if (!r.ok) throw new Error(action + ': ' + JSON.stringify(r.error));
    return JSON.parse(JSON.stringify(r.data));
  };
  const admin = A('auth.register', { name: 'מנהל הדגמה', email: 'admin@example.test', password: 'Admin1234' }).token;
  A('auth.register', { name: 'לקוח הדגמה', email: 'customer@example.test', password: 'Demo1234', phone: '050-0000000' });
  const big = A('admin.catalog.saveCartonType', { name: 'קרטון עוף שלם', maxWeightKg: 12, estWeightKg: 10.5 }, admin).id;
  const small = A('admin.catalog.saveCartonType', { name: 'קרטון חלקים', maxWeightKg: 6, estWeightKg: 5 }, admin).id;
  A('admin.catalog.saveProduct', { name: 'עוף שלם טרי', description: '4 עופות בקרטון', cartonTypeId: big, pricePerKg: 32.9, sortOrder: 1 }, admin);
  A('admin.catalog.saveProduct', { name: 'חזה עוף', description: 'ללא עור', cartonTypeId: small, pricePerKg: 54.9, sortOrder: 2 }, admin);
  A('admin.catalog.saveProduct', { name: 'כנפיים', cartonTypeId: small, pricePerKg: 24.9, sortOrder: 3 }, admin);
  A('admin.catalog.saveStation', { name: 'תחנה צפונית', address: 'כתובת לדוגמה 1' }, admin);
  A('admin.catalog.saveStation', { name: 'תחנה דרומית', address: 'כתובת לדוגמה 2' }, admin);
  const now = Date.now();
  const sale = A('admin.sales.create', {
    name: 'מכירת הדגמה', openAt: now - 3600e3, closeAt: now + 3 * 86400e3, distributionAt: now + 5 * 86400e3, orderFee: 15
  }, admin);
  A('admin.sales.publish', { saleId: sale.id }, admin);
}

function file(name) { return fs.readFileSync(path.join(UI, name + '.html'), 'utf8'); }
// google.script.run → POST /api
const SHIM = '<script>window.google={script:{run:(function(){function mk(s,f){return{withSuccessHandler:function(x){return mk(x,f)},' +
  'withFailureHandler:function(x){return mk(s,x)},api:function(a,p,t){fetch("/api",{method:"POST",headers:{"Content-Type":"application/json"},' +
  'body:JSON.stringify({a:a,p:p,t:t})}).then(function(r){return r.json()}).then(function(r){s&&s(r)}).catch(function(e){f&&f(e)})}}}return mk(null,null)})()}};</script>';

function renderApp(boot) {
  return file('Index')
    .replace("<?!= include('ui/Styles'); ?>", () => file('Styles'))
    .replace("<?!= include('ui/App'); ?>", () => SHIM + file('App'))
    .replace('<?!= bootJson ?>', () => g.Web.bootJson(boot))
    .replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1"><title>preview</title>');   // Apps Script adds these via addMetaTag/setTitle
}
function renderMock(lp) {
  return file('MockPay')
    .replace("<?!= include('ui/Styles'); ?>", () => file('Styles'))
    .replace('<?!= lp ?>', () => lp)
    .replace('<script>', () => SHIM + '<script>')
    .replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1">');
}
function loginAs(email, password) {
  return g.Util.withLock(() => g.Auth.login({ email, password })).token;
}

function body(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const params = Object.fromEntries(u.searchParams.entries());
  try {
    if (req.method === 'POST' && u.pathname === '/api') {
      const { a, p, t } = JSON.parse(await body(req));
      const r = g.Api.handle(a, p, t);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(r));
    }
    if (req.method === 'POST' && u.pathname === '/exec') {
      g.Web.post({ parameter: params, postData: { contents: await body(req) } });
      res.writeHead(200); return res.end('OK');
    }
    if (u.pathname === '/mails') {
      const list = g.__store.mails.slice().reverse().map((m) => '<div style="border:1px solid #ccc;margin:10px;padding:10px"><b>' +
        m.to.replace(/</g, '&lt;') + '</b> – ' + m.subject.replace(/</g, '&lt;') + '<div>' + m.htmlBody + '</div></div>').join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta charset="utf-8"><body dir="rtl"><h1>דוא"ל שנשלח (' + g.__store.mails.length + ')</h1>' + list);
    }
    if (u.pathname === '/exec' || u.pathname === '/') {
      const r = g.Web.page({ parameter: params });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (r.kind === 'mockpay') return res.end(renderMock(r.lp));
      if (params.as === 'admin') r.boot.sessionToken = loginAs('admin@example.test', 'Admin1234');
      if (params.as === 'customer') r.boot.sessionToken = loginAs('customer@example.test', 'Demo1234');
      return res.end(renderApp(r.boot));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end(String(e));
  }
});

setInterval(() => { try { g.Db.reset(); g.Scheduler.run(); } catch (e) { console.error('tick', e.message); } }, 60000);

server.listen(PORT, () => {
  console.log('Preview: ' + BASE);
  console.log('Emails:  http://localhost:' + PORT + '/mails');
  console.log('Demo users (local only): admin@example.test / Admin1234 · customer@example.test / Demo1234');
});
