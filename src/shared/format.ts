/**
 * The one place numbers are turned into display text.
 *
 * Before this module, `x.toLocaleString()` was hand-written at 200+
 * call sites (with the locale left to chance) and byte formatting had
 * three near-identical local copies. Prefer these helpers in new code;
 * `formatCount` is a drop-in for bare `.toLocaleString()` calls.
 */

/** Locale-stable integer grouping, e.g. `1,234,567`. */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

/** Yen amount with currency symbol, e.g. `¥12,500`. */
export function formatYen(n: number): string {
  return `¥${formatCount(n)}`;
}

/** Crystal amount with currency glyph, e.g. `1,250 💠`. */
export function formatCrystals(n: number): string {
  return `${formatCount(n)} 💠`;
}

/** Human-readable byte size (B / KB / MB), e.g. `3.4 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
