/**
 * שליחת דוא"ל בגרסת Cloudflare. הספק נבחר בהגדרה MAIL_PROVIDER:
 *   log    – לא נשלח בפועל; נשמר בתיבת היוצא בלבד (פיתוח/בדיקות). ברירת המחדל.
 *   resend – Resend (RESEND_API_KEY כסוד, MAIL_FROM – כתובת שולח מדומיין מאומת)
 *   brevo  – Brevo (BREVO_API_KEY כסוד, MAIL_FROM – כתובת שולח מאומתת)
 *   google – דרך גרסת Apps Script הקיימת (Gmail של בעל המערכת): GAS_RELAY_URL = כתובת ה-/exec,
 *            GAS_RELAY_SECRET כסוד – אותו ערך כמו MAIL_RELAY_SECRET ב-Script Properties.
 *            חשבונות Gmail נוספים (אופציונלי, עד 6): GAS_RELAY_URL_N + GAS_RELAY_SECRET_N (N = 2, 3, …) – נשלח מהם כשחשבון מגיע למכסה
 *            (MAIL_RELAY_DAILY לכל חשבון, ברירת מחדל 100). ראו tools/mail-relay.gs.
 * מפתחות ה-API נשמרים כסודות של Cloudflare (wrangler secret put) – לעולם לא בקוד.
 */
import { createHmac } from 'node:crypto';

/** חשבונות ה-Gmail המוגדרים (שליחים של Apps Script), לפי הסדר. */
export const MAX_RELAYS = 6;
export function googleRelays(env) {
  const out = [];
  if (env.GAS_RELAY_URL) out.push({ i: 1, url: env.GAS_RELAY_URL, secret: env.GAS_RELAY_SECRET });
  // חשבון נוסף נכנס לשימוש רק כשגם הכתובת וגם הסוד מוגדרים
  for (let i = 2; i <= MAX_RELAYS; i++) {
    if (env['GAS_RELAY_URL_' + i] && env['GAS_RELAY_SECRET_' + i]) out.push({ i, url: env['GAS_RELAY_URL_' + i], secret: env['GAS_RELAY_SECRET_' + i] });
  }
  return out;
}

/** relay – לספק google: איזה חשבון (מ-googleRelays); בלי – הראשון. */
export async function sendMail(env, row, fetchImpl, relay) {
  const provider = String(env.MAIL_PROVIDER || 'log');
  const from = String(env.MAIL_FROM || '');
  const name = row.from_name || '';
  if (provider === 'log') return;
  if (provider === 'google') return sendViaGoogle(env, row, fetchImpl, relay || googleRelays(env)[0]);
  if (!from) throw new Error('MAIL_FROM is not configured');
  let res;
  if (provider === 'resend') {
    if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured');
    const body = { from: name ? name + ' <' + from + '>' : from, to: [row.to_addr], subject: row.subject, html: row.html };
    if (row.reply_to) body.reply_to = row.reply_to;
    res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
  } else if (provider === 'brevo') {
    if (!env.BREVO_API_KEY) throw new Error('BREVO_API_KEY is not configured');
    const body = { sender: { email: from, name: name || undefined }, to: [{ email: row.to_addr }], subject: row.subject, htmlContent: row.html };
    if (row.reply_to) body.replyTo = { email: row.reply_to };
    res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body)
    });
  } else {
    throw new Error('Unknown MAIL_PROVIDER ' + provider);
  }
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
}

async function sendViaGoogle(env, row, fetchImpl, relay) {
  if (!relay || !relay.url || !relay.secret) throw new Error('GAS_RELAY_URL / GAS_RELAY_SECRET are not configured' + (relay && relay.i > 1 ? ' (' + relay.i + ')' : ''));
  const ts = Date.now();
  const sig = createHmac('sha256', String(relay.secret))
    .update([String(ts), String(row.to_addr), String(row.subject), String(row.html)].join(String.fromCharCode(10)), 'utf8').digest('hex');
  const url = relay.url + (relay.url.indexOf('?') >= 0 ? '&' : '?') + 'hook=mail';
  const res = await fetchImpl(url, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, redirect: 'follow',
    body: JSON.stringify({ ts, to: row.to_addr, subject: row.subject, html: row.html, name: row.from_name || '', replyTo: row.reply_to || '', sig })
  });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { j = null; }
  if (!j || !j.ok) {
    const err = new Error('Google relay ' + relay.i + ': ' + (j ? j.error : 'HTTP ' + res.status + ' ' + text.slice(0, 120)));
    // המכסה היומית של החשבון נגמרה (תשובת השליח, או השגיאה של Google עצמה)
    if ((j && j.error === 'quota') || /too many times|quota/i.test(text)) err.quota = true;
    throw err;
  }
}
