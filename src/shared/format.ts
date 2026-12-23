/**
 * Number and byte-size display helpers.
 *
 * Yen and crystal currency formatters from the zylis economy bot were
 * removed: this bot has no economy, and nothing called them. Byte sizes
 * are still used by the YouTube downloader.
 */

/** Human-readable byte size (B / KB / MB), e.g. `3.4 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
