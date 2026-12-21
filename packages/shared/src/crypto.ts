import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomInt,
  scryptSync,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import type { EncryptedEnvelope } from './protocol.js';

export interface IdentityKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
  fingerprint: string;
}

export interface EphemeralKeyPair {
  publicKeyBase64: string;
  privateKeyPem: string;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateDeviceId(prefix = 'WDK'): string {
  const a = randomInt(100, 999);
  const b = randomInt(100, 999);
  return `${prefix}-${a}-${b}`;
}

export function generatePairingCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

export function generateToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function generateIdentityKeyPair(): IdentityKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const fingerprint = sha256Hex(publicKeyPem).slice(0, 16).toUpperCase();
  return { publicKeyPem, privateKeyPem, fingerprint };
}

export function signChallenge(privateKeyPem: string, challenge: string): string {
  const key = createPrivateKey(privateKeyPem);
  return sign(null, Buffer.from(challenge, 'utf8'), key).toString('base64');
}

export function verifySignature(publicKeyPem: string, challenge: string, signatureBase64: string): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    return verify(null, Buffer.from(challenge, 'utf8'), key, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export function generateEphemeralKeyPair(): EphemeralKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    publicKeyBase64: Buffer.from(spkiDer).toString('base64'),
    privateKeyPem,
  };
}

export function deriveSessionKey(
  localPrivateKeyPem: string,
  remotePublicKeyBase64: string,
  sessionId: string
): Buffer {
  const localPrivate = createPrivateKey(localPrivateKeyPem);
  const remotePublic = createPublicKey({
    key: Buffer.from(remotePublicKeyBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const sharedSecret = diffieHellman({
    privateKey: localPrivate,
    publicKey: remotePublic,
  });
  const salt = Buffer.from(`warpdeck-v1:${sessionId}`, 'utf8');
  const derived = hkdfSync('sha256', sharedSecret, salt, Buffer.from('session-e2ee-key', 'utf8'), 32);
  return Buffer.from(derived);
}

export function encryptJson(sessionKey: Buffer, payload: unknown): EncryptedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function decryptJson<T = unknown>(sessionKey: Buffer, envelope: EncryptedEnvelope): T {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', sessionKey, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}

export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(secret, salt, 32);
  return `${salt.toString('base64')}:${derived.toString('base64')}`;
}

export function verifySecret(secret: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [saltB64, hashB64] = parts;
  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = scryptSync(secret, salt, expected.length);
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
