// Pure helpers for relaying ticket print jobs to a print station.
// normalizeStation must follow the same rule as server/src/utils/print-station.ts.

const STATION_RE = /^[a-z0-9_-]{1,32}$/;

/** Trims and lowercases a print station id. Returns null when empty or invalid. */
export function normalizeStation(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.trim().toLowerCase();
  return STATION_RE.test(t) ? t : null;
}

/** Derives a default station id from a hostname (max 32 chars, falls back to 'kiosk'). */
export function stationFromHostname(h: string): string {
  const id = h.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32);
  return id || 'kiosk';
}

/** Remembers recently printed ticket ids so each ticket is relayed only once. */
export class RelayFilter {
  private readonly seen = new Set<number>();

  constructor(private readonly max = 200) {}

  /**
   * Returns true when the event targets this station and its ticket has not been
   * accepted before. The id is recorded only on acceptance.
   */
  accept(
    evt: { ticket: { id: number }; print_station: string },
    myStation: string | null,
    enabled: boolean,
  ): boolean {
    if (!enabled) return false;
    const me = normalizeStation(myStation);
    if (me === null) return false;
    if (normalizeStation(evt.print_station) !== me) return false;
    const id = evt.ticket.id;
    if (this.seen.has(id)) return false;

    this.seen.add(id);
    if (this.seen.size > this.max) {
      const oldest = this.seen.values().next().value as number;
      this.seen.delete(oldest);
    }
    return true;
  }
}
