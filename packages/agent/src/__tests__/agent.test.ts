import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  decryptJson,
  deriveSessionKey,
  encryptJson,
  generateEphemeralKeyPair,
  generateIdentityKeyPair,
  sha256Hex,
  type HostDiagnostics,
  type RelayServerMessage,
  type SessionMessage,
} from '@warpdeck/shared';
import { createRelayServer } from '@warpdeck/relay-server';
import { WarpDeckAgent } from '../agent.js';
import { hasWaylandRestoreToken, loadOrCreateConfig, saveWaylandRestoreToken } from '../config.js';
import { listDirectory, readFileSafe, writeFileSafe } from '../files.js';
import { detectHostDiagnostics } from '../platform.js';

function waitForMsg(ws: WebSocket, predicate: (msg: RelayServerMessage) => boolean): Promise<RelayServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout waiting for relay message')), 5000);
    const handler = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8')) as RelayServerMessage;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(parsed);
      }
    };
    ws.on('message', handler);
  });
}

test('detects Garuda Linux on both Wayland (KDE Plasma) and X11', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-garuda-'));
  try {
    saveWaylandRestoreToken('portal-token-abc', tmpDir);
    assert.equal(hasWaylandRestoreToken(tmpDir), true);

    const waylandDiag = detectHostDiagnostics({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'KDE' },
      osReleaseText: 'ID=garuda\nPRETTY_NAME="Garuda Linux Broadwing"\nID_LIKE=arch\n',
      which: (cmd) => (['pipewire', 'ydotool', 'wl-copy', 'ffmpeg', 'sshd', 'spectacle'].includes(cmd) ? `/usr/bin/${cmd}` : undefined),
      configDir: tmpDir,
    });
    assert.equal(waylandDiag.os, 'garuda');
    assert.equal(waylandDiag.isGaruda, true);
    assert.equal(waylandDiag.displayServer, 'wayland');
    assert.equal(waylandDiag.compositor, 'KWin (KDE Plasma Wayland)');
    assert.equal(waylandDiag.waylandRestoreTokenSaved, true);
    assert.equal(waylandDiag.recommendedCommands.length, 0);

    const x11Diag = detectHostDiagnostics({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'XFCE' },
      osReleaseText: 'ID=garuda\nPRETTY_NAME="Garuda Linux"\nID_LIKE=arch\n',
      which: () => undefined,
      configDir: tmpDir,
    });
    assert.equal(x11Diag.os, 'garuda');
    assert.equal(x11Diag.displayServer, 'x11');
    assert.ok(x11Diag.recommendedCommands.some((c) => c.includes('pacman -S')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('file transfer helper verifies SHA-256 checksums', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-files-'));
  try {
    const filePath = path.join(dir, 'hello.txt');
    const content = Buffer.from('warpdeck-garuda-sync-ok', 'utf8');
    const hash = sha256Hex(content);
    writeFileSafe(filePath, content.toString('base64'), hash);

    const listing = listDirectory(dir);
    assert.equal(listing.entries.length, 1);
    assert.equal(listing.entries[0].name, 'hello.txt');

    const readBack = readFileSafe(filePath);
    assert.equal(readBack.sha256, hash);
    assert.equal(Buffer.from(readBack.dataBase64, 'base64').toString('utf8'), 'warpdeck-garuda-sync-ok');

    assert.throws(() => writeFileSafe(filePath, content.toString('base64'), 'badhash'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-to-end Agent <-> Relay <-> Controller E2EE shell, files, and TCP tunnel', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1', gracePeriodMs: 3000 });
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-agent-e2e-'));
  const echoServer = net.createServer((sock) => {
    sock.on('data', (d) => sock.write(Buffer.concat([Buffer.from('echo:'), d])));
  });
  await new Promise<void>((r) => echoServer.listen(0, '127.0.0.1', () => r()));
  const echoPort = (echoServer.address() as net.AddressInfo).port;

  const config = loadOrCreateConfig({
    configDir: cfgDir,
    relayUrl: relay.wsUrl,
    deviceName: 'Office Garuda Test',
    unattendedPassphrase: 'test-passphrase-123',
  });
  const agent = new WarpDeckAgent({ config, configDir: cfgDir, autoCaptureEnabled: false, onLog: () => {} });
  agent.start();

  try {
    // Wait for host agent to register on relay
    const ctrlWs = new WebSocket(relay.wsUrl);
    await new Promise<void>((r) => ctrlWs.once('open', () => r()));
    const ctrlId = generateIdentityKeyPair();
    ctrlWs.send(
      JSON.stringify({
        type: 'register',
        role: 'controller',
        deviceId: 'WDK-900-001',
        name: 'Test MacBook',
        publicKey: ctrlId.publicKeyPem,
        metadata: {
          os: 'macos',
          distro: 'macOS',
          displayServer: 'quartz',
          compositor: 'WindowServer',
          arch: 'arm64',
          unattendedEnabled: false,
          capabilities: {
            screen: true,
            input: true,
            shell: true,
            files: true,
            clipboard: true,
            portForward: true,
            ssh: true,
          },
          version: '0.1.0',
        },
      })
    );
    await waitForMsg(ctrlWs, (m) => m.type === 'registered');

    // Poll until agent appears online
    let found = false;
    for (let i = 0; i < 20; i += 1) {
      const p = waitForMsg(ctrlWs, (m) => m.type === 'devices');
      ctrlWs.send(JSON.stringify({ type: 'list-devices' }));
      const list = (await p) as Extract<RelayServerMessage, { type: 'devices' }>;
      if (list.devices.some((d) => d.deviceId === config.deviceId && d.online)) {
        found = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(found, true);

    // Connect with unattended passphrase
    const ctrlEph = generateEphemeralKeyPair();
    const estP = waitForMsg(ctrlWs, (m) => m.type === 'session-established');
    ctrlWs.send(
      JSON.stringify({
        type: 'session-request',
        targetDeviceId: config.deviceId,
        passphrase: 'test-passphrase-123',
        ephemeralPubKey: ctrlEph.publicKeyBase64,
        controllerName: 'Test MacBook',
      })
    );
    const est = (await estP) as Extract<RelayServerMessage, { type: 'session-established' }>;
    const key = deriveSessionKey(ctrlEph.privateKeyPem, est.hostEphemeralPubKey, est.sessionId);

    const recvSession = (pred: (m: SessionMessage) => boolean): Promise<SessionMessage> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for session message')), 5000);
        const handler = (raw: WebSocket.RawData) => {
          const r = JSON.parse(raw.toString('utf8')) as RelayServerMessage;
          if (r.type === 'relay-data' && r.sessionId === est.sessionId && r.encrypted) {
            const dec = decryptJson<SessionMessage>(key, r.encrypted);
            if (pred(dec)) {
              clearTimeout(timer);
              ctrlWs.off('message', handler);
              resolve(dec);
            }
          }
        };
        ctrlWs.on('message', handler);
      });

    // Diagnostics roundtrip
    const diagP = recvSession((m) => m.type === 'diagnostics-response');
    ctrlWs.send(
      JSON.stringify({
        type: 'relay-data',
        sessionId: est.sessionId,
        channel: 'control',
        encrypted: encryptJson(key, { type: 'diagnostics-request' }),
      })
    );
    const diagMsg = (await diagP) as { type: 'diagnostics-response'; diagnostics: HostDiagnostics };
    assert.ok(diagMsg.diagnostics.hostname.length > 0);

    // TCP tunnel roundtrip (simulating reverse SSH / dev server port forwarding!)
    const tunnelOpenedP = recvSession((m) => m.type === 'tunnel-opened' && m.tunnelId === 't1');
    ctrlWs.send(
      JSON.stringify({
        type: 'relay-data',
        sessionId: est.sessionId,
        channel: 'tunnel',
        encrypted: encryptJson(key, { type: 'tunnel-open', tunnelId: 't1', remoteHost: '127.0.0.1', remotePort: echoPort }),
      })
    );
    const opened = (await tunnelOpenedP) as { ok: boolean };
    assert.equal(opened.ok, true);

    const tunnelEchoP = recvSession((m) => m.type === 'tunnel-data' && m.tunnelId === 't1');
    ctrlWs.send(
      JSON.stringify({
        type: 'relay-data',
        sessionId: est.sessionId,
        channel: 'tunnel',
        encrypted: encryptJson(key, {
          type: 'tunnel-data',
          tunnelId: 't1',
          dataBase64: Buffer.from('hello-office', 'utf8').toString('base64'),
        }),
      })
    );
    const echoed = (await tunnelEchoP) as { dataBase64: string };
    assert.equal(Buffer.from(echoed.dataBase64, 'base64').toString('utf8'), 'echo:hello-office');

    ctrlWs.close();
  } finally {
    agent.stop();
    await new Promise<void>((r) => echoServer.close(() => r()));
    await relay.close();
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
