/**
 * Parses a print station id. Returns undefined when absent, null when invalid,
 * otherwise the trimmed lower-case id (a-z, 0-9, _ and -, max 32 chars).
 */
export function parsePrintStation(v: unknown): string | undefined | null {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9_-]{1,32}$/.test(s) ? s : null;
}
