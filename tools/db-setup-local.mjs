// Sets up the LOCAL test database (DB_LOCAL_* in backend/.env, 127.0.0.1):
//   database/local/00_local_test_db.sql   ScadaReport + stand-in SOI8 login table
//   database/01_create_tables.sql         the TRANSPORT_* tables
//   database/02_seed_master.sql           settings, drivers, customers
//   database/03_customers_one_to_one.sql  one customer name per location
//   database/04_customers_by_cust_no.sql  one row per customer (cust_no)
//   database/06_go_live.sql               13 drivers, no demo rows (GPS is live)
//   database/07_customer_area.sql         customer / plant area drawn on the map
//
//   npm run db:setup-local
//
// Refuses to touch anything but 127.0.0.1 / localhost. On the server, run
// 01 to 04 by hand in SSMS instead.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.argv.push('--db=local');
const { config } = await import('../src/config.js');
const { default: sql } = await import('mssql');

const here = path.dirname(fileURLToPath(import.meta.url));
const DB = path.resolve(here, '../database');

if (!['127.0.0.1', 'localhost', '.'].includes(config.db.server)) {
  console.error(`DB_LOCAL_HOST is ${config.db.server} — this tool only sets up a local database.`);
  process.exit(1);
}

/** Runs a .sql file batch by batch (split on GO lines, like SSMS). */
async function runFile(pool, file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const batches = text.split(/^\s*GO\s*$/im).map((b) => b.trim()).filter(Boolean);
  for (const b of batches) await pool.request().batch(b);
  console.log(`  ✓ ${path.relative(DB, file)} (${batches.length} batches)`);
}

const base = {
  server: config.db.server,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  options: { encrypt: false, trustServerCertificate: true },
};

console.log(`Local test database on ${config.db.server}:${config.db.port}`);
const master = await new sql.ConnectionPool({ ...base, database: 'master' }).connect();
await runFile(master, path.join(DB, 'local/00_local_test_db.sql'));
await master.close();

const pool = await new sql.ConnectionPool({ ...base, database: config.db.database }).connect();
await runFile(pool, path.join(DB, '01_create_tables.sql'));
await runFile(pool, path.join(DB, '02_seed_master.sql'));
await runFile(pool, path.join(DB, '03_customers_one_to_one.sql'));
await runFile(pool, path.join(DB, '04_customers_by_cust_no.sql'));
await runFile(pool, path.join(DB, '06_go_live.sql'));
await runFile(pool, path.join(DB, '07_customer_area.sql'));
const [counts] = (
  await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.TRANSPORT_MASTER_DRIVER) AS drivers,
           (SELECT COUNT(*) FROM dbo.TRANSPORT_MASTER_CUSTOMER) AS customers,
           (SELECT COUNT(*) FROM dbo.TRANSPORT_SETTING) AS settings`)
).recordset;
await pool.close();
console.log(`  ✓ ${counts.drivers} drivers · ${counts.customers} customers · ${counts.settings} settings`);
console.log('Test logins are listed at the top of database/local/00_local_test_db.sql');
