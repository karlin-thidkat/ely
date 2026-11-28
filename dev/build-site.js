'use strict';
/**
 * בניית האתר הסטטי ל-site/index.html (משמש את GitHub Pages).
 *   node dev/build-site.js
 * כתובת השרת נלקחת מ-site.config.json (או ממשתנה הסביבה API_URL).
 */
const fs = require('fs');
const path = require('path');
const { buildSite } = require('./site');

const root = path.join(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
const apiUrl = process.env.API_URL || cfg.apiUrl;
const out = path.join(root, 'site');
fs.mkdirSync(out, { recursive: true });
// לוגו ותמונות: כל מה שבתיקייה assets/ מועתק לאתר. logo – בכותרת ובמסך הכניסה; brand-column – עמודה לצד מסך הכניסה
const assets = path.join(root, 'assets');
const pick = (...names) => names.find((n) => fs.existsSync(path.join(assets, n)));
let logoUrl = '', sideUrl = '';
if (fs.existsSync(assets)) {
  fs.cpSync(assets, path.join(out, 'assets'), { recursive: true });
  const logo = pick('logo.webp', 'logo.png');
  const side = pick('brand-column.webp', 'brand-column.png');
  if (logo) logoUrl = 'assets/' + logo;
  if (side) sideUrl = 'assets/' + side;
}
// דפים סטטיים נוספים (למשל privacy.html) מועתקים כמו שהם לשורש האתר
const pages = path.join(root, 'pages');
if (fs.existsSync(pages)) {
  fs.readdirSync(pages).filter((f) => f.endsWith('.html')).forEach((f) =>
    fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(pages, f), 'utf8').split('__API_URL__').join(apiUrl)));
}
fs.writeFileSync(path.join(out, 'index.html'), buildSite({ apiUrl, title: cfg.title, logoUrl, sideUrl }));
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('Built site/index.html → API ' + apiUrl);
