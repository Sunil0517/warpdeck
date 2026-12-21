import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  generateToken,
  safeEqualString,
  verifySecret,
  type DeviceSummary,
  type RelayClientMessage,
  type RelayServerMessage,
} from '@warpdeck/shared';

export interface RelayServerOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  gracePeriodMs?: number;
  maxPayloadBytes?: number;
  iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  allowUnauthenticatedLocalDemo?: boolean;
}

interface ConnectedPeer {
  deviceId: string;
  role: 'host' | 'controller';
  name: string;
  publicKey: string;
  pairingCode?: string;
  unattendedEnabled: boolean;
  unattendedHash?: string;
  resumeToken: string;
  summary: DeviceSummary;
  ws: WebSocket | null;
  lastSeenMs: number;
  offlineTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveSession {
  sessionId: string;
  hostDeviceId: string;
  controllerDeviceId: string;
  controllerName: string;
  hostResumeToken: string;
  controllerResumeToken: string;
  status: 'pending' | 'active';
  createdAt: string;
  lastActivityMs: number;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.service': 'text/plain; charset=utf-8',
};

export interface RunningRelayServer {
  httpServer: http.Server;
  wss: WebSocketServer;
  port: number;
  url: string;
  wsUrl: string;
  getStats(): {
    onlineHosts: number;
    onlineControllers: number;
    activeSessions: number;
    totalDevicesKnown: number;
    uptimeSec: number;
  };
  close(): Promise<void>;
}

function sendJson(ws: WebSocket | null, msg: RelayServerMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

export async function createRelayServer(options: RelayServerOptions = {}): Promise<RunningRelayServer> {
  const host = options.host ?? '0.0.0.0';
  const port = options.port ?? 8787;
  const gracePeriodMs = options.gracePeriodMs ?? 90_000;
  const maxPayloadBytes = options.maxPayloadBytes ?? 16 * 1024 * 1024;
  const startedAt = Date.now();
  const iceServers = options.iceServers ?? [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];

  const peers = new Map<string, ConnectedPeer>();
  const sessions = new Map<string, ActiveSession>();
  const wsToDeviceId = new WeakMap<WebSocket, string>();
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();

  function getStats() {
    let onlineHosts = 0;
    let onlineControllers = 0;
    for (const peer of peers.values()) {
      if (peer.ws && peer.ws.readyState === WebSocket.OPEN) {
        if (peer.role === 'host') onlineHosts += 1;
        else onlineControllers += 1;
      }
    }
    return {
      onlineHosts,
      onlineControllers,
      activeSessions: Array.from(sessions.values()).filter((s) => s.status === 'active').length,
      totalDevicesKnown: peers.size,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    };
  }

  function listHosts(): DeviceSummary[] {
    const out: DeviceSummary[] = [];
    for (const peer of peers.values()) {
      if (peer.role === 'host') {
        out.push({
          ...peer.summary,
          online: Boolean(peer.ws && peer.ws.readyState === WebSocket.OPEN),
        });
      }
    }
    return out.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  function broadcastDeviceStatus(peer: ConnectedPeer): void {
    if (peer.role !== 'host') return;
    const msg: RelayServerMessage = {
      type: 'device-status',
      device: {
        ...peer.summary,
        online: Boolean(peer.ws && peer.ws.readyState === WebSocket.OPEN),
      },
    };
    for (const other of peers.values()) {
      if (other.role === 'controller') {
        sendJson(other.ws, msg);
      }
    }
  }

  function checkRateLimit(key: string, maxPerWindow = 40, windowMs = 10_000): boolean {
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= maxPerWindow;
  }

  function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!options.staticDir) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Static UI not configured' }));
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/') relPath = '/index.html';

    const resolvedRoot = path.resolve(options.staticDir);
    const candidate = path.resolve(resolvedRoot, `.${relPath}`);
    if (!candidate.startsWith(resolvedRoot + path.sep) && candidate !== resolvedRoot) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let filePath = candidate;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(resolvedRoot, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  const httpServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'warpdeck-relay', ...getStats() }));
      return;
    }

    if (reqUrl.pathname === '/api/stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getStats()));
      return;
    }

    if (reqUrl.pathname === '/api/ice') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ iceServers }));
      return;
    }

    if (reqUrl.pathname === '/api/devices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ devices: listHosts() }));
      return;
    }

    serveStatic(req, res);
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: maxPayloadBytes,
  });

  function handleSessionDisconnect(peer: ConnectedPeer): void {
    peer.ws = null;
    peer.summary.online = false;
    peer.summary.lastSeen = new Date().toISOString();
    broadcastDeviceStatus(peer);

    // Notify peers that this side is reconnecting (don't tear down immediately!)
    for (const session of sessions.values()) {
      if (session.hostDeviceId === peer.deviceId) {
        const controller = peers.get(session.controllerDeviceId);
        sendJson(controller?.ws ?? null, {
          type: 'session-peer-state',
          sessionId: session.sessionId,
          peerRole: 'host',
          state: 'reconnecting',
        });
      } else if (session.controllerDeviceId === peer.deviceId) {
        const hostPeer = peers.get(session.hostDeviceId);
        sendJson(hostPeer?.ws ?? null, {
          type: 'session-peer-state',
          sessionId: session.sessionId,
          peerRole: 'controller',
          state: 'reconnecting',
        });
      }
    }

    if (peer.offlineTimer) clearTimeout(peer.offlineTimer);
    peer.offlineTimer = setTimeout(() => {
      peer.offlineTimer = null;
      if (peer.ws) return;
      for (const [sessionId, session] of sessions.entries()) {
        if (session.hostDeviceId === peer.deviceId || session.controllerDeviceId === peer.deviceId) {
          const otherId = session.hostDeviceId === peer.deviceId ? session.controllerDeviceId : session.hostDeviceId;
          const other = peers.get(otherId);
          sendJson(other?.ws ?? null, {
            type: 'session-closed',
            sessionId,
            reason: `${peer.role} timed out after grace period`,
          });
          sessions.delete(sessionId);
        }
      }
      peers.delete(peer.deviceId);
    }, gracePeriodMs);
  }

  wss.on('connection', (ws, req) => {
    const clientIp = req.socket.remoteAddress ?? 'unknown';

    ws.on('message', (raw) => {
      let msg: RelayClientMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as RelayClientMessage;
      } catch {
        sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Invalid JSON payload' });
        return;
      }

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', ts: msg.ts, serverTs: Date.now() });
        const devId = wsToDeviceId.get(ws);
        if (devId) {
          const peer = peers.get(devId);
          if (peer) peer.lastSeenMs = Date.now();
        }
        return;
      }

      if (msg.type === 'register') {
        if (!msg.deviceId || !msg.publicKey) {
          sendJson(ws, { type: 'error', code: 'INVALID_REGISTER', message: 'deviceId and publicKey are required' });
          return;
        }

        const existing = peers.get(msg.deviceId);
        if (existing) {
          const tokenMatches = Boolean(msg.resumeToken && safeEqualString(msg.resumeToken, existing.resumeToken));
          const sameKey = safeEqualString(msg.publicKey, existing.publicKey);
          if (!tokenMatches && !sameKey && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
            sendJson(ws, { type: 'error', code: 'ID_IN_USE', message: 'Device ID already active with another key' });
            return;
          }
          if (existing.offlineTimer) {
            clearTimeout(existing.offlineTimer);
            existing.offlineTimer = null;
          }
          if (existing.ws && existing.ws !== ws) {
            try {
              existing.ws.close(4001, 'Replaced by reconnecting socket');
            } catch {
              // ignore
            }
          }
        }

        const resumeToken = existing && msg.resumeToken && safeEqualString(msg.resumeToken, existing.resumeToken)
          ? existing.resumeToken
          : generateToken(24);

        const nowIso = new Date().toISOString();
        const summary: DeviceSummary = {
          deviceId: msg.deviceId,
          name: msg.name || msg.deviceId,
          os: msg.metadata.os,
          distro: msg.metadata.distro,
          displayServer: msg.metadata.displayServer,
          compositor: msg.metadata.compositor,
          arch: msg.metadata.arch,
          online: true,
          unattendedEnabled: Boolean(msg.unattendedEnabled),
          capabilities: msg.metadata.capabilities,
          publicKey: msg.publicKey,
          lastSeen: nowIso,
          version: msg.metadata.version || '0.1.0',
        };

        const peer: ConnectedPeer = {
          deviceId: msg.deviceId,
          role: msg.role,
          name: summary.name,
          publicKey: msg.publicKey,
          pairingCode: msg.pairingCode,
          unattendedEnabled: Boolean(msg.unattendedEnabled),
          unattendedHash: msg.unattendedHash,
          resumeToken,
          summary,
          ws,
          lastSeenMs: Date.now(),
          offlineTimer: null,
        };

        peers.set(msg.deviceId, peer);
        wsToDeviceId.set(ws, msg.deviceId);

        sendJson(ws, {
          type: 'registered',
          deviceId: msg.deviceId,
          resumeToken,
          serverTime: nowIso,
          iceServers,
        });

        broadcastDeviceStatus(peer);

        // Notify active session peers that this peer came right back!
        for (const session of sessions.values()) {
          if (session.hostDeviceId === peer.deviceId) {
            const controller = peers.get(session.controllerDeviceId);
            sendJson(controller?.ws ?? null, {
              type: 'session-peer-state',
              sessionId: session.sessionId,
              peerRole: 'host',
              state: 'connected',
            });
          } else if (session.controllerDeviceId === peer.deviceId) {
            const hostPeer = peers.get(session.hostDeviceId);
            sendJson(hostPeer?.ws ?? null, {
              type: 'session-peer-state',
              sessionId: session.sessionId,
              peerRole: 'controller',
              state: 'connected',
            });
          }
        }
        return;
      }

      const senderId = wsToDeviceId.get(ws);
      if (!senderId) {
        sendJson(ws, { type: 'error', code: 'NOT_REGISTERED', message: 'Register device first' });
        return;
      }
      const sender = peers.get(senderId);
      if (!sender) {
        sendJson(ws, { type: 'error', code: 'NOT_REGISTERED', message: 'Peer record missing' });
        return;
      }
      sender.lastSeenMs = Date.now();

      if (msg.type === 'list-devices') {
        sendJson(ws, { type: 'devices', devices: listHosts() });
        return;
      }

      if (msg.type === 'update-pairing') {
        sender.pairingCode = msg.pairingCode;
        if (typeof msg.unattendedEnabled === 'boolean') {
          sender.unattendedEnabled = msg.unattendedEnabled;
          sender.summary.unattendedEnabled = msg.unattendedEnabled;
          broadcastDeviceStatus(sender);
        }
        return;
      }

      if (msg.type === 'session-request') {
        if (!checkRateLimit(`req:${clientIp}:${senderId}`, 25, 10_000)) {
          sendJson(ws, {
            type: 'session-rejected',
            targetDeviceId: msg.targetDeviceId,
            reason: 'Too many connection attempts. Please wait a moment.',
          });
          return;
        }

        const target = peers.get(msg.targetDeviceId);
        if (!target || target.role !== 'host' || !target.ws || target.ws.readyState !== WebSocket.OPEN) {
          sendJson(ws, {
            type: 'session-rejected',
            targetDeviceId: msg.targetDeviceId,
            reason: 'Target device is offline or not found.',
          });
          return;
        }

        // Fast seamless session resume path
        if (msg.resumeSessionId && msg.resumeToken) {
          const existingSession = sessions.get(msg.resumeSessionId);
          if (
            existingSession &&
            existingSession.hostDeviceId === target.deviceId &&
            existingSession.controllerDeviceId === sender.deviceId &&
            safeEqualString(msg.resumeToken, existingSession.controllerResumeToken)
          ) {
            existingSession.lastActivityMs = Date.now();
            existingSession.status = 'active';
            sendJson(target.ws, {
              type: 'incoming-session',
              sessionId: existingSession.sessionId,
              controllerDeviceId: sender.deviceId,
              controllerName: msg.controllerName || sender.name,
              controllerPubKey: sender.publicKey,
              ephemeralPubKey: msg.ephemeralPubKey,
              resumed: true,
            });
            return;
          }
        }

        // Authenticate via pairing code OR unattended passphrase
        const pairingOk = Boolean(
          target.pairingCode &&
          msg.pairingCode &&
          safeEqualString(msg.pairingCode.trim().toUpperCase(), target.pairingCode.trim().toUpperCase())
        );
        const unattendedOk = Boolean(
          target.unattendedEnabled &&
          target.unattendedHash &&
          msg.passphrase &&
          verifySecret(msg.passphrase, target.unattendedHash)
        );

        if (!pairingOk && !unattendedOk) {
          sendJson(ws, {
            type: 'session-rejected',
            targetDeviceId: msg.targetDeviceId,
            reason: 'Invalid pairing code or unattended passphrase.',
          });
          return;
        }

        const sessionId = `sess_${generateToken(12)}`;
        const session: ActiveSession = {
          sessionId,
          hostDeviceId: target.deviceId,
          controllerDeviceId: sender.deviceId,
          controllerName: msg.controllerName || sender.name,
          hostResumeToken: generateToken(18),
          controllerResumeToken: generateToken(18),
          status: 'pending',
          createdAt: new Date().toISOString(),
          lastActivityMs: Date.now(),
        };
        sessions.set(sessionId, session);

        sendJson(target.ws, {
          type: 'incoming-session',
          sessionId,
          controllerDeviceId: sender.deviceId,
          controllerName: session.controllerName,
          controllerPubKey: sender.publicKey,
          ephemeralPubKey: msg.ephemeralPubKey,
          resumed: false,
        });
        return;
      }

      if (msg.type === 'session-accept') {
        const session = sessions.get(msg.sessionId);
        if (!session || session.hostDeviceId !== sender.deviceId) return;
        session.status = 'active';
        session.lastActivityMs = Date.now();
        const controller = peers.get(session.controllerDeviceId);
        sendJson(controller?.ws ?? null, {
          type: 'session-established',
          sessionId: session.sessionId,
          hostDeviceId: sender.deviceId,
          hostName: sender.name,
          hostEphemeralPubKey: msg.ephemeralPubKey,
          mode: 'relay',
          resumeToken: session.controllerResumeToken,
        });
        return;
      }

      if (msg.type === 'session-reject') {
        const session = sessions.get(msg.sessionId);
        if (!session || session.hostDeviceId !== sender.deviceId) return;
        const controller = peers.get(session.controllerDeviceId);
        sendJson(controller?.ws ?? null, {
          type: 'session-rejected',
          sessionId: session.sessionId,
          targetDeviceId: sender.deviceId,
          reason: msg.reason,
        });
        sessions.delete(session.sessionId);
        return;
      }

      if (msg.type === 'session-close') {
        const session = sessions.get(msg.sessionId);
        if (!session) return;
        if (session.hostDeviceId !== sender.deviceId && session.controllerDeviceId !== sender.deviceId) return;
        const otherId = session.hostDeviceId === sender.deviceId ? session.controllerDeviceId : session.hostDeviceId;
        sendJson(peers.get(otherId)?.ws ?? null, {
          type: 'session-closed',
          sessionId: session.sessionId,
          reason: msg.reason,
        });
        sessions.delete(session.sessionId);
        return;
      }

      if (msg.type === 'signal') {
        const session = sessions.get(msg.sessionId);
        if (!session) return;
        if (session.hostDeviceId !== sender.deviceId && session.controllerDeviceId !== sender.deviceId) return;
        const otherId = session.hostDeviceId === sender.deviceId ? session.controllerDeviceId : session.hostDeviceId;
        sendJson(peers.get(otherId)?.ws ?? null, {
          type: 'signal',
          sessionId: session.sessionId,
          fromDeviceId: sender.deviceId,
          signalType: msg.signalType,
          payload: msg.payload,
        });
        return;
      }

      if (msg.type === 'relay-data') {
        const session = sessions.get(msg.sessionId);
        if (!session || session.status !== 'active') return;
        if (session.hostDeviceId !== sender.deviceId && session.controllerDeviceId !== sender.deviceId) return;
        session.lastActivityMs = Date.now();
        const otherId = session.hostDeviceId === sender.deviceId ? session.controllerDeviceId : session.hostDeviceId;
        sendJson(peers.get(otherId)?.ws ?? null, {
          type: 'relay-data',
          sessionId: session.sessionId,
          fromDeviceId: sender.deviceId,
          channel: msg.channel,
          encrypted: msg.encrypted,
          plain: msg.plain,
        });
      }
    });

    ws.on('close', () => {
      const devId = wsToDeviceId.get(ws);
      if (!devId) return;
      const peer = peers.get(devId);
      if (peer && peer.ws === ws) {
        handleSessionDisconnect(peer);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;

  return {
    httpServer,
    wss,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`,
    wsUrl: `ws://${displayHost}:${actualPort}/ws`,
    getStats,
    async close() {
      for (const peer of peers.values()) {
        if (peer.offlineTimer) clearTimeout(peer.offlineTimer);
        if (peer.ws) {
          try {
            peer.ws.terminate();
          } catch {
            // ignore
          }
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
