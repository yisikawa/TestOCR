const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

/** Formats a byte count as B / KB / MB with one decimal for KB and MB. */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  if (size < BYTES_PER_KB) return `${Math.round(size)} B`;
  if (size < BYTES_PER_MB) return `${(size / BYTES_PER_KB).toFixed(1)} KB`;
  return `${(size / BYTES_PER_MB).toFixed(1)} MB`;
}

/** Formats an ISO date for ja-JP; invalid values become an empty string. */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("ja-JP");
}
