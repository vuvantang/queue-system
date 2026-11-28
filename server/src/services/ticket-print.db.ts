import fs from 'node:fs';
import path from 'node:path';
import db from '../db.js';
import { UPLOAD_DIR } from '../utils/uploads.js';
import { renderTicket } from './ticket-render/index.js';
import { createTicketPrintService } from './ticket-print.service.js';

/** DB/filesystem wiring of the ticket print service (kept thin and untested; logic lives in the service). */
const svc = createTicketPrintService({
  getSetting: (key) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value,
  getTicket: (id) =>
    db
      .prepare(
        `SELECT t.id, t.ticket_number, t.area_id, t.created_at, st.name AS service_name, a.name AS area_name
         FROM tickets t
         JOIN service_types st ON st.id = t.service_type_id
         JOIN areas a ON a.id = t.area_id
         WHERE t.id = ?`,
      )
      .get(id) as any,
  countWaiting: (areaId, ticketId) =>
    (db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE area_id = ? AND status = 'waiting' AND id <= ?").get(areaId, ticketId) as { n: number }).n,
  readUpload: (publicPath) => {
    const m = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(publicPath);
    if (!m) return null;
    try {
      return fs.readFileSync(path.join(UPLOAD_DIR, m[1]));
    } catch {
      return null;
    }
  },
  firstActiveService: () =>
    db
      .prepare(
        `SELECT st.name AS service_name, a.name AS area_name FROM service_types st
         JOIN areas a ON a.id = st.area_id
         WHERE st.is_active = 1 AND a.is_active = 1 ORDER BY st.id LIMIT 1`,
      )
      .get() as { service_name: string; area_name: string } | undefined,
  now: () => new Date(),
  render: renderTicket,
  today: () => new Date().toLocaleDateString('en-CA'),
});

export const {
  getActiveTemplate,
  getLogoStatus,
  loadLogo,
  buildTicketData,
  getTicketPrintPng,
  invalidateTicketPrintCache,
  sampleData,
} = svc;
