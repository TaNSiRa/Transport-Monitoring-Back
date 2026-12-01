// Must be the first import: it loads backend/.env before any module reads it.
import { config } from './config.js';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { internalRouter } from './routes/internal.js';
import { gpsRouter } from './routes/gps.js';
import { requireAuth } from './auth/auth.js';
import { loadMaster, masterSource } from './master/store.js';
import { startTracker } from './tracker/engine.js';

const PORT = config.port;

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Everything here is for the office dashboard, inside the company network.
// SIAMGPS lives on the internet, but only this process may dial it — the
// dashboard reaches the trackers through here, never directly. Both need a
// login (SOI8 users); /internal/auth/login itself is open.
app.use('/internal/gps', requireAuth, gpsRouter);
app.use('/internal', internalRouter);

app.get('/health', (_req, res) => res.json({ ok: true }));

// Serve the built dashboard from this same process, so the VM runs one thing
// on one port instead of a web server alongside it. Mounted after the routers
// so /internal always wins.
const dashboardDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../app/build/dashboard',
);
const hasDashboard = fs.existsSync(path.join(dashboardDir, 'index.html'));
if (hasDashboard) {
  app.use(express.static(dashboardDir));
  app.get(/^\/(?!internal|health).*/, (_req, res) => {
    res.sendFile(path.join(dashboardDir, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'INTERNAL', message: err.message });
});

await loadMaster();
await startTracker();

app.listen(PORT, () => {
  console.log(`\n  Transport Monitoring backend`);
  console.log(`  ────────────────────────────────────────────`);
  console.log(`  database            ${config.db.server} / ${config.db.database}  (--db=${config.db.target})`);
  console.log(`  login               ${config.auth.source === 'soi8' ? `SOI8 ${config.soi8.base} (ผู้ใช้จริง)` : 'SOI8_Operator_Name ในฐานข้อมูลข้างบน'}`);
  console.log(`  customer master    ${masterSource() === 'db' ? 'TRANSPORT_MASTER_CUSTOMER' : 'customers.json (ต่อฐานข้อมูลไม่ได้)'}`);
  console.log(`  internal (on-prem)  http://localhost:${PORT}/internal/dashboard`);
  console.log(`  gps      (siamgps)  http://localhost:${PORT}/internal/gps/status`);
  console.log(
    hasDashboard
      ? `  dashboard           http://localhost:${PORT}/`
      : `  dashboard           ยังไม่ได้ build (ดู README)`,
  );
  console.log('');
});
