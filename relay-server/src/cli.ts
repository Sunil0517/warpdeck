import fs from 'node:fs';
import path from 'node:path';
import { createRelayServer } from './server.js';

const port = Number(process.env.WARPDECK_PORT || process.env.PORT || 8787);
const host = process.env.WARPDECK_HOST || '0.0.0.0';
const gracePeriodMs = Number(process.env.WARPDECK_GRACE_MS || 90_000);
const defaultWebDist = path.resolve(process.cwd(), 'apps/web/dist');
const staticDir = process.env.WARPDECK_STATIC_DIR || (fs.existsSync(defaultWebDist) ? defaultWebDist : undefined);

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
