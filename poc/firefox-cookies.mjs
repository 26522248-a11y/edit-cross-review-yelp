#!/usr/bin/env node
/**
 * Read Yelp cookies from a GPM Firefox profile DB (sanitized helper).
 *
 * Usage:
 *   node firefox-cookies.mjs <path-to-cookies.sqlite> [--values]
 *
 * Without --values, prints cookie names/lengths/domains only.
 * With --values, prints the actual values (SECRET; do not paste into reports).
 *
 * Before running, copy cookies.sqlite, cookies.sqlite-shm and cookies.sqlite-wal
 * from the Firefox profile to a writable folder; Firefox may keep them locked.
 */
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.argv[2];
const withValues = process.argv.includes('--values');
if (!dbPath) {
  console.error('Usage: node firefox-cookies.mjs <cookies.sqlite> [--values]');
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
const rows = db.prepare(
  "SELECT name, value, host, path, expiry, isHttpOnly, isSecure FROM moz_cookies WHERE host LIKE '%yelp%'"
).all();

const out = [];
for (const r of rows) {
  const item = {
    host: r.host,
    name: r.name,
    path: r.path,
    expires: r.expiry,
    httpOnly: !!r.isHttpOnly,
    secure: !!r.isSecure,
    length: String(r.value || '').length,
  };
  if (withValues) item.value = r.value;
  out.push(item);
}
console.log(JSON.stringify(out, null, 1));
db.close();
