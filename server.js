import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { openDb } from './src/db.js';
import { createApp } from './src/app.js';
import { ensureAdmin } from './src/admin.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const db = openDb(process.env.DB_PATH || resolve('data/nudgepay.db'));
// Optional: bootstrap an admin on startup (handy for hosted deploys)
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const r = ensureAdmin(db, process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  console.log(r.created ? 'Admin account created from ADMIN_EMAIL.' : 'Admin account refreshed from ADMIN_EMAIL.');
}
const server = createServer(createApp(db));
server.listen(PORT, HOST, () => console.log(`NudgePay running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
