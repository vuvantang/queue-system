import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketPrintService, type TicketPrintDeps, type TicketRow } from './ticket-print.service.js';
import { DEFAULT_TICKET_TEMPLATE } from '../templates/ticket-default.js';

const TODAY = '2026-11-28';
const PNG = Buffer.from('png-bytes');

function setup(opts: { settings?: Record<string, string>; tickets?: (TicketRow & { status: string })[]; uploads?: Record<string, Buffer>; failTemplate?: string; firstService?: { service_name: string; area_name: string } } = {}) {
  const settings = { org_name: 'Org X', ...opts.settings };
  const tickets = opts.tickets ?? [
    { id: 1, ticket_number: '001', area_id: 1, created_at: `${TODAY} 08:05:00`, service_name: 'S', area_name: 'A1', status: 'waiting' },
    { id: 2, ticket_number: '002', area_id: 1, created_at: `${TODAY} 08:06:00`, service_name: 'S', area_name: 'A1', status: 'waiting' },
    { id: 3, ticket_number: '003', area_id: 1, created_at: `${TODAY} 08:07:00`, service_name: 'S', area_name: 'A1', status: 'waiting' },
    { id: 4, ticket_number: '001', area_id: 2, created_at: `${TODAY} 08:07:00`, service_name: 'S', area_name: 'A2', status: 'waiting' },
    { id: 5, ticket_number: '050', area_id: 1, created_at: '2026-11-27 17:00:00', service_name: 'S', area_name: 'A1', status: 'skipped' },
  ];
  const renders: { template: string; logo: unknown }[] = [];
  const deps: TicketPrintDeps = {
    getSetting: (k) => (settings as Record<string, string>)[k],
    getTicket: (id) => tickets.find((t) => t.id === id),
    countWaiting: (areaId, id) => tickets.filter((t) => t.area_id === areaId && t.status === 'waiting' && t.id <= id).length,
    readUpload: (p) => opts.uploads?.[p] ?? null,
    render: async (template, _data, logo) => {
      renders.push({ template, logo });
      if (template === opts.failTemplate) return { ok: false, errors: [{ message: 'boom' }] };
      return { ok: true, png: PNG };
    },
    firstActiveService: () => opts.firstService,
    now: () => new Date(2026, 10, 28, 9, 5),
    today: () => TODAY,
  };
  return { svc: createTicketPrintService(deps), renders, settings };
}

test('waiting counts waiting tickets with id <= ticket id in same area', () => {
  const { svc } = setup();
  assert.equal(svc.buildTicketData(2)!.waiting, 2);
  assert.equal(svc.buildTicketData(3)!.waiting, 3);
  assert.equal(svc.buildTicketData(4)!.waiting, 1); // other area not counted
});

test('builds formatted data', () => {
  const d = setup().svc.buildTicketData(1)!;
  assert.deepEqual(d, { ticket: '001', service: 'S', area: 'A1', org: 'Org X', date: '28/11/2026', time: '08:05', waiting: 1, logo: null });
});

test('ticket from a previous day returns null', async () => {
  const { svc } = setup();
  assert.equal(svc.buildTicketData(5), null);
  assert.equal(await svc.getTicketPrintPng(5), null);
  assert.equal(svc.buildTicketData(999), null);
});

test('webp logo => logo null and logoWarning set', () => {
  const { svc } = setup({ settings: { logo: '/uploads/logo-1.webp' }, uploads: { '/uploads/logo-1.webp': Buffer.from('x') } });
  assert.equal(svc.loadLogo(), null);
  assert.equal(svc.getLogoStatus().warning, 'Logo dạng .webp không in được trên phiếu, hãy tải logo PNG hoặc JPG');
});

test('missing logo file => logo null', () => {
  const { svc } = setup({ settings: { logo: '/uploads/logo-1.png' } });
  assert.equal(svc.loadLogo(), null);
  assert.equal(svc.getLogoStatus().warning, null);
});

test('png logo is loaded', () => {
  const bytes = Buffer.from('p');
  const { svc } = setup({ settings: { logo: '/uploads/logo-1.png' }, uploads: { '/uploads/logo-1.png': bytes } });
  assert.deepEqual(svc.loadLogo(), { ext: 'png', bytes });
});

test('broken saved template falls back to default and still returns PNG', async () => {
  const { svc, renders } = setup({ settings: { ticket_template: 'BROKEN' }, failTemplate: 'BROKEN' });
  const origErr = console.error;
  console.error = () => {};
  try {
    assert.equal(await svc.getTicketPrintPng(1), PNG);
  } finally {
    console.error = origErr;
  }
  assert.deepEqual(renders.map((r) => r.template), ['BROKEN', DEFAULT_TICKET_TEMPLATE]);
});

test('second call is served from cache (render called once)', async () => {
  const { svc, renders } = setup();
  await svc.getTicketPrintPng(1);
  await svc.getTicketPrintPng(1);
  assert.equal(renders.length, 1);
});

test('invalidate clears cache (render called again)', async () => {
  const { svc, renders } = setup();
  await svc.getTicketPrintPng(1);
  svc.invalidateTicketPrintCache();
  await svc.getTicketPrintPng(1);
  assert.equal(renders.length, 2);
});

test('changing the template changes the cache key', async () => {
  const { svc, renders, settings } = setup();
  await svc.getTicketPrintPng(1);
  (settings as Record<string, string>).ticket_template = 'NEW';
  await svc.getTicketPrintPng(1);
  assert.equal(renders.length, 2);
});

test('cache is bounded to 200 entries', async () => {
  const tickets = Array.from({ length: 250 }, (_, i) => ({
    id: i + 1, ticket_number: String(i + 1), area_id: 1, created_at: `${TODAY} 08:00:00`, service_name: 'S', area_name: 'A', status: 'waiting',
  }));
  const { svc, renders } = setup({ tickets });
  for (let i = 1; i <= 250; i++) await svc.getTicketPrintPng(i);
  await svc.getTicketPrintPng(1); // evicted => re-render
  assert.equal(renders.length, 251);
  await svc.getTicketPrintPng(250); // still cached
  assert.equal(renders.length, 251);
});

test('sampleData: ticket 003, first active service/area, current date and time', () => {
  const { svc } = setup({ firstService: { service_name: 'Đăng ký xe', area_name: 'Khu A' } });
  assert.deepEqual(svc.sampleData(), { ticket: '003', service: 'Đăng ký xe', area: 'Khu A', org: 'Org X', date: '28/11/2026', time: '09:05', waiting: 5, logo: null });
});

test('sampleData: falls back to sample strings when no service exists; overrides win', () => {
  const { svc } = setup();
  const d = svc.sampleData({ service: 'Z' });
  assert.equal(d.service, 'Z');
  assert.equal(d.area, 'Khu vực 1');
  assert.equal(d.ticket, '003');
});
