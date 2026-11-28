import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import os from 'node:os';
import { renderTicket, shutdownRenderer, rendererPid, type LogoFile } from './index.js';
import { DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA } from '../../templates/ticket-default.js';
import { MAX_TICKET_HEIGHT_PX, PAPER_WIDTH_PX } from './limits.js';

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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('runaway template times out (3s), child is SIGKILLed, renderer recovers', async () => {
  const t = Date.now();
  const pending = renderTicket('#for i in range(100000000) { let x = i * 2 }', SAMPLE_TICKET_DATA);
  await new Promise((res) => setImmediate(res));
  const pid = rendererPid();
  assert.ok(pid !== null, 'renderer child spawned');
  const r = await pending;
  assert.equal(r.ok, false);
  assert.match(errText(r), /quá lâu/);
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t}ms`);
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && isAlive(pid)) await new Promise((res) => setTimeout(res, 20));
  assert.equal(isAlive(pid), false, 'timed-out renderer child must be dead within 1s');
  const ok = await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
  assert.equal(ok.ok, true, errText(ok));
});

test('shutdownRenderer resolves promptly and removes tmp dirs', async () => {
  const pid = rendererPid();
  assert.ok(pid !== null);
  const t = Date.now();
  await shutdownRenderer();
  assert.ok(Date.now() - t < 2000, `shutdown took ${Date.now() - t}ms`);
  assert.equal(isAlive(pid), false);
  assert.equal(rendererPid(), null);
});

test('parent process.env is not modified (no proxy leak)', async () => {
  await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
  assert.notEqual(process.env.HTTPS_PROXY, 'http://127.0.0.1:9');
  assert.notEqual(process.env.HOME, undefined);
  assert.ok(!(process.env.HOME ?? '').includes('bamso-typst-'));
});

test('respawns do not leak tmp dirs', async () => {
  const count = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('bamso-typst-')).length;
  await shutdownRenderer();
  const before = count();
  for (let i = 0; i < 3; i++) {
    await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
    await shutdownRenderer();
  }
  assert.equal(count(), before);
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

test('page too tall after scaling to 576 px is rejected before rasterizing', async () => {
  const r = await renderTicket('#set page(width: 10pt, height: 200pt, margin: 0pt)\nx', SAMPLE_TICKET_DATA);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.errors[0].message, /Phiếu quá dài: cao \d+ px sau khi co về khổ 576 px \(tối đa 4000 px\)/);
});

test('default template is within the printable limits', async () => {
  const r = await renderTicket(DEFAULT_TICKET_TEMPLATE, SAMPLE_TICKET_DATA);
  assert.equal(r.ok, true, errText(r));
  if (!r.ok) return;
  const png = PNG.sync.read(r.png);
  assert.equal(png.width, PAPER_WIDTH_PX);
  assert.ok(png.height <= MAX_TICKET_HEIGHT_PX, `height ${png.height}`);
});
