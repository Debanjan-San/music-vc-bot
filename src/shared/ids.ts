import { randomBytes, randomUUID } from 'node:crypto';

export function uuid(): string {
  return randomUUID();
}

/** URL-safe short id, useful for request ids and track ids. */
export function shortId(bytes = 8): string {
  return randomBytes(bytes).toString('base64url');
}

export function nowOr(clock: { now(): number }, fallback = Date.now()): number {
  const value = clock.now();
  return Number.isFinite(value) ? value : fallback;
}
