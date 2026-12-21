// Browser-native X25519 + HKDF-SHA256 + AES-256-GCM E2EE compatible with @warpdeck/shared node:crypto

export interface EncryptedEnvelope {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface BrowserEphemeralKeys {
  publicKeyBase64: string;
  privateKey: CryptoKey;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function generateBrowserEphemeralKeys(): Promise<BrowserEphemeralKeys> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'X25519' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  return {
    publicKeyBase64: bytesToBase64(new Uint8Array(spki)),
    privateKey: pair.privateKey,
  };
}

export async function deriveBrowserSessionKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyBase64: string,
  sessionId: string
): Promise<CryptoKey> {
  const remotePub = await crypto.subtle.importKey(
    'spki',
    base64ToBytes(remotePublicKeyBase64),
    { name: 'X25519' },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'X25519', public: remotePub },
    localPrivateKey,
    256
  );
  const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode(`warpdeck-v1:${sessionId}`),
      info: enc.encode('session-e2ee-key'),
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBrowserJson(key: CryptoKey, payload: unknown): Promise<EncryptedEnvelope> {
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuf = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, plaintext)
  );
  const tag = encryptedBuf.slice(encryptedBuf.length - 16);
  const ciphertext = encryptedBuf.slice(0, encryptedBuf.length - 16);
  return {
    iv: bytesToBase64(iv),
    tag: bytesToBase64(tag),
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function decryptBrowserJson<T = unknown>(key: CryptoKey, env: EncryptedEnvelope): Promise<T> {
  const iv = base64ToBytes(env.iv);
  const tag = base64ToBytes(env.tag);
  const ciphertext = base64ToBytes(env.ciphertext);
  const combined = new Uint8Array(new ArrayBuffer(ciphertext.length + tag.length));
  combined.set(ciphertext, 0);
  combined.set(tag, ciphertext.length);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, combined);
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

export async function generateBrowserIdentityFingerprint(): Promise<{ deviceId: string; publicKey: string }> {
  const savedId = localStorage.getItem('warpdeck.controllerId');
  const savedPub = localStorage.getItem('warpdeck.controllerPub');
  if (savedId && savedPub) {
    return { deviceId: savedId, publicKey: savedPub };
  }
  const rand = new Uint16Array(2);
  crypto.getRandomValues(rand);
  const a = 100 + (rand[0] % 899);
  const b = 100 + (rand[1] % 899);
  const deviceId = `WDC-${a}-${b}`;
  const randomKey = new Uint8Array(32);
  crypto.getRandomValues(randomKey);
  const publicKey = `browser-pub:${bytesToBase64(randomKey)}`;
  localStorage.setItem('warpdeck.controllerId', deviceId);
  localStorage.setItem('warpdeck.controllerPub', publicKey);
  return { deviceId, publicKey };
}
