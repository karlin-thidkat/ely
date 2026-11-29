/**
 * שליחת דוא"ל בגרסת Cloudflare. הספק נבחר בהגדרה MAIL_PROVIDER:
 *   log    – לא נשלח בפועל; נשמר בתיבת היוצא בלבד (פיתוח/בדיקות). ברירת המחדל.
 *   resend – Resend (RESEND_API_KEY כסוד, MAIL_FROM – כתובת שולח מדומיין מאומת)
 *   brevo  – Brevo (BREVO_API_KEY כסוד, MAIL_FROM – כתובת שולח מאומתת)
 * מפתחות ה-API נשמרים כסודות של Cloudflare (wrangler secret put) – לעולם לא בקוד.
 */
export async function sendMail(env, row, fetchImpl) {
  const provider = String(env.MAIL_PROVIDER || 'log');
  const from = String(env.MAIL_FROM || '');
  const name = row.from_name || '';
  if (provider === 'log') return;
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
