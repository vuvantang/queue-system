import { Router } from 'express';
import * as ticketService from '../services/ticket.service.js';
import { manualReset, resetArea } from '../services/reset.service.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { ticketCreateLimiter, ticketPrintLimiter } from '../middleware/rate-limit.js';
import { broadcast } from '../socket.js';
import { handleCreateTicket } from './ticket-create.js';
import { getTicketPrintPng } from '../services/ticket-print.db.js';
import { createKeyedLimiter, envInt } from '../utils/throttle.js';

// Relay prints per print station, independent of the requesting IP, so anonymous
// LAN clients cannot run a station's paper out (anonymous tablets are by design).
const relayAllowed = createKeyedLimiter({
  windowMs: envInt('RELAY_RATE_WINDOW_MS', 60 * 1000),
  max: envInt('RELAY_RATE_MAX_PER_STATION', 20),
});

const router = Router();

/** Accepts 5 or "5"; returns undefined for anything that is not a positive integer. */
function toPosInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// Public: create ticket (kiosk)
router.post('/', ticketCreateLimiter, (req, res) => {
  const result = handleCreateTicket(req.body, {
    createTicket: ticketService.createTicket,
    getQueueStatus: ticketService.getQueueStatusCached,
    broadcast,
    allowRelay: (areaId, station) => relayAllowed(`${areaId}:${station}`),
  });
  res.status(result.status).json(result.body);
});

// Public: ticket image for the thermal printer (kiosk)
router.get('/:id/print.png', ticketPrintLimiter, async (req, res) => {
  const id = toPosInt(req.params.id);
  let png: Buffer | null = null;
  try {
    png = id ? await getTicketPrintPng(id) : null;
  } catch (err) {
    console.error('print.png failed:', err);
  }
  if (!png) {
    res.status(404).json({ error: 'Không tìm thấy phiếu' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.type('image/png').send(png);
});

// Staff: call next
router.post('/call-next', authenticate, (req, res) => {
  try {
    const counter_id = toPosInt(req.body?.counter_id);
    const rawSt = req.body?.service_type_id;
    const service_type_id = rawSt === undefined || rawSt === null || rawSt === '' ? undefined : toPosInt(rawSt);
    if (rawSt !== undefined && rawSt !== null && rawSt !== '' && !service_type_id) {
      res.status(400).json({ error: 'Loại dịch vụ không hợp lệ' });
      return;
    }
    if (!counter_id) {
      res.status(400).json({ error: 'Thiếu quầy' });
      return;
    }
    const result = ticketService.callNext(counter_id, req.user!.userId, service_type_id);
    if (!result) {
      res.json({ message: 'Không còn số chờ', ticket: null });
      return;
    }
    broadcast(`area:${result.ticket.area_id}`, 'ticket:called', {
      ticket: result.ticket,
      counter: result.counter,
      serviceTypeName: result.serviceTypeName,
      announceTemplate: result.announceTemplate,
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Staff: recall
router.post('/:id/recall', authenticate, (req, res) => {
  try {
    const counter_id = toPosInt(req.body?.counter_id);
    if (!counter_id) {
      res.status(400).json({ error: 'Thiếu quầy' });
      return;
    }
    const result = ticketService.recall(Number(req.params.id), counter_id);
    broadcast(`area:${result.ticket.area_id}`, 'ticket:recalled', {
      ticket: result.ticket,
      counter: result.counter,
      serviceTypeName: result.serviceTypeName,
      announceTemplate: result.announceTemplate,
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Staff: complete
router.post('/:id/complete', authenticate, (req, res) => {
  try {
    const ticket = ticketService.completeTicket(Number(req.params.id));
    broadcast(`area:${ticket.area_id}`, 'ticket:completed', { ticket });
    res.json(ticket);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Staff: skip
router.post('/:id/skip', authenticate, (req, res) => {
  try {
    const ticket = ticketService.skipTicket(Number(req.params.id));
    broadcast(`area:${ticket.area_id}`, 'ticket:skipped', { ticket });
    res.json(ticket);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Admin: reset all
router.post('/reset', authenticate, requireAdmin, (_req, res) => {
  manualReset();
  broadcast('all', 'queue:reset', {});
  res.json({ message: 'Đã reset hàng đợi' });
});

// Admin: reset by area
router.post('/reset/:areaId', authenticate, requireAdmin, (req, res) => {
  const areaId = Number(req.params.areaId);
  resetArea(areaId);
  broadcast(`area:${areaId}`, 'queue:reset', {});
  res.json({ message: 'Đã reset khu vực' });
});

export default router;
