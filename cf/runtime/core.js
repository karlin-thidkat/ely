/**
 * ליבת הריצה בגרסת Cloudflare – משותפת ל-Durable Object, לשרת התצוגה המקומי ולבדיקות.
 *
 * כל בקשה רצה:
 *   - בלעדית (בקשה אחת בכל פעם – כמו LockService, אבל לכל הבקשות)
 *   - בתוך טרנזקציה של SQLite: או שכל השינויים נשמרים, או שאף אחד
 *   - עם "הרצה חוזרת" לקריאות חיצוניות: הקוד העסקי סינכרוני (כמו ב-Apps Script), ולכן כשהוא צריך
 *     תשובה מבחוץ (Google, Cardcom) – הניסיון מבוטל, הקריאה מתבצעת, והבקשה רצה מההתחלה כשהתשובה זמינה.
 *     הזמן והאקראיות קבועים לאורך כל הניסיונות, כך שהקוד מגיע בדיוק לאותה קריאה.
 *     כל קריאה חיצונית נרשמת ב-_fetchlog גם אם הבקשה בוטלה.
 */
import { createHost } from './shims.js';
import { createApp } from '../dist/app.mjs';
import { sendMail, googleRelays } from './mail.js';

/** תחילת היום (UTC) – המכסה היומית נספרת ממנה. */
function dayStartUtc(ms) { const d = new Date(ms); d.setUTCHours(0, 0, 0, 0); return d.getTime(); }

const ROLLBACK = { rollback: true };
const MAX_EXTERNAL_CALLS = 25;
/** חשבון Gmail שענה «מכסה» מושהה לשעה, ואז מנסים שוב. */
const RELAY_PAUSE = 3600000;

function stripQuery(url) { return String(url).split('?')[0]; }

export class AppCore {
  /**
   * o.sql, o.transactionSync – מסד הנתונים (ctx.storage ב-Cloudflare, node:sqlite מקומית)
   * o.env       – הגדרות (מחרוזות)
   * o.fetchImpl – fetch לקריאות חיצוניות
   */
  constructor(o) {
    this.tx = o.transactionSync;
    this.fetchImpl = o.fetchImpl || ((...a) => fetch(...a));
    this.log = o.log || ((...a) => console.log(...a));
    this.host = createHost({ sql: o.sql, env: o.env || {}, log: this.log, mailSink: o.mailSink });
    this.app = createApp(this.host);
    this.queue = Promise.resolve();
    this.tx(() => this.app.setup());
  }

  setEnv(env) { this.host.env = env || {}; this.app.Config.reset(); }

  /** מריץ פונקציה בלעדית (אחת בכל פעם). */
  exclusive(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** מריץ קוד עסקי: fn(app) סינכרונית. מחזיר את התוצאה. */
  run(fn) { return this.exclusive(() => this.runNow(fn)); }

  async runNow(fn) {
    const { host, app } = this;
    const seed = host.newSeed();
    const now = Date.now();
    const fetched = [];
    for (let i = 0; i <= MAX_EXTERNAL_CALLS; i++) {
      const a = host.beginAttempt(seed, fetched);
      app.Time.setNow(now);
      app.Config.reset();
      app.Db.beginAttempt();
      let result, threw = null;
      try {
        this.tx(() => {
          result = fn(app);
          if (a.need || a.mismatch) throw ROLLBACK;
        });
      } catch (e) { threw = e; }
      app.Time.setNow(null);
      if (!threw) { host.commitAttempt(); host.endAttempt(); return result; }
      app.Db.rollbackAttempt();
      host.endAttempt();
      // NeedFetch עשוי לעלות עד לכאן (הקוד מעביר אותו הלאה) – זה לא כשל אלא בקשה לקריאה חיצונית
      if (!a.need && !a.mismatch) throw threw;
      if (a.mismatch) throw new Error('Non-deterministic external call – request aborted');

      const req = a.need.req;
      const t0 = Date.now();
      let rec;
      try {
        // once – פעולה שאסור לשלוח פעמיים (חיוב כרטיס): המפתח נשמר לפני השליחה, ולכן גם נפילה באמצע לא תגרום לשליחה חוזרת
        if (req.once) host.sql.exec('INSERT INTO _once (k, ts) VALUES (?, ?)', req.once, t0);
        const r = await this.fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body === null ? undefined : req.body });
        rec = { key: a.need.key, res: { status: r.status, text: await r.text() } };
      } catch (e) {
        rec = { key: a.need.key, error: String((e && e.message) || e).slice(0, 200) };
      }
      try {
        host.sql.exec('INSERT INTO _fetchlog (ts, method, url, status, ms, error) VALUES (?, ?, ?, ?, ?, ?)',
          t0, req.method, stripQuery(req.url), rec.res ? rec.res.status : null, Date.now() - t0, rec.error || null);
      } catch (e) { /* ignore */ }
      fetched.push(rec);
    }
    throw new Error('Too many external calls in one request');
  }

  /** בקשת HTTP לכתובת /api: פרמטרים מהכתובת + גוף. מחזיר { body, type }. */
  async post(params, body) {
    const out = await this.run((app) => app.Web.post({ parameter: params || {}, postData: { contents: body || '' } }));
    return { body: out.getContent(), type: out.mime === 'application/json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' };
  }

  /** תמונת מודעה למייל הפתיחה (base64), או null. קריאה ישירה של שורה אחת, בלי לטעון את הטבלה. */
  noticeImage(id) {
    const r = this.host.sql.exec('SELECT data FROM "t_NoticeImages" WHERE id = ?', String(id)).toArray()[0];
    return r ? JSON.parse(r.data).data : null;
  }

  tick() { return this.run((app) => app.Scheduler.run()); }
  daily() { return this.run((app) => app.Scheduler.daily()); }

  /** שליחת תיבת היוצא. מחזיר true אם נשארו הודעות לנסות שוב מאוחר יותר. */
  async flushOutbox() {
    const sql = this.host.sql;
    const env = this.host.env || {};
    const now = Date.now();
    // הודעות שחיכו «עד מחר» בגלל מכסה (גרסה קודמת) – מנסים שוב עכשיו: המכסה של Google מתחדשת בהדרגה (24 שעות אחורה), לא בחצות
    sql.exec("UPDATE _outbox SET next_at = ? WHERE status = 'PENDING' AND next_at > ? AND IFNULL(via, 0) = 0 AND last_error LIKE '%quota%'", now, now + RELAY_PAUSE);
    const rows = sql.exec("SELECT * FROM _outbox WHERE status = 'PENDING' AND next_at <= ? ORDER BY IFNULL(prio, 0) DESC, id LIMIT 25", now).toArray();
    // כמה חשבונות Gmail: שולחים מהחשבון ששלח פחות ב-24 השעות האחרונות; כשהשליח עונה «מכסה» – החשבון מושהה לשעה
    // (לא עד סוף היום) ועוברים לבא בתור באותה הודעה. הגבול האמיתי הוא תשובת Google – השליח בודק את המכסה לפני כל שליחה.
    const google = String(env.MAIL_PROVIDER || '') === 'google';
    const relays = google ? googleRelays(env) : [];
    const full = {};
    // כמה נשלח מכל חשבון ב-24 השעות האחרונות – שאילתה אחת בתחילת הסבב, ומשם סופרים בזיכרון
    const sentCount = {};
    sql.exec("SELECT IFNULL(via, 1) AS v, COUNT(*) AS n FROM _outbox WHERE status = 'SENT' AND sent_at >= ? GROUP BY IFNULL(via, 1)", now - 86400000).toArray()
      .forEach((x) => { sentCount[Number(x.v)] = Number(x.n); });
    const sentBy = (i) => sentCount[i] || 0;
    const pausedUntil = (i) => { const row = sql.exec('SELECT v FROM _props WHERE k = ?', 'relayfull:' + i).toArray()[0]; const t = row ? Number(row.v) : 0; return t + RELAY_PAUSE > now ? t + RELAY_PAUSE : 0; };
    const pick = () => relays.filter((x) => !full[x.i] && !pausedUntil(x.i)).sort((a, b) => sentBy(a.i) - sentBy(b.i) || a.i - b.i)[0];
    const resumeAt = () => Math.min.apply(null, relays.map((x) => pausedUntil(x.i) || now + RELAY_PAUSE));
    let allFull = false;
    const broken = {};   // חשבון שהחזיר שגיאה שאינה מכסה בסבב הזה (סוד שגוי, תקלה) – מספר החשבון → השגיאה
    for (const r of rows) {
      let relay = null;
      const forced = r.via != null;
      if (google && forced) {
        // מייל בדיקה לחשבון מסוים – בלי מעבר לחשבון אחר
        relay = relays.find((x) => x.i === Number(r.via));
        if (!relay) { sql.exec("UPDATE _outbox SET status = 'FAILED', last_error = ? WHERE id = ?", 'חשבון ' + r.via + ' לא מוגדר (כתובת או סוד חסרים)', r.id); continue; }
      } else if (google && relays.length > 1) {
        relay = pick();
        if (!relay) { allFull = true; sql.exec('UPDATE _outbox SET next_at = ? WHERE id = ?', resumeAt(), r.id); continue; }
      }
      sql.exec("UPDATE _outbox SET status = 'SENDING' WHERE id = ?", r.id);
      let err = null, quotaHit = false;
      for (;;) {
        try { await sendMail(env, r, this.fetchImpl, relay || undefined); err = null; } catch (e) {
          err = String((e && e.message) || e).slice(0, 300);
          quotaHit = !!(e && e.quota);
          if (e && e.quota && relay && !forced) {
            full[relay.i] = true; sql.exec('INSERT OR REPLACE INTO _props (k, v) VALUES (?, ?)', 'relayfull:' + relay.i, String(Date.now()));
            const next = pick();
            if (next) { relay = next; continue; }
          } else if (relay && !forced && relays.length > 1) {
            // שגיאה אחרת בחשבון (סוד שגוי, השליח לא זמין…) – עד סוף הסבב לא שולחים ממנו, ומנסים את אותה הודעה מהחשבון הבא
            full[relay.i] = true; broken[relay.i] = err;
            const next = pick();
            if (next) { relay = next; continue; }
          }
        }
        break;
      }
      if (!err && relay) { sql.exec('UPDATE _outbox SET via = ? WHERE id = ?', relay.i, r.id); sentCount[relay.i] = sentBy(relay.i) + 1; }
      if (err) this.log('outbox #' + r.id + ' attempt ' + (Number(r.attempts || 0) + 1) + ' failed: ' + err);
      if (err && forced) {
        // מייל בדיקה: ניסיון אחד בלבד, והשגיאה מוצגת למנהל
        sql.exec("UPDATE _outbox SET status = 'FAILED', attempts = ?, last_error = ? WHERE id = ?", Number(r.attempts || 0) + 1, err, r.id);
        continue;
      }
      if (err && quotaHit) {
        // כל החשבונות הגיעו למכסה: לא נחשב ניסיון כושל – ההודעה ממתינה, ומנסים שוב בעוד שעה
        allFull = true;
        sql.exec("UPDATE _outbox SET status = 'PENDING', last_error = ?, next_at = ? WHERE id = ?", err, google && relays.length ? resumeAt() : now + RELAY_PAUSE, r.id);
        continue;
      }
      const attempts = Number(r.attempts || 0) + 1;
      if (!err) {
        sql.exec("UPDATE _outbox SET status = 'SENT', attempts = ?, sent_at = ?, last_error = NULL WHERE id = ?", attempts, Date.now(), r.id);
      } else if (attempts >= 5) {
        sql.exec("UPDATE _outbox SET status = 'FAILED', attempts = ?, last_error = ? WHERE id = ?", attempts, err, r.id);
        await this.run((app) => app.Alerts.safeRaise('EMAIL_FAILED', 'שליחת דוא"ל נכשלה לאחר ' + attempts + ' ניסיונות: ' + err, 'Email', String(r.id), null));
      } else {
        sql.exec("UPDATE _outbox SET status = 'PENDING', attempts = ?, last_error = ?, next_at = ? WHERE id = ?",
          attempts, err, Date.now() + Math.pow(2, attempts) * 60000, r.id);
      }
    }
    if (allFull) {
      // התראה בלוח הבקרה (פעם בשעה), כדי שמיילים שממתינים לא יעברו בשקט
      const waiting = Number(sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'PENDING'").toArray()[0].n);
      const hour = Math.floor(now / RELAY_PAUSE);
      await this.run((app) => {
        if (app.Db.first('Alerts', (a) => a.kind === 'EMAIL_QUOTA' && a.entityId === 'relays:' + hour)) return;
        app.Alerts.safeRaise('EMAIL_QUOTA', 'חשבונות ה-Gmail הגיעו למכסת השליחה של Google. ' + waiting + ' מיילים ממתינים בתור, והאתר ינסה לשלוח אותם שוב בעוד שעה – אין צורך לעשות דבר.', 'Email', 'relays:' + hour, null);
      });
    }
    const brokenIds = Object.keys(broken);
    if (brokenIds.length) {
      // התראה בלוח הבקרה (פעם בשעה לכל חשבון): המיילים יצאו מחשבון אחר, אבל צריך לתקן את החשבון התקול
      const hour = Math.floor(now / RELAY_PAUSE);
      await this.run((app) => brokenIds.forEach((i) => {
        if (app.Db.first('Alerts', (a) => a.kind === 'EMAIL_RELAY_ERROR' && a.entityId === 'relay' + i + ':' + hour)) return;
        app.Alerts.safeRaise('EMAIL_RELAY_ERROR', 'חשבון Gmail ' + i + ' מחזיר שגיאה ולכן המיילים נשלחים מחשבון אחר: ' + broken[i] +
          (/forbidden/.test(broken[i]) ? ' (הסוד GAS_RELAY_SECRET_' + (Number(i) === 1 ? '' : i) + ' ב-Cloudflare שונה מהסוד בפרויקט של החשבון).' : '.'), 'Email', 'relay' + i + ':' + hour, null);
      }));
    }
    const left = sql.exec("SELECT COUNT(*) AS n FROM _outbox WHERE status = 'PENDING'").toArray()[0].n;
    return Number(left) > 0;
  }

  /** מתי ההודעה הממתינה הקרובה אמורה לצאת (0 – אין) – כדי לא להעיר את האתר כל דקה סתם. */
  nextOutboxAt() {
    const row = this.host.sql.exec("SELECT MIN(next_at) AS t FROM _outbox WHERE status = 'PENDING'").toArray()[0];
    return row && row.t != null ? Number(row.t) : 0;
  }

  /** (פיתוח בלבד) ההודעות האחרונות בתיבת היוצא. */
  recentMails(limit) {
    return this.host.sql.exec('SELECT to_addr, subject, html, status, created_at FROM _outbox ORDER BY id DESC LIMIT ?', limit || 50).toArray();
  }
}
