'use strict';
/**
 * בונה את האתר הסטטי (דף אחד) מקבצי הממשק שב-src/ui: אותו App ו-Styles שמשמשים את Apps Script,
 * עם window.API_URL שמפנה לכתובת ה-/exec של השרת.
 */
const fs = require('fs');
const path = require('path');

const UI = path.join(__dirname, '..', 'src', 'ui');
const file = (name) => fs.readFileSync(path.join(UI, name + '.html'), 'utf8');

/**
 * @param {object} o
 * @param {string} o.apiUrl     כתובת השרת (Apps Script /exec)
 * @param {string} [o.title]    כותרת ראשונית (מתעדכנת לשם העסק אחרי הטעינה)
 * @param {string} [o.logoUrl]  כתובת הלוגו (assets/logo.webp)
 * @param {string} [o.sideUrl]  עמודת מיתוג לצד מסך הכניסה (assets/brand-column.webp)
 * @param {string} [o.extraHead] HTML נוסף ל-<head> (לשרת התצוגה המקומי בלבד)
 */
function buildSite(o) {
  if (!o || !/^(https?:\/\/|\/)/.test(o.apiUrl || '')) throw new Error('apiUrl is required (https://script.google.com/macros/s/.../exec or /api)');
  const head = '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    '<title>' + (o.title || 'מכירת עופות').replace(/</g, '') + '</title>' + (o.extraHead || '');
  const html = file('Index')
    .replace('<head>', () => '<head>' + head)
    .replace("<?!= include('ui/Styles'); ?>", () => file('Styles'))
    .replace(/<script>window\.BOOT = <\?!= bootJson \?>;<\/script>/, () => '<script>window.API_URL = ' + JSON.stringify(o.apiUrl) + ';' +
      (o.logoUrl ? ' window.LOGO_URL = ' + JSON.stringify(o.logoUrl) + ';' : '') +
      (o.sideUrl ? ' window.SIDE_URL = ' + JSON.stringify(o.sideUrl) + ';' : '') + '</script>')
    .replace("<?!= include('ui/App'); ?>", () => file('App'));
  if (/<\?/.test(html)) throw new Error('Unprocessed Apps Script template tag left in site');
  return html;
}

module.exports = { buildSite };
