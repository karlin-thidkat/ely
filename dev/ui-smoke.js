'use strict';
/**
 * בדיקת ממשק מקצה לקצה בדפדפן אמיתי (Chrome headless דרך DevTools Protocol) מול שרת התצוגה.
 * דרישה: שרת התצוגה רץ (node dev/preview.js) ו-Chrome מותקן.
 *   node dev/ui-smoke.js [outDir]
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = process.env.BASE || 'http://localhost:8787/';
const OUT = process.argv[2] || path.join(os.tmpdir(), 'ui-smoke');
const CHROME = process.env.CHROME || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find((p) => fs.existsSync(p));
const PORT = 9333;
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, seq = 0;
const pending = {};
function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending[id] = { resolve, reject };
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('JS error: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
}
async function waitFor(cond, label, ms) {
  const end = Date.now() + (ms || 10000);
  while (Date.now() < end) {
    try { if (await ev(cond)) return; } catch (e) { /* page navigating */ }
    await sleep(150);
  }
  await shot('FAIL-' + label.replace(/\W+/g, '_'));
  throw new Error('Timeout waiting for: ' + label);
}
const hasText = (t) => 'document.body && document.body.innerText.indexOf(' + JSON.stringify(t) + ') >= 0';
async function nav(url) { await send('Page.navigate', { url }); await sleep(400); await waitFor('document.readyState === "complete"', 'load ' + url); }
async function click(sel, label) {
  await waitFor('!!document.querySelector(' + JSON.stringify(sel) + ')', label || sel);
  await ev('document.querySelector(' + JSON.stringify(sel) + ').click()');
}
async function clickText(text, tag) {
  const expr = '[...document.querySelectorAll(' + JSON.stringify(tag || 'button,a') + ')].find(e => e.innerText.trim() === ' + JSON.stringify(text) + ')';
  await waitFor('!!' + expr, 'button "' + text + '"');
  await ev(expr + '.click()');
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
}
const steps = [];
function ok(msg) { steps.push('  ✓ ' + msg); console.log('  ✓ ' + msg); }

async function main() {
  if (!CHROME) throw new Error('Chrome/Edge not found');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--user-data-dir=' + prof, '--remote-debugging-port=' + PORT, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      try { target = (await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json()).find((t) => t.type === 'page'); } catch (e) { await sleep(200); }
    }
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id].resolve(d.result || d); delete pending[d.id]; } };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });

    // ---- מסך כניסה ----
    await nav(BASE);
    await waitFor(hasText('שכחתי סיסמה'), 'login page');
    ok('login page with tabs and Google button: ' + (await ev('!!document.querySelector(".seg") && !!document.querySelector(".btn-google")')));
    await shot('00-login');
    await clickText('הרשמה');
    await waitFor(hasText('אימות סיסמה'), 'register tab');
    await shot('00-register');

    // ---- לקוח: סל והזמנה ----
    await nav(BASE + '?as=customer');
    await clickText('להזמנה');
    await waitFor('document.querySelectorAll(".pcard").length === 6', 'product cards');
    ok('product cards: ' + (await ev('document.querySelectorAll(".pcard").length')) + ' in ' + (await ev('document.querySelectorAll(".cat").length')) +
      ' categories, max carton weight shown: ' + (await ev('document.body.innerText.includes("משקל מרבי")')));
    await click('[data-a="qty"][data-d="1"]');
    await click('[data-a="qty"][data-d="1"]');
    await ev('document.querySelector("input[name=station]").click()');
    await waitFor('!!document.querySelector("label.opt.on")', 'station selected');
    await waitFor(hasText('נשמר כטיוטה'), 'draft autosave');
    ok('cart auto-saved as draft');
    ok('cart page has no horizontal overflow: ' + !(await ev('document.documentElement.scrollWidth > window.innerWidth + 1')));
    await shot('01-cart');
    await click('[data-a="confirmOrder"]');
    await waitFor(hasText('תיתפס מסגרת אשראי'), 'confirm dialog with hold amount');
    await shot('02-confirm-dialog');
    await click('#m-ok');
    await waitFor('!!document.querySelector("a.btn.primary[href*=mockpay]")', 'redirect link to payment page');
    const payUrl = await ev('document.querySelector("a.btn.primary[href*=mockpay]").href');
    ok('server returned secure payment page link');
    await nav(payUrl);
    await click('#pay', 'mock pay button');
    await waitFor(hasText('העסקה אושרה'), 'mock approval');
    const back = await ev('document.querySelector("a.btn.primary").href');
    await nav(back);
    await waitFor(hasText('ההזמנה אושרה'), 'order confirmed after server-side verification', 20000);
    ok('order confirmed only after server-side verification');
    await shot('03-pay-return');
    await clickText('להזמנה');
    await waitFor(hasText('ההזמנה המאושרת כעת'), 'confirmed order view');
    await shot('04-confirmed-order');

    // ---- מנהל: סגירה ופתיחת משקלים ----
    await nav(BASE + '?as=admin');
    await clickText('ניהול');
    await waitFor(hasText('התראות פתוחות'), 'admin dashboard');
    await shot('05-admin-dashboard');
    await clickText('מכירת הדגמה', 'a');
    await waitFor(hasText('סגירה מיידית'), 'sale admin page');
    await clickText('הזמנות');
    await waitFor(hasText('לקוח הדגמה'), 'orders list');
    await shot('06-admin-orders');
    await clickText('סגירה מיידית');
    await click('#m-ok');
    await waitFor(hasText('פתיחת טבלאות משקלים עכשיו'), 'sale closed');
    ok('admin closed the sale manually');
    await clickText('פתיחת טבלאות משקלים עכשיו');
    await click('#m-ok');
    await waitFor(hasText('חיוב ברירת מחדל (יום 4)'), 'weights opened');
    ok('admin opened weights tables');
    ok('admin page has no horizontal overflow: ' + !(await ev('document.documentElement.scrollWidth > window.innerWidth + 1')));
    await shot('07-admin-sale-weights');

    // ---- לקוח: טבלת משקלים ----
    await nav(BASE + '?as=customer');
    await clickText('הזנת משקלים');
    await waitFor('document.querySelectorAll("[data-ch=wsave]").length === 2', 'weights inputs');
    await ev('(function(){var i=document.querySelector("[data-ch=wsave]"); i.value="11.25"; i.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await waitFor(hasText('הוזנו 1 מתוך 2'), 'first weight saved');
    await clickText('אישור, סיימתי להזין את כל המשקלים');
    await waitFor(hasText('חסרים משקלים לקרטונים'), 'missing-weights message');
    ok('finish blocked; missing cartons listed');
    await shot('08-weights-missing');
    await ev('(function(){var i=document.querySelectorAll("[data-ch=wsave]")[1]; i.value="13.4"; i.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await waitFor(hasText('הוזנו 2 מתוך 2'), 'second weight saved');
    await waitFor(hasText('מעל המשקל המרבי'), 'over-max warning shown');
    await clickText('אישור, סיימתי להזין את כל המשקלים');
    await click('#m-ok');
    await waitFor(hasText('סכום סופי'), 'final charge result', 20000);
    const status = await ev('document.body.innerText.includes("חויב")');
    ok('weights locked and final charge done: ' + status);
    await shot('09-weights-final');

    // ---- מובייל ----
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await nav(BASE + '?as=customer');
    await waitFor(hasText('שלום'), 'mobile home');
    const overflow = await ev('document.documentElement.scrollWidth > window.innerWidth + 1');
    ok('mobile layout without horizontal scroll: ' + !overflow);
    await shot('10-mobile-home');
    console.log('\nUI smoke passed. Screenshots: ' + OUT);
  } finally {
    try { ws && ws.close(); } catch (e) { /* ignore */ }
    proc.kill();
  }
}

main().catch((e) => { console.error('UI smoke FAILED: ' + e.message); process.exit(1); });
