'use strict';
/**
 * בניית גרסת Cloudflare:
 *   1. cf/dist/app.mjs – כל קוד השרת (src/*.gs) עטוף כמודול, עם שכבת הנתונים וההתאמות של Cloudflare
 *   2. cf/public/      – האתר הסטטי (אותו ממשק בדיוק), מדבר עם /api באותו דומיין
 *
 *   node cf/build.js
 */
const fs = require('fs');
const path = require('path');
const { buildSite } = require('../dev/site');

const root = path.join(__dirname, '..');
const SRC = path.join(root, 'src');
// קבצים שמוחלפים בגרסת Cloudflare
const EXCLUDE = new Set(['Db.gs', 'Setup.gs', 'Maintenance.gs', 'Backup.gs', 'Retired.gs']);

function buildApp() {
  const parts = fs.readdirSync(SRC).filter((f) => f.endsWith('.gs') && !EXCLUDE.has(f)).sort()
    .map((f) => ({ name: 'src/' + f, code: fs.readFileSync(path.join(SRC, f), 'utf8') }));
  ['Db.cf.js', 'overrides.cf.js'].forEach((f) =>
    parts.push({ name: 'cf/runtime/' + f, code: fs.readFileSync(path.join(__dirname, 'runtime', f), 'utf8') }));

  const names = new Set();
  parts.forEach((p) => {
    const re = /^(?:var|function)\s+([A-Za-z_$][\w$]*)/gm;
    let m;
    while ((m = re.exec(p.code))) names.add(m[1]);
  });
  const GLOBALS = ['SpreadsheetApp', 'DriveApp', 'PropertiesService', 'CacheService', 'LockService', 'Utilities', 'MailApp',
    'UrlFetchApp', 'ScriptApp', 'Logger', 'HtmlService', 'ContentService', 'Session', 'console'];
  const out = [
    '// נוצר אוטומטית ע"י cf/build.js – אין לערוך ידנית. המקור: src/*.gs + cf/runtime/*.cf.js',
    'export function createApp(__host) {',
    '  var ' + GLOBALS.map((g) => g + ' = __host.globals.' + g).join(', ') + ';',
    parts.map((p) => '// ---- ' + p.name + '\n' + p.code).join('\n;\n'),
    '  return {',
    Array.from(names).map((n) => '    ' + n + ': typeof ' + n + ' !== "undefined" ? ' + n + ' : undefined').join(',\n'),
    '  };',
    '}',
    ''
  ].join('\n');
  fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'dist', 'app.mjs'), out);
  return names.size;
}

function buildPublic() {
  const pub = path.join(__dirname, 'public');
  fs.rmSync(pub, { recursive: true, force: true });
  fs.mkdirSync(pub, { recursive: true });
  const assets = path.join(root, 'assets');
  const pick = (...n) => n.find((f) => fs.existsSync(path.join(assets, f)));
  let logoUrl = '', sideUrl = '';
  if (fs.existsSync(assets)) {
    fs.cpSync(assets, path.join(pub, 'assets'), { recursive: true });
    const logo = pick('logo.webp', 'logo.png'), side = pick('brand-column.webp', 'brand-column.png');
    if (logo) logoUrl = 'assets/' + logo;
    if (side) sideUrl = 'assets/' + side;
  }
  const pages = path.join(root, 'pages');
  if (fs.existsSync(pages)) {
    fs.readdirSync(pages).filter((f) => f.endsWith('.html')).forEach((f) =>
      fs.writeFileSync(path.join(pub, f), fs.readFileSync(path.join(pages, f), 'utf8').split('__API_URL__').join('/api')));
  }
  fs.writeFileSync(path.join(pub, 'index.html'), buildSite({ apiUrl: '/api', title: 'מכירת עופות', logoUrl, sideUrl }));
}

if (require.main === module) {
  const n = buildApp();
  buildPublic();
  console.log('Built cf/dist/app.mjs (' + n + ' exports) and cf/public/');
}
module.exports = { buildApp, buildPublic };
