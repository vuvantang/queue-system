import crypto from 'node:crypto';
import { DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA } from '../templates/ticket-default.js';
import type { LogoFile, RenderResult, TicketData } from './ticket-render/types.js';

/** Fields a template can read from `sys.inputs.data`. */
export const TICKET_FIELDS = ['ticket', 'service', 'area', 'org', 'date', 'time', 'waiting', 'logo'];

const MAX_CACHE_ENTRIES = 200;
const PRINTABLE_LOGO_EXT = ['png', 'jpg', 'jpeg', 'gif'];

export interface TicketRow {
  id: number;
  ticket_number: string;
  area_id: number;
  /** Local time, `YYYY-MM-DD HH:MM:SS` (SQLite datetime('now','localtime')). */
  created_at: string;
  service_name: string;
  area_name: string;
}

export interface TicketPrintDeps {
  getSetting: (key: string) => string | undefined;
  getTicket: (ticketId: number) => TicketRow | undefined;
  /** Count of `waiting` tickets of the area with id <= ticketId. */
  countWaiting: (areaId: number, ticketId: number) => number;
  /** Reads a file by its public path (e.g. `/uploads/logo-1.png`); null if missing/unreadable. */
  readUpload: (publicPath: string) => Buffer | null;
  render: (template: string, data: TicketData, logo?: LogoFile) => Promise<RenderResult>;
  /** First active service type (by id) with its area name, for preview sample data. */
  firstActiveService: () => { service_name: string; area_name: string } | undefined;
  /** Current local time. */
  now: () => Date;
  /** Today's date as `YYYY-MM-DD` (local). */
  today: () => string;
}

export interface LogoStatus {
  logo: LogoFile | null;
  warning: string | null;
}

const sha = (v: string | Buffer) => crypto.createHash('sha1').update(v).digest('hex');

export function createTicketPrintService(deps: TicketPrintDeps) {
  const cache = new Map<string, Buffer>();

  function getActiveTemplate(): { template: string; isDefault: boolean } {
    const saved = deps.getSetting('ticket_template');
    return saved ? { template: saved, isDefault: false } : { template: DEFAULT_TICKET_TEMPLATE, isDefault: true };
  }

  function getLogoStatus(): LogoStatus {
    const p = deps.getSetting('logo');
    if (!p) return { logo: null, warning: null };
    const ext = (/\.([a-z0-9]+)$/i.exec(p)?.[1] ?? '').toLowerCase();
    if (!PRINTABLE_LOGO_EXT.includes(ext)) {
      return { logo: null, warning: `Logo dạng .${ext} không in được trên phiếu, hãy tải logo PNG hoặc JPG` };
    }
    const bytes = deps.readUpload(p);
    if (!bytes) return { logo: null, warning: null };
    return { logo: { ext: ext as LogoFile['ext'], bytes }, warning: null };
  }

  function loadLogo(): LogoFile | null {
    return getLogoStatus().logo;
  }

  function buildTicketData(ticketId: number): TicketData | null {
    const t = deps.getTicket(ticketId);
    if (!t || t.created_at.slice(0, 10) !== deps.today()) return null;
    const [y, m, d] = t.created_at.slice(0, 10).split('-');
    return {
      ticket: t.ticket_number,
      service: t.service_name,
      area: t.area_name,
      org: deps.getSetting('org_name') ?? '',
      date: `${d}/${m}/${y}`,
      time: t.created_at.slice(11, 16),
      waiting: deps.countWaiting(t.area_id, t.id),
      logo: null,
    };
  }

  async function getTicketPrintPng(ticketId: number): Promise<Buffer | null> {
    const data = buildTicketData(ticketId);
    if (!data) return null;
    const { template } = getActiveTemplate();
    const logo = loadLogo() ?? undefined;
    const key = `${ticketId}:${sha(template)}:${logo ? sha(logo.bytes) : '-'}`;
    const hit = cache.get(key);
    if (hit) return hit;

    let result = await deps.render(template, data, logo);
    if (!result.ok) {
      console.error('Mẫu phiếu đã lưu bị lỗi, dùng mẫu mặc định:', JSON.stringify(result.errors));
      result = await deps.render(DEFAULT_TICKET_TEMPLATE, data, logo);
    }
    if (!result.ok) {
      console.error('Không dựng được phiếu in:', JSON.stringify(result.errors));
      return null;
    }
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, result.png);
    return result.png;
  }

  function invalidateTicketPrintCache(): void {
    cache.clear();
  }

  /** Sample data for preview/validation, with the real org, first active service/area names and the current date/time. */
  function sampleData(overrides?: Partial<TicketData>): TicketData {
    const svc = deps.firstActiveService();
    const n = deps.now();
    const p2 = (v: number) => String(v).padStart(2, '0');
    return {
      ...SAMPLE_TICKET_DATA,
      ...(svc ? { service: svc.service_name, area: svc.area_name } : {}),
      org: deps.getSetting('org_name') || SAMPLE_TICKET_DATA.org,
      date: `${p2(n.getDate())}/${p2(n.getMonth() + 1)}/${n.getFullYear()}`,
      time: `${p2(n.getHours())}:${p2(n.getMinutes())}`,
      ...overrides,
    };
  }

  return {
    getActiveTemplate,
    getLogoStatus,
    loadLogo,
    buildTicketData,
    getTicketPrintPng,
    invalidateTicketPrintCache,
    sampleData,
  };
}
