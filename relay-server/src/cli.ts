import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelayServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.WARPDECK_PORT || process.env.PORT || 8787);
const host = process.env.WARPDECK_HOST || '0.0.0.0';
const gracePeriodMs = Number(process.env.WARPDECK_GRACE_MS || 90_000);
const staticCandidates = [
  process.env.WARPDECK_STATIC_DIR,
  path.resolve(process.cwd(), 'apps/web/dist'),
  path.resolve(__dirname, '../../apps/web/dist'),
].filter((p): p is string => Boolean(p));
const staticDir = staticCandidates.find((p) => fs.existsSync(path.join(p, 'index.html')));

const iceEnv = process.env.WARPDECK_ICE_SERVERS_JSON;
const iceServers = iceEnv ? JSON.parse(iceEnv) : undefined;

const server = await createRelayServer({
  port,
  host,
  staticDir,
  gracePeriodMs,
  iceServers,
});

console.log(`WarpDeck Relay listening on ${server.url}`);
console.log(`WebSocket endpoint: ${server.wsUrl}`);
if (staticDir) {
  console.log(`Serving Web UI from: ${staticDir}`);
}

const shutdown = async () => {
  console.log('\nShutting down WarpDeck Relay...');
  await server.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
