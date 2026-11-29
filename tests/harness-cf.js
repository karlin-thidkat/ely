'use strict';
/**
 * טוען את גרסת Cloudflare (cf/dist/app.mjs + שכבת הנתונים מעל SQLite) לבדיקות – באותו ממשק כמו harness.js,
 * כך שאותן בדיקות עסקיות רצות על שתי הגרסאות:  RUNTIME=cf node tests/run.js
 */
const { buildApp } = require('../cf/build.cjs');
const { createSql } = require('../cf/sqlite-node.cjs');

function load(opts) {
  opts = opts || {};
  buildApp();
  const { createHost } = require('../cf/runtime/shims.js');
  const { createApp } = require('../cf/dist/app.mjs');
  const store = { props: Object.assign({}, opts.props || {}), mails: [], cache: {}, triggers: [] };
  const { sql } = createSql(':memory:');
  const quiet = { log() {}, error() {}, warn() {}, info() {} };
  const host = createHost({
    sql, env: store.props, log: () => {}, console: opts.verbose ? console : quiet,
    mailSink: (o) => { if (opts.mailFails) throw new Error('mail down'); store.mails.push(o); }
  });
  store.spreadsheets = host.workbooks;
  const app = createApp(host);
  app.setup();
  const g = Object.assign({}, app);
  g.__store = store;
  g.__host = host;
  g.__sql = sql;
  return g;
}

module.exports = { load };
