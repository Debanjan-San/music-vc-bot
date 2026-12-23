import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Versioned AES-256-GCM envelope used for everything secret at rest:
 * WhatsApp session backups and the shared YouTube cookie file.
 *
 * Layout (binary):
 *   magic "MVB1" | keyIdLen (1 byte) | keyId (utf8) | iv (12) | tag (16) | ciphertext
 *
 * The key id is stored in clear so old envelopes stay readable while keys are
 * rotated. The AAD is a caller supplied context string (for example
 * "session-backup" or "youtube-cookie") that binds the ciphertext to its use.
 */

const MAGIC = Buffer.from('MVB1', 'ascii');
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_KEY_ID_BYTES = 32;

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

export interface KeyRingEntry {
  readonly id: string;
  readonly key: Buffer;
}

export class KeyRing {
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #primaryId: string;

  constructor(primaryId: string, entries: readonly KeyRingEntry[]) {
    if (!primaryId) throw new EnvelopeError('primary key id is required');
    const keys = new Map<string, Buffer>();
    for (const entry of entries) {
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(entry.id)) {
        throw new EnvelopeError(`invalid key id: ${entry.id}`);
      }
      if (entry.key.length !== KEY_BYTES) {
        throw new EnvelopeError(`key ${entry.id} must be ${KEY_BYTES} bytes`);
      }
      if (keys.has(entry.id)) {
        throw new EnvelopeError(`duplicate key id: ${entry.id}`);
      }
      keys.set(entry.id, Buffer.from(entry.key));
    }
    if (!keys.has(primaryId)) {
      throw new EnvelopeError(`primary key id ${primaryId} is not in the key ring`);
    }
    this.#keys = keys;
    this.#primaryId = primaryId;
  }

  get primaryId(): string {
    return this.#primaryId;
  }

  key(id: string): Buffer | undefined {
    const key = this.#keys.get(id);
    return key ? Buffer.from(key) : undefined;
  }

  has(id: string): boolean {
    return this.#keys.has(id);
  }
}

/**
 * Parses "k1:base64,k2:base64" into a KeyRing.
 * Throws EnvelopeError with a message that never includes key material.
 */
export function parseKeyRing(primaryId: string, spec: string): KeyRing {
  const entries: KeyRingEntry[] = [];
  for (const part of spec.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(':');
    if (separator <= 0 || separator === trimmed.length - 1) {
      throw new EnvelopeError('key ring entries must look like id:base64');
    }
    const id = trimmed.slice(0, separator);
    const key = Buffer.from(trimmed.slice(separator + 1), 'base64');
    entries.push({ id, key });
  }
  if (entries.length === 0) throw new EnvelopeError('key ring is empty');
  return new KeyRing(primaryId, entries);
}

export function seal(plaintext: Uint8Array, ring: KeyRing, aad: string): Buffer {
  const keyId = ring.primaryId;
  const key = ring.key(keyId);
  if (!key) throw new EnvelopeError(`missing key ${keyId}`);
  const keyIdBytes = Buffer.from(keyId, 'utf8');
  if (keyIdBytes.length > MAX_KEY_ID_BYTES) throw new EnvelopeError('key id is too long');

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([
    MAGIC,
    Buffer.from([keyIdBytes.length]),
    keyIdBytes,
    iv,
    tag,
    ciphertext,
  ]);
}

export function open(envelope: Uint8Array, ring: KeyRing, aad: string): Buffer {
  const buf = Buffer.from(envelope);
  const headerLength = MAGIC.length + 1;
  if (buf.length < headerLength + IV_BYTES + TAG_BYTES) {
    throw new EnvelopeError('envelope is truncated');
  }
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new EnvelopeError('unknown envelope format');
  }
  const keyIdLength = buf[MAGIC.length] ?? 0;
  if (keyIdLength === 0 || keyIdLength > MAX_KEY_ID_BYTES) {
    throw new EnvelopeError('invalid key id length');
  }
  const keyIdStart = headerLength;
  const ivStart = keyIdStart + keyIdLength;
  const tagStart = ivStart + IV_BYTES;
  const ciphertextStart = tagStart + TAG_BYTES;
  if (buf.length < ciphertextStart) throw new EnvelopeError('envelope is truncated');

  const keyId = buf.subarray(keyIdStart, ivStart).toString('utf8');
  const key = ring.key(keyId);
  if (!key) throw new EnvelopeError(`unknown key id ${keyId}`);

  const iv = buf.subarray(ivStart, tagStart);
  const tag = buf.subarray(tagStart, ciphertextStart);
  const ciphertext = buf.subarray(ciphertextStart);

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    // Never surface OpenSSL details; they can distinguish failure modes.
    throw new EnvelopeError('envelope authentication failed');
  }
}

export function sealToString(plaintext: Uint8Array, ring: KeyRing, aad: string): string {
  return seal(plaintext, ring, aad).toString('base64');
}

export function openFromString(value: string, ring: KeyRing, aad: string): Buffer {
  const raw = Buffer.from(value, 'base64');
  if (raw.length === 0) throw new EnvelopeError('envelope is empty');
  return open(raw, ring, aad);
}
