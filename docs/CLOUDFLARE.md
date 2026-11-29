# גרסת Cloudflare (רצה במקביל לגרסת Google)

אותה מערכת בדיוק – אותו קוד עסקי (`src/*.gs`) ואותו ממשק (`src/ui`) – על תשתית Cloudflare.
גרסת Google (Apps Script + Sheets + GitHub Pages) ממשיכה לעבוד כרגיל ולא משתנה.

## איך זה בנוי

| רכיב | Google | Cloudflare |
|---|---|---|
| האתר | GitHub Pages | Workers Static Assets (`cf/public`) |
| השרת | Apps Script | Worker + Durable Object יחיד (`cf/src/worker.js`) |
| מסד נתונים | Google Sheets | SQLite בתוך ה-Durable Object (שורה = JSON) |
| נעילות | LockService | בקשה אחת בכל פעם + טרנזקציה לכל בקשה |
| דוא"ל | MailApp (Gmail) | תיבת יוצא + ספק שליחה (Resend / Brevo) |
| דוח מכירה | קובץ Sheets ב-Drive | קובץ Excel שנבנה בכל הורדה |
| גיבוי | עותק יומי ב-Drive | שחזור לכל נקודה ב-30 יום (Cloudflare) + "הורדת כל הנתונים" לאקסל |
| משימות מתוזמנות | טריגרים | Cron Triggers (כל 5 דקות + יומי) |

הקוד העסקי סינכרוני (כמו ב-Apps Script). כשהוא צריך תשובה מבחוץ (אימות Google, בעתיד Cardcom),
הבקשה מבוטלת, הקריאה מתבצעת, והבקשה רצה שוב מההתחלה עם התשובה – עם אותו זמן ואותה אקראיות,
כך שהתוצאה זהה. רק הניסיון האחרון נשמר. ראו `cf/runtime/core.js`.

קבצים:
- `cf/runtime/shims.js` – תחליפים לשירותי Google
- `cf/runtime/Db.cf.js` – שכבת הנתונים (אותו ממשק כמו `src/Db.gs`)
- `cf/runtime/overrides.cf.js` – setup, דוח Excel, גיבוי, איפוס
- `cf/build.cjs` – בונה את `cf/dist/app.mjs` ואת `cf/public`

## בדיקות

```powershell
node tests/run.js
```
```powershell
$env:RUNTIME='cf'; node tests/run.js; Remove-Item Env:RUNTIME
```
```powershell
node tests/cf-core.mjs
```

תצוגה מקומית על ליבת Cloudflare (בלי חשבון): `node dev/preview-cf.mjs` → http://localhost:8802/
במנוע של Cloudflare עצמו: `cd cf; npx wrangler dev` ואז `node cf/smoke-http.mjs`.

## העלאה לאוויר (פעם ראשונה)

1. חשבון Cloudflare חינמי (נפתח על ידי בעל המערכת).
2. התחברות מהמחשב: `cd cf` ואז `npx wrangler login` – נפתח דפדפן לאישור.
3. העלאה: `npm run deploy` – מקבלים כתובת בסגנון `https://poultry-orders.<שם>.workers.dev`.
4. הגדרת המנהלים (סוד, לא בקוד): `npx wrangler secret put ADMIN_EMAILS` ולהקליד את כתובת המנהל.
5. כניסה עם Google: ב-Google Cloud Console, בלקוח ה-OAuth הקיים, להוסיף את הכתובת החדשה
   ל-Authorized JavaScript origins. ואז `npx wrangler secret put GOOGLE_CLIENT_ID` (אותו Client ID).
6. דוא"ל דרך Google (מומלץ – חינם, בלי דומיין): גרסת Apps Script משמשת שליח (`?hook=mail`).
   - ב-Apps Script: מעדכנים את הקוד מהענף הזה ופריסה חדשה, ואז ב-Script Properties מוסיפים `MAIL_RELAY_SECRET`
     (מחרוזת אקראית ארוכה).
   - ב-Cloudflare: `MAIL_PROVIDER=google`, `GAS_RELAY_URL` = כתובת ה-/exec, ואת אותו סוד:
     `npx wrangler secret put GAS_RELAY_SECRET`.
   - הבקשה חתומה (HMAC) ותקפה 10 דקות; בלי הסוד השליח כבוי. המכסה היא מכסת Gmail של החשבון
     (כ-100 נמענים ביום בחשבון רגיל, 1,500 ב-Workspace).
7. לחלופין ספק דוא"ל חיצוני: `MAIL_PROVIDER` = `resend` או `brevo`, `MAIL_FROM` = כתובת שולח מאומתת,
   והמפתח כסוד: `npx wrangler secret put RESEND_API_KEY` (או `BREVO_API_KEY`). עד אז `MAIL_PROVIDER=log` –
   המיילים נשמרים בתיבת היוצא ולא נשלחים.

## מגבלות התוכנית החינמית (לאמת מול Cloudflare)

- 100,000 בקשות ביום, 5 מיליון קריאות שורה ו-100,000 כתיבות שורה ביום ב-SQLite, 5GB אחסון.
- 10ms זמן מעבד לבקשה בתוכנית החינמית. בבדיקות: 3–4ms לבקשה רגילה. בקשות כבדות (הורדת דוח גדול,
  טעינה ראשונה אחרי הפסקה) עלולות לעבור את זה – אם יופיעו שגיאות, Workers Paid עולה 5$ לחודש.

## מעבר מלא (בעתיד, רק בהחלטה מפורשת)

העברת נתונים קיימים מ-Sheets, שינוי הכתובת ב-Cardcom ובקישורים, ורק אחר כך כיבוי גרסת Google.
