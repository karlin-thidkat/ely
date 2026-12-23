/**
 * נקודת הכניסה ב-Cloudflare.
 *   - האתר (cf/public) מוגש כקבצים סטטיים ישירות מ-Cloudflare.
 *   - /api – כל קריאות השרת (וה-Webhook של Cardcom עם ?hook=cardcom) מועברות ל-Durable Object יחיד ("main")
 *     שמחזיק את מסד הנתונים (SQLite) ומריץ את הלוגיקה העסקית – בקשה אחת בכל פעם.
 *   - משימות מתוזמנות: כל 5 דקות (tick) ופעם ביום (תחזוקה).
 */
import { DurableObject } from 'cloudflare:workers';
import { AppCore } from '../runtime/core.js';

function settingsFrom(env, origin) {
  const out = {};
  Object.keys(env).forEach((k) => { if (typeof env[k] === 'string') out[k] = env[k]; });
  if (origin) {
    if (!out.WEBAPP_URL) out.WEBAPP_URL = origin + '/api';
    if (!out.FRONTEND_URL) out.FRONTEND_URL = origin + '/';
  }
  return out;
}

export class AppDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new AppCore({
      sql: ctx.storage.sql,
      transactionSync: (fn) => ctx.storage.transactionSync(fn),
      env: settingsFrom(env, null)
    });
    this.origin = null;
    try {
      const r = ctx.storage.sql.exec("SELECT v FROM _props WHERE k = '_ORIGIN'").toArray()[0];
      if (r) this.useOrigin(r.v, false);
    } catch (e) { /* ignore */ }
  }

  useOrigin(origin, save) {
    if (!origin || origin === this.origin) return;
    this.origin = origin;
    this.core.setEnv(settingsFrom(this.env, origin));
    if (save) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO _props (k, v) VALUES ('_ORIGIN', ?)", origin);
  }

  async kick() {
    if (this.core.host.outboxDirty) {
      this.core.host.outboxDirty = false;
      const cur = await this.ctx.storage.getAlarm();
      // מייל חדש יוצא מיד – גם אם כבר נקבעה השכמה מאוחרת יותר (למשל המתנה למכסה)
      if (!cur || cur > Date.now() + 1000) await this.ctx.storage.setAlarm(Date.now() + 100);
    }
  }

  async api(params, body, origin) {
    this.useOrigin(origin, true);
    const out = await this.core.post(params, body);
    await this.kick();
    return out;
  }

  async noticeImage(id) { return this.core.noticeImage(id); }

  async tick() { await this.core.tick(); await this.kick(); }
  async daily() { await this.core.daily(); await this.kick(); }

  async alarm() {
    const more = await this.core.flushOutbox();
    // מעירים שוב רק כשההודעה הממתינה הקרובה אמורה לצאת (ולא פחות מדקה) – לא כל דקה כשהכול ממתין למכסה
    if (more) await this.ctx.storage.setAlarm(Math.max(Date.now() + 60000, this.core.nextOutboxAt()));
  }

  /** פיתוח בלבד (SHOW_MAILS=1): ההודעות האחרונות בתיבת היוצא. */
  async mails() { return this.core.recentMails(50); }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'no-store'
};

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const stub = () => env.APP.get(env.APP.idFromName('main'));

    if (url.pathname === '/api') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
      if (request.method !== 'POST' && !url.searchParams.get('hook')) return new Response('POST only', { status: 405 });
      const body = request.method === 'POST' ? await request.text() : '';
      if (body.length > 1_000_000) return new Response('too large', { status: 413 });
      const params = Object.fromEntries(url.searchParams.entries());
      // עדכון מנדרים פלוס: כותרות החתימה עוברות כפרמטרים (ערכים שהגיעו בכתובת עצמה – נמחקים)
      delete params.nts; delete params.nsig; delete params.nip; delete params.nhdr;
      if (params.hook === 'nedarim') {
        params.nts = request.headers.get('x-nedarim-timestamp') || '';
        params.nsig = request.headers.get('x-nedarim-signature') || '';
        params.nip = request.headers.get('cf-connecting-ip') || '';
        params.nhdr = [...request.headers.keys()].filter((k) => !/^(cookie|authorization)$/i.test(k)).join(',').slice(0, 500);
      }
      const out = await stub().api(params, body, url.origin);
      return new Response(out.body, { headers: Object.assign({ 'Content-Type': out.type }, SECURITY_HEADERS) });
    }

    // תמונת המודעה שבמייל הפתיחה. הכתובת לא משתנה לעולם (כל תמונה עם מזהה משלה), ולכן נשמרת במטמון
    const pic = /^\/notice\/(nim_[a-z0-9]+)\.jpg$/.exec(url.pathname);
    if (pic) {
      const key = new Request(url.origin + url.pathname), hit = await caches.default.match(key);
      if (hit) return hit;
      const data = await stub().noticeImage(pic[1]);
      if (!data) return new Response('not found', { status: 404 });
      const res = new Response(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
      ctx.waitUntil(caches.default.put(key, res.clone()));
      return res;
    }

    if (url.pathname === '/mails' && env.SHOW_MAILS === '1') {
      const list = await stub().mails();
      const html = '<meta charset="utf-8"><body dir="rtl" style="font-family:sans-serif"><h1>תיבת יוצא (' + list.length + ')</h1>' +
        list.map((m) => '<div style="border:1px solid #ccc;margin:10px;padding:10px"><b>' + esc(m.to_addr) + '</b> – ' + esc(m.subject) +
          ' <small>(' + esc(m.status) + ')</small><div>' + m.html + '</div></div>').join('');
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    const stub = env.APP.get(env.APP.idFromName('main'));
    if (event.cron === '0 1 * * *') ctx.waitUntil(stub.daily());
    else ctx.waitUntil(stub.tick());
  }
};
