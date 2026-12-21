import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import {
  decryptJson,
  deriveSessionKey,
  encryptJson,
  generateEphemeralKeyPair,
  generateIdentityKeyPair,
  hashSecret,
  type RelayServerMessage,
} from '@warpdeck/shared';
import { createRelayServer } from '../server.js';

function waitForMsg(ws: WebSocket, predicate: (msg: RelayServerMessage) => boolean): Promise<RelayServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), 4000);
    const handler = (data: WebSocket.RawData) => {
      const parsed = JSON.parse(data.toString('utf8')) as RelayServerMessage;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(parsed);
      }
    };
    ws.on('message', handler);
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

test('relay handles pairing, rejects bad code, forwards E2EE data, and resumes after drop', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1', gracePeriodMs: 5000 });
  try {
    const hostKeys = generateIdentityKeyPair();
    const ctrlKeys = generateIdentityKeyPair();
    const hostWs = await openWs(relay.wsUrl);
    const ctrlWs = await openWs(relay.wsUrl);

    const hostRegPromise = waitForMsg(hostWs, (m) => m.type === 'registered');
    hostWs.send(
      JSON.stringify({
        type: 'register',
        role: 'host',
        deviceId: 'WDK-111-222',
        name: 'Garuda Office Rig',
        publicKey: hostKeys.publicKeyPem,
        pairingCode: 'ABC234',
        unattendedEnabled: true,
        unattendedHash: hashSecret('dev-secret-99'),
        metadata: {
          os: 'garuda',
          distro: 'Garuda Linux (Arch)',
          displayServer: 'wayland',
          compositor: 'KWin (KDE Plasma)',
          arch: 'x64',
          unattendedEnabled: true,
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
    await hostRegPromise;

    const ctrlRegPromise = waitForMsg(ctrlWs, (m) => m.type === 'registered');
    ctrlWs.send(
      JSON.stringify({
        type: 'register',
        role: 'controller',
        deviceId: 'WDK-333-444',
        name: 'MacBook Air Home',
        publicKey: ctrlKeys.publicKeyPem,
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
    const ctrlReg = (await ctrlRegPromise) as Extract<RelayServerMessage, { type: 'registered' }>;

    // List devices shows Garuda host
    const listPromise = waitForMsg(ctrlWs, (m) => m.type === 'devices');
    ctrlWs.send(JSON.stringify({ type: 'list-devices' }));
    const list = (await listPromise) as Extract<RelayServerMessage, { type: 'devices' }>;
    assert.equal(list.devices.length, 1);
    assert.equal(list.devices[0].os, 'garuda');
    assert.equal(list.devices[0].displayServer, 'wayland');

    // Wrong pairing code rejected
    const rejectPromise = waitForMsg(ctrlWs, (m) => m.type === 'session-rejected');
    const ctrlEph = generateEphemeralKeyPair();
    ctrlWs.send(
      JSON.stringify({
        type: 'session-request',
        targetDeviceId: 'WDK-111-222',
        pairingCode: 'WRONG1',
        ephemeralPubKey: ctrlEph.publicKeyBase64,
        controllerName: 'MacBook Air Home',
      })
    );
    await rejectPromise;

    // Valid unattended passphrase succeeds
    const incomingPromise = waitForMsg(hostWs, (m) => m.type === 'incoming-session');
    const establishedPromise = waitForMsg(ctrlWs, (m) => m.type === 'session-established');
    ctrlWs.send(
      JSON.stringify({
        type: 'session-request',
        targetDeviceId: 'WDK-111-222',
        passphrase: 'dev-secret-99',
        ephemeralPubKey: ctrlEph.publicKeyBase64,
        controllerName: 'MacBook Air Home',
      })
    );
    const incoming = (await incomingPromise) as Extract<RelayServerMessage, { type: 'incoming-session' }>;
    const hostEph = generateEphemeralKeyPair();
    hostWs.send(
      JSON.stringify({
        type: 'session-accept',
        sessionId: incoming.sessionId,
        ephemeralPubKey: hostEph.publicKeyBase64,
        resumeToken: 'host-resume',
      })
    );
    const established = (await establishedPromise) as Extract<RelayServerMessage, { type: 'session-established' }>;

    const hostKey = deriveSessionKey(hostEph.privateKeyPem, incoming.ephemeralPubKey, incoming.sessionId);
    const ctrlKey = deriveSessionKey(ctrlEph.privateKeyPem, established.hostEphemeralPubKey, established.sessionId);

    // Send E2EE encrypted message through relay
    const dataPromise = waitForMsg(hostWs, (m) => m.type === 'relay-data');
    ctrlWs.send(
      JSON.stringify({
        type: 'relay-data',
        sessionId: established.sessionId,
        channel: 'shell',
        encrypted: encryptJson(ctrlKey, { type: 'shell-input', shellId: 's1', data: 'uname -a\n' }),
      })
    );
    const relayed = (await dataPromise) as Extract<RelayServerMessage, { type: 'relay-data' }>;
    assert.ok(relayed.encrypted);
    const decrypted = decryptJson<{ type: string; data: string }>(hostKey, relayed.encrypted);
    assert.equal(decrypted.data, 'uname -a\n');

    // Simulate controller Wi-Fi drop -> host receives 'reconnecting' state
    const reconnectingPromise = waitForMsg(
      hostWs,
      (m) => m.type === 'session-peer-state' && m.state === 'reconnecting'
    );
    ctrlWs.close();
    await reconnectingPromise;

    // Controller reconnects with resumeToken -> host receives 'connected'
    const ctrlWs2 = await openWs(relay.wsUrl);
    const resumedPromise = waitForMsg(
      hostWs,
      (m) => m.type === 'session-peer-state' && m.state === 'connected'
    );
    const reg2Promise = waitForMsg(ctrlWs2, (m) => m.type === 'registered');
    ctrlWs2.send(
      JSON.stringify({
        type: 'register',
        role: 'controller',
        deviceId: 'WDK-333-444',
        name: 'MacBook Air Home',
        publicKey: ctrlKeys.publicKeyPem,
        resumeToken: ctrlReg.resumeToken,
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
    await Promise.all([reg2Promise, resumedPromise]);

    hostWs.close();
    ctrlWs2.close();
  } finally {
    await relay.close();
  }
});
