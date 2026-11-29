'use strict';
/**
 * האתר ב-GitHub Pages הוחלף בהפניה לאתר החדש ב-Cloudflare.
 *   node dev/build-redirect.js   → site/index.html, site/privacy.html, site/404.html
 * קישורים ישנים (למשל ?page=weights) מועברים עם הפרמטרים שלהם, כך שהם ממשיכים לעבוד באתר החדש.
 */
const fs = require('fs');
const path = require('path');

const TARGET = 'https://orders.karlin-ofot.workers.dev/';
const out = path.join(__dirname, '..', 'site');
fs.mkdirSync(out, { recursive: true });

function page(file) {
  return '<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>המערכת עברה לכתובת חדשה</title>' +
    '<meta http-equiv="refresh" content="0; url=' + TARGET + file + '">' +
    '<script>location.replace(' + JSON.stringify(TARGET + file) + ' + location.search + location.hash);</script></head>' +
    '<body style="font-family:Arial,sans-serif;text-align:center;margin-top:60px">' +
    '<h2>המערכת עברה לכתובת חדשה</h2><p><a href="' + TARGET + file + '" style="font-size:18px">' + TARGET + file + '</a></p></body></html>';
}

fs.writeFileSync(path.join(out, 'index.html'), page(''));
fs.writeFileSync(path.join(out, '404.html'), page(''));
fs.writeFileSync(path.join(out, 'privacy.html'), page('privacy.html'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('Built redirect site → ' + TARGET);
