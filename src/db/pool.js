// SQL Server connection for the TRANSPORT_* tables in [ScadaReport].
//
//   npm run dev  -> 127.0.0.1     (DB_LOCAL_*  in .env, for testing)
//   npm start    -> 172.23.10.39  (DB_SERVER_* in .env, production)
//
// Every query goes through query() with named parameters — no SQL is ever
// built from user input. The SOI8 tables in the same database are only read
// (login), never written.

import sql from 'mssql';
import { config } from '../config.js';

let poolPromise = null;
export let lastDbError = null;

function connect() {
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool({
      server: config.db.server,
      port: config.db.port,
      database: config.db.database,
      user: config.db.user,
      password: config.db.password,
      options: { encrypt: false, trustServerCertificate: true, useUTC: true },
      pool: { max: 10, min: 0, idleTimeoutMillis: 30_000 },
      connectionTimeout: 15_000,
      requestTimeout: 60_000,
    })
      .connect()
      .then((pool) => {
        lastDbError = null;
        pool.on('error', (e) => {
          lastDbError = e.message;
          poolPromise = null;
        });
        return pool;
      })
      .catch((e) => {
        lastDbError = e.message;
        poolPromise = null; // let the next call try again
        throw e;
      });
  }
  return poolPromise;
}

function bind(request, params) {
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value && typeof value === 'object' && 'type' in value && 'value' in value) {
      request.input(key, value.type, value.value);
    } else {
      request.input(key, value === undefined ? null : value);
    }
  }
  return request;
}

/** Runs [text] with @named [params]; returns the recordset (first one). */
export async function query(text, params) {
  const pool = await connect();
  const r = await bind(pool.request(), params).query(text);
  return r.recordset ?? [];
}

/** Like query(), returning every recordset. */
export async function queryAll(text, params) {
  const pool = await connect();
  const r = await bind(pool.request(), params).query(text);
  return r.recordsets ?? [];
}

/** True when the database answers. */
export async function ping() {
  try {
    await query('SELECT 1 AS ok');
    return true;
  } catch {
    return false;
  }
}

export { sql };
