'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createEnv } = require('./fakes');

/** Loads every src/*.gs file into one shared V8 context (like Apps Script does). */
function load(opts) {
  const env = createEnv(opts);
  const ctx = vm.createContext(Object.assign({}, env.globals));
  const dir = path.join(__dirname, '..', 'src');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.gs') && (f !== 'Retired.gs' || (opts && opts.retired))).sort();   // Retired.gs – כיבוי האתר הישן (רק בבדיקה הייעודית)
  const code = files.map((f) => '// ---- ' + f + '\n' + fs.readFileSync(path.join(dir, f), 'utf8')).join('\n;\n');
  vm.runInContext(code, ctx, { filename: 'src-bundle.js' });
  ctx.__store = env.store;
  return ctx;
}

module.exports = { load };
