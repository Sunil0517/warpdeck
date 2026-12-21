import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReconnectController,
  decryptJson,
  deriveSessionKey,
  encryptJson,
  generateDeviceId,
  generateEphemeralKeyPair,
  generateIdentityKeyPair,
  generatePairingCode,
  hashSecret,
  mapKeyEvent,
  signChallenge,
  verifySecret,
  verifySignature,
} from '../index.js';

test('device id and pairing code generation', () => {
  const id = generateDeviceId();
  assert.match(id, /^WDK-\d{3}-\d{3}$/);
  const code = generatePairingCode(6);
  assert.equal(code.length, 6);
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
});

test('Ed25519 identity challenge signature verifies and rejects tampering', () => {
  const id = generateIdentityKeyPair();
  const sig = signChallenge(id.privateKeyPem, 'nonce-123');
  assert.equal(verifySignature(id.publicKeyPem, 'nonce-123', sig), true);
  assert.equal(verifySignature(id.publicKeyPem, 'nonce-456', sig), false);
});

test('X25519 ECDH + AES-256-GCM E2EE roundtrip and tamper rejection', () => {
  const alice = generateEphemeralKeyPair();
  const bob = generateEphemeralKeyPair();
  const sessionId = 'sess-test-001';

  const aliceKey = deriveSessionKey(alice.privateKeyPem, bob.publicKeyBase64, sessionId);
  const bobKey = deriveSessionKey(bob.privateKeyPem, alice.publicKeyBase64, sessionId);
  assert.deepEqual(aliceKey, bobKey);

  const envelope = encryptJson(aliceKey, { type: 'shell-input', data: 'ls -la\n' });
  const decrypted = decryptJson<{ type: string; data: string }>(bobKey, envelope);
  assert.equal(decrypted.type, 'shell-input');
  assert.equal(decrypted.data, 'ls -la\n');

  const tampered = { ...envelope, tag: Buffer.alloc(16, 1).toString('base64') };
  assert.throws(() => decryptJson(bobKey, tampered));
});

test('scrypt secret hashing verifies safely', () => {
  const hash = hashSecret('garuda-office-pass');
  assert.equal(verifySecret('garuda-office-pass', hash), true);
  assert.equal(verifySecret('wrong-pass', hash), false);
});

test('macOS Cmd remaps cleanly to Garuda Linux Ctrl and Ctrl+Shift in terminal mode', () => {
  const guiMapped = mapKeyEvent(
    { kind: 'key', action: 'press', key: 's', code: 'KeyS', meta: true },
    { sourceOs: 'macos', targetOs: 'garuda', remapMacCmdToCtrl: true }
  );
  assert.equal(guiMapped.meta, false);
  assert.equal(guiMapped.ctrl, true);
  assert.equal(guiMapped.shift, undefined);
  assert.equal(guiMapped.mappedFromMacCmd, true);

  const termMapped = mapKeyEvent(
    { kind: 'key', action: 'press', key: 'c', code: 'KeyC', meta: true },
    { sourceOs: 'macos', targetOs: 'garuda', remapMacCmdToCtrl: true, terminalMode: true }
  );
  assert.equal(termMapped.ctrl, true);
  assert.equal(termMapped.shift, true);
});

test('ReconnectController backs off exponentially and resets after connect', () => {
  const rc = new ReconnectController({
    initialDelayMs: 500,
    maxDelayMs: 5000,
    multiplier: 2,
    jitterRatio: 0,
    random: () => 0.5,
  });

  rc.markConnected();
  assert.equal(rc.getSnapshot().totalReconnects, 0);

  const d1 = rc.scheduleRetry(() => {}, 'drop 1');
  const d2 = rc.scheduleRetry(() => {}, 'drop 2');
  const d3 = rc.scheduleRetry(() => {}, 'drop 3');
  assert.equal(d1, 500);
  assert.equal(d2, 1000);
  assert.equal(d3, 2000);

  rc.markConnected();
  assert.equal(rc.getSnapshot().attempt, 0);
  assert.equal(rc.getSnapshot().totalReconnects, 1);
  rc.stop();
});
