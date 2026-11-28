import { parsePrintStation } from '../utils/print-station.js';

export interface CreateTicketDeps {
  createTicket: (serviceTypeId: number) => { area_id: number; [k: string]: any };
  getQueueStatus: (areaId: number) => { waiting_count: number };
  broadcast: (room: string, event: string, payload: unknown) => void;
  /** Per-station relay budget (independent of client IP); false = do not relay this print. */
  allowRelay?: (areaId: number, printStation: string) => boolean;
}

/** Accepts 5 or "5"; returns undefined for anything that is not a positive integer. */
export function toPosInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Pure logic of POST /api/tickets (kiosk), with injected dependencies. */
export function handleCreateTicket(body: any, deps: CreateTicketDeps): { status: number; body: unknown } {
  const service_type_id = toPosInt(body?.service_type_id);
  if (!service_type_id) return { status: 400, body: { error: 'Thiếu loại dịch vụ' } };
  const print_station = parsePrintStation(body?.print_station);
  if (print_station === null) return { status: 400, body: { error: 'Mã trạm in không hợp lệ' } };

  let ticket;
  try {
    ticket = deps.createTicket(service_type_id);
  } catch (err: any) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 400;
    return { status, body: { error: err.message } };
  }

  // The ticket exists now: failures below must not turn the response into an error.
  try {
    const room = `area:${ticket.area_id}`;
    deps.broadcast(room, 'ticket:created', { ticket });
    if (print_station && deps.allowRelay && !deps.allowRelay(ticket.area_id, print_station)) {
      console.warn(`Print relay to station "${print_station}" throttled (area ${ticket.area_id})`);
    } else if (print_station) {
      deps.broadcast(room, 'ticket:print', {
        ticket,
        print_station,
        waiting_count: deps.getQueueStatus(ticket.area_id).waiting_count,
      });
    }
  } catch (err) {
    console.error('Ticket created but broadcast/print relay failed:', err);
  }
  return { status: 201, body: ticket };
}
