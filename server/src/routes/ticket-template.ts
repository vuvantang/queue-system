import { Router } from 'express';
import db from '../db.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { renderTicket } from '../services/ticket-render/index.js';
import type { TicketData } from '../services/ticket-render/types.js';
import { TICKET_FIELDS } from '../services/ticket-print.service.js';
import {
  getActiveTemplate,
  getLogoStatus,
  invalidateTicketPrintCache,
  sampleData,
} from '../services/ticket-print.db.js';

const router = Router();
router.use(authenticate, requireAdmin);

const MAX_TEMPLATE_BYTES = 50 * 1024;

function validTemplate(v: unknown): v is string {
  return typeof v === 'string' && Buffer.byteLength(v, 'utf8') <= MAX_TEMPLATE_BYTES;
}

function realSample(overrides?: Partial<TicketData>): TicketData {
  const area = db.prepare('SELECT name FROM areas WHERE is_active = 1 ORDER BY id LIMIT 1').get() as { name: string } | undefined;
  return sampleData({ ...(area ? { area: area.name } : {}), ...overrides });
}

/** Only string/number fields known to the template are taken from the client's preview data. */
function previewOverrides(data: unknown): Partial<TicketData> {
  const out: Record<string, string | number> = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const f of TICKET_FIELDS) {
      const v = (data as Record<string, unknown>)[f];
      if (f === 'logo') continue;
      if (f === 'waiting' ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'string' && v.length <= 200) {
        out[f] = v as string | number;
      }
    }
  }
  return out as Partial<TicketData>;
}

router.get('/', (_req, res) => {
  const { template, isDefault } = getActiveTemplate();
  res.json({ template, isDefault, fields: TICKET_FIELDS, logoWarning: getLogoStatus().warning });
});

router.put('/', async (req, res) => {
  const template = req.body?.template;
  if (!validTemplate(template)) {
    res.status(400).json({ errors: [{ message: 'Mẫu phải là văn bản tối đa 50 KB' }] });
    return;
  }
  const result = await renderTicket(template, realSample(), getLogoStatus().logo ?? undefined);
  if (!result.ok) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ticket_template', ?)").run(template);
  invalidateTicketPrintCache();
  res.json({ ok: true });
});

router.delete('/', (_req, res) => {
  db.prepare("DELETE FROM settings WHERE key = 'ticket_template'").run();
  invalidateTicketPrintCache();
  res.json({ ok: true });
});

router.post('/preview', async (req, res) => {
  const template = req.body?.template;
  if (!validTemplate(template)) {
    res.status(400).json({ errors: [{ message: 'Mẫu phải là văn bản tối đa 50 KB' }] });
    return;
  }
  const result = await renderTicket(template, realSample(previewOverrides(req.body?.data)), getLogoStatus().logo ?? undefined);
  if (!result.ok) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  res.type('image/png').send(result.png);
});

export default router;
