import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { openDb } from './src/db.js';
import { createApp } from './src/app.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const db = openDb(process.env.DB_PATH || resolve('data/nudgepay.db'));
const server = createServer(createApp(db));
server.listen(PORT, HOST, () => console.log(`NudgePay running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
