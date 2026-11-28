# מערכת מכירת עופות

מערכת הזמנות למכירות עופות תקופתיות: סל קניות, אישור הזמנה עם תפיסת מסגרת אשראי ב-Cardcom, סגירת מכירה, טבלת משקלים אישית, חיוב סופי לפי משקל בפועל, דוח Excel לכל מכירה וממשק ניהול.

מימוש לפי המסמך «אפיון מערכת מכירת עופות – גרסה מעודכנת». הטכנולוגיה: Google Apps Script (Web App), Google Sheets כמאגר נתונים, Google Drive לדוחות ולגיבויים, ו-Cardcom לסליקה.

> ⚠️ **הקוד לא נפרס ולא חובר לחשבון אמיתי.** הוא נבדק מקומית מול שירותי Google מדומים וסימולטור Cardcom. לפני חיבור ל-Cardcom (Sandbox או ייצור) חובה להשלים את האימותים שב-[docs/CARDCOM.md](docs/CARDCOM.md).

## מבנה הפרויקט

| נתיב | תוכן |
|---|---|
| `src/` | קוד ה-Apps Script (נדחף עם clasp) |
| `src/ui/` | ממשק המשתמש (HTML/CSS/JS, עברית RTL) |
| `tests/` | בדיקות מקצה לקצה ללוגיקה העסקית (Node, ללא תלויות) |
| `dev/preview.js` | שרת תצוגה מקומי – האתר המלא על המחשב, ללא Google |
| `dev/ui-smoke.js` | בדיקת ממשק בדפדפן אמיתי (Chrome headless) |
| `docs/` | ארכיטקטורה, Cardcom, תפעול, החלטות |

### שכבות (סעיף 11 באפיון)

| שכבה | קבצים |
|---|---|
| ממשק | `ui/*.html` |
| כניסה ובדיקת הרשאות | `Api.gs`, `Web.gs` |
| לוגיקה עסקית | `Sales.gs`, `Orders.gs`, `Weights.gs`, `Payments.gs`, `Auth.gs`, `Catalog.gs`, `Email.gs`, `Templates.gs`, `Scheduler.gs`, `Reports.gs` |
| נתונים | `Db.gs` + `Schema.gs` (המקום היחיד שמכיר את Sheets) |
| אינטגרציית סליקה | `Gateway.gs` (Cardcom v11 + סימולטור) |

## הרצה מקומית (ללא Google)

נדרש Node.js 18 ומעלה. אין תלויות להתקנה.

```bash
npm test                 # 34 בדיקות של הלוגיקה העסקית
npm run preview          # האתר המלא בכתובת http://localhost:8787/
npm run ui-smoke         # (כשהתצוגה רצה) בדיקת ממשק בדפדפן מקצה לקצה
```

בתצוגה המקומית:
- משתמשי הדגמה: `admin@example.test` / `Admin1234` (מנהל), `customer@example.test` / `Demo1234` (לקוח).
- הודעות דוא"ל שנשלחו מוצגות ב-`http://localhost:8787/mails`.
- **שימו לב:** `clasp create` דורס את `src/appsscript.json` בברירת מחדל של Google. אחריו מריצים `git checkout -- src/appsscript.json`.
- דף התשלום הוא סימולטור. כרטיסי בדיקה: `4580000000000000` מאושר; `4000000000000002` מאושר, אבל כל חיוב עתידי נכשל; `4000000000000069` נדחה.
- הנתונים נשמרים בזיכרון ונמחקים בכל הפעלה.

## התקנה ב-Google (סביבת פיתוח)

כל הפעולות כאן מתבצעות בחשבון Google של העסק.

1. התקנת clasp: `npm i -g @google/clasp`, ואז `clasp login`.
2. יצירת פרויקט: `clasp create --type standalone --title "מכירת עופות – dev" --rootDir src`, או העתקת `.clasp.json.example` ל-`.clasp.json` עם מזהה הסקריפט.
3. העלאת הקוד: `npm run push`.
4. בעורך Apps Script: **Project Settings → Script Properties** – הגדרת `ENV=dev` ו-`ADMIN_EMAILS` (כתובת המנהל).
5. בעורך: הרצת `setup()` ואישור ההרשאות. הפונקציה יוצרת את קובץ ה-DB, את התיקיות, את הסודות הפנימיים ואת הטריגרים.
6. **Deploy → New deployment → Web app** (או `clasp deploy`; לעדכון אותה כתובת: `clasp deploy -i <deploymentId>`): ‏Execute as: *Me*, ‏Who has access: *Anyone*. את כתובת ה-`/exec` יש לשמור ב-Script Property בשם `WEBAPP_URL`.
7. הרצת `checkConfig()` לבדיקת מצב ההגדרות (ערכי הסודות לא מוצגים).
8. כניסה לאתר והרשמה עם כתובת המנהל.

### האתר (GitHub Pages)
הדפים מוגשים מ-GitHub Pages, והשרת נשאר ב-Apps Script. כך האתר לא נתקע כשהדפדפן מחובר לכמה חשבונות Google, ואין את הפס העליון של Google.
1. ב-`site.config.json` מגדירים את כתובת ה-`/exec` של השרת (`apiUrl`).
2. לוגו: שומרים קובץ PNG בנתיב `assets/logo.png`, והוא יוצג בכותרת ובמסך הכניסה.
3. ב-GitHub: **Settings → Pages → Source: GitHub Actions**. מכאן כל דחיפה ל-`main` מריצה את הבדיקות ומפרסמת את האתר.
4. ב-Script Properties מגדירים `FRONTEND_URL` לכתובת האתר.

בנייה מקומית: `npm run build-site`, שיוצר את `site/index.html`.

### התחברות עם Google (אופציונלי)
ב-Google Cloud Console יוצרים OAuth Client מסוג *Web application*. ב-Authorized redirect URI מגדירים את כתובת האתר (`FRONTEND_URL`) בדיוק. אחר כך מגדירים את `GOOGLE_CLIENT_ID` ואת `GOOGLE_CLIENT_SECRET` ב-Script Properties. בלי ההגדרות האלה הכפתור פשוט לא מוצג.

### Script Properties

| מפתח | תיאור |
|---|---|
| `ENV` | `dev` או `prod` |
| `ADMIN_EMAILS` | כתובות מנהלים, מופרדות בפסיק. הרשאת מנהל נקבעת **רק** מכאן |
| `WEBAPP_URL` | כתובת ה-`/exec` של הפריסה (השרת) |
| `FRONTEND_URL` | כתובת האתר שהלקוחות פותחים, למשל `https://karlin-thidkat.github.io/ely/`. משמשת לקישורים בדוא"ל, לחזרה מ-Cardcom ולהתחברות עם Google |
| `CARDCOM_MODE` | `mock` (ברירת מחדל ב-dev) / `sandbox` / `production`. הערך `production` חסום כש-`ENV` אינו `prod`, וסימולטור חסום כש-`ENV=prod` |
| `CARDCOM_TERMINAL`, `CARDCOM_API_NAME`, `CARDCOM_API_PASSWORD` | פרטי המסוף. נשמרים כאן בלבד, לעולם לא בקוד ולא בגיליון |
| `CARDCOM_HOLD_WITH_TOKEN` | `true`: תפיסה נוספת בעריכת הזמנה מתבצעת בשרת עם ה-Token. `false`: הלקוח מועבר שוב לדף התשלום |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | התחברות עם Google |
| `DB_SPREADSHEET_ID`, `*_FOLDER_ID`, `PASSWORD_PEPPER`, `WEBHOOK_SECRET` | נוצרים אוטומטית ע"י `setup()` |

### סביבת ייצור
פרויקט Apps Script נפרד, קובץ DB נפרד ומסוף Cardcom נפרד (סעיף 17). הגדרת `ENV=prod` והרצת `setup()` בפרויקט הייצור. **פריסה לייצור רק לאחר אישור מפורש ובדיקות מקצה לקצה מול Cardcom Sandbox.**

## מסמכים נוספים
- [docs/DECISIONS.md](docs/DECISIONS.md): החלטות שהתקבלו במימוש, כולל הכרעה בסעיפים סותרים באפיון.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): מבנה נתונים, תהליכים, אבטחה ואמינות.
- [docs/CARDCOM.md](docs/CARDCOM.md): מה ממומש מול Cardcom ומה חובה לאמת איתם.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): תפעול שוטף, גיבוי ושחזור, מגבלות Apps Script.
