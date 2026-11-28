# Cardcom – מימוש ואימותים נדרשים

הקוד מבודד את כל העבודה מול Cardcom בקובץ `src/Gateway.gs`. שאר המערכת משתמשת בממשק אחיד, כך שאפשר לתקן את המימוש מול Cardcom בלי לגעת בלוגיקה העסקית.

## מצבים
- `mock`: סימולטור מקומי. ברירת המחדל בסביבת פיתוח, וחסום בייצור.
- `sandbox`: מסוף בדיקות של Cardcom.
- `production`: מותר רק כש-`ENV=prod`.

## התרחיש שמומש

| שלב | קריאה (Cardcom API v11) | הערות |
|---|---|---|
| אישור הזמנה | `LowProfile/Create` עם `Operation=CreateTokenOnly` ו-`JValidateType=5` (J5) | הלקוח מועבר לדף המאובטח. `ReturnValue` = מזהה הפעולה הפנימי |
| אימות | Webhook ← `LowProfile/GetLpResult` (שרת-לשרת) | ההזמנה מאושרת רק אחרי בדיקה ש-ReturnValue והסכום תואמים ושהתקבל Token. נתוני הדפדפן וה-Webhook לא נחשבים אמינים |
| תפיסה נוספת (הגדלת הזמנה) | `Transactions/Transaction` עם Token ו-`JParameter=5` | אם נכשל או כבוי (`CARDCOM_HOLD_WITH_TOKEN=false`), הלקוח מועבר לדף תשלום על ההפרש |
| חיוב סופי מתוך המסגרת | `Transactions/Transaction` עם Token ו-`Advanced.ApprovalNumber` של ה-J5 | לכל מסגרת עד היתרה שלה |
| חיוב מעבר למסגרת | `Transactions/Transaction` עם Token | ההפרש כשהמשקל בפועל גבוה מהמרבי |
| שחרור יתרה | **רישום בלבד** | ההנחה היא ש-J5 שלא נוצל פג אוטומטית. ראו סעיף 3 בהמשך |
| עדכון אמצעי תשלום | `LowProfile/Create` עם `CreateTokenOnly` ו-`JValidateType=2` | לאחר מכן מתבצע ניסיון חיוב אוטומטי אחד |
| זיכוי | `Transactions/RefundByTransactionId` | דורש `CARDCOM_API_PASSWORD` |

## מניעת חיוב כפול
- לכל ניסיון חיוב יש מזהה דטרמיניסטי: `chg_<הזמנה>_<מסגרת>_r<סבב>` / `chx_…` / `rty_…`. המזהה נשלח כ-`ExternalUniqTranId` יחד עם `ExternalUniqUniqTranIdResponse=true`.
- לפני כל שליחה נבדקת רשומת הפעולה: SUCCESS ← דילוג. FAILED ← אין ניסיון נוסף באותו סבב. PENDING (תשובה לא ודאית, למשל timeout) ← שליחה חוזרת עם אותו מזהה, ש-Cardcom אמורה לזהות ככפילות.
- כל הפעולות רצות תחת `LockService`.

## ✅ רשימת אימותים מול Cardcom לפני Sandbox (סעיפים 13, 18 ו-19 באפיון)
חובה לקבל מ-Cardcom אישור טכני בכתב. השדות המסומנים `VERIFY` בקוד:

1. האם `CreateTokenOnly` עם `JValidateType=5` מבצע J5 על הסכום המלא ומחזיר Token? מאיפה בתשובת `GetLpResult` לוקחים את מספר האישור של ה-J5 ואת הסכום?
2. האם חיוב עם Token ועם `ApprovalNumber` של J5 מנצל את המסגרת? האם אפשר לחייב סכום **נמוך** מה-J5, ומה קורה ליתרה?
3. **שחרור יתרת מסגרת:** האם יש קריאת API לביטול או שחרור חלקי של J5, או שהוא פג אוטומטית? אחרי כמה ימים? אם יש קריאה כזו, מממשים אותה ב-`CardcomGateway.releaseHold`.
4. האם אפשר לבצע J5 **נוסף** עם Token בלי נוכחות הכרטיס (הגדלת הזמנה)? אם לא, מגדירים `CARDCOM_HOLD_WITH_TOKEN=false`.
5. חיוב מעבר למסגרת עם Token: האם נדרש CVV או 3DS? האם צריך הסכם מיוחד?
6. מניעת כפילות: האם `ExternalUniqTranId` עם `ExternalUniqUniqTranIdResponse` מחזיר את העסקה המקורית בשליחה חוזרת?
7. Webhook: מה מבנה ההודעה? יש חתימה? מה קורה כשהשרת מחזיר 302? (Apps Script מחזיר הפניה. הקוד עמיד לניסיונות חוזרים, וגם מאמת עסקאות שלא קיבלו Webhook כל 5 דקות.)
8. קודי `ResponseCode` של עסקה שטרם הושלמה, לעומת עסקה שנדחתה, ב-`GetLpResult`.
9. זיכוי: שם נקודת הקצה והשדות (`RefundByTransactionId`, `PartialSum`).
10. האם שמירת Token בצד העסק מותרת לפי ההסכם (סעיף 15 באפיון)?

## בדיקות Sandbox שיש לבצע (סעיף 18)
הצלחה, כישלון, ביטול באמצע דף התשלום, זיכוי, Webhook שלא הגיע, Webhook כפול, תשובה לא ודאית (ניתוק רשת), הגדלה והקטנה של הזמנה, ביטול מלא, חיוב מעבר למסגרת, וכישלון חיוב ← עדכון אמצעי תשלום ← ניסיון אחד.
