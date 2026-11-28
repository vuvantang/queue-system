import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { renderTicket, shutdownRenderer, type LogoFile } from './index.js';
import { DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA } from '../../templates/ticket-default.js';

after(() => shutdownRenderer());

// 1x1 transparent-ish red PNG
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);

function errText(r: Awaited<ReturnType<typeof renderTicket>>): string {
  return r.ok ? '' : JSON.stringify(r.errors);
}

test('default template renders 576px wide PNG', async () => {
  const r = await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
  assert.equal(r.ok, true, errText(r));
  if (!r.ok) return;
  const png = PNG.sync.read(r.png);
  assert.equal(png.width, 576);
  assert.ok(png.height > 100, `height ${png.height}`);
  assert.equal(png.depth, 1);
});

test('vietnamese text renders (no error, font loaded)', async () => {
  const r = await renderTicket('#text(font:"Be Vietnam Pro")[Đang chờ]', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, true, errText(r));
});

test('syntax error returns message with position', async () => {
  const r = await renderTicket('#let x = (', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.errors[0].message, /unclosed/);
  assert.equal(r.errors[0].line, 1);
});

test('cannot read server files', async () => {
  for (const p of ['/etc/passwd', '../data/.jwt-secret', '../../../etc/passwd']) {
    const r = await renderTicket(`#read("${p}")`, SAMPLE_TICKET_DATA);
    assert.equal(r.ok, false, p);
  }
});

test('no network packages', async () => {
  const r = await renderTicket('#import "@preview/tiaoma:0.2.0": *', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
});

test('runaway template times out (3s) and renderer recovers', async () => {
  const t = Date.now();
  const r = await renderTicket('#for i in range(100000000) { let x = i * 2 }', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
  assert.match(errText(r), /quá lâu/);
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t}ms`);
  const ok = await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
  assert.equal(ok.ok, true, errText(ok));
});

test('infinite recursion / loop fails fast', async () => {
  const t = Date.now();
  const r = await renderTicket('#let f(n) = f(n+1)\n#f(0)', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t}ms`);
});

test('template over 50 KB rejected', async () => {
  const r = await renderTicket('x'.repeat(51 * 1024), SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
});

test('logo is available at d.logo', async () => {
  const logo: LogoFile = { ext: 'png', bytes: PNG_1X1 };
  const r = await renderTicket('#image(json(bytes(sys.inputs.data)).logo)', SAMPLE_TICKET_DATA, logo);
  assert.equal(r.ok, true, errText(r));
});

test('logo does not leak into a later render without logo', async () => {
  const r = await renderTicket('#image("/logo.png")', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
});
