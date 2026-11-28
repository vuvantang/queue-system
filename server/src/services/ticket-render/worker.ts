// Runs inside a worker_thread: Typst compile -> SVG -> resvg -> 1-bit PNG.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler';
import { Resvg } from '@resvg/resvg-js';
import { toOneBitPng } from './dither.js';
import type { RenderResult, TemplateError, WorkerJob, WorkerReply } from './types.js';

const PAPER_WIDTH_PX = 576;

// server/fonts from both src/services/ticket-render and dist/services/ticket-render.
const FONT_DIR = path.resolve(__dirname, '../../../fonts');

// Empty directory used as the Typst workspace root, so templates cannot read server files.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bamso-typst-'));

const MAIN_PATH = path.join(ROOT, 'main.typ');

const compiler = NodeCompiler.create({
  workspace: ROOT,
  fontArgs: [{ fontPaths: [FONT_DIR] }],
});

function toTemplateErrors(diags: any[]): TemplateError[] {
  const errors: TemplateError[] = [];
  for (const d of diags) {
    if (d.severity !== undefined && d.severity !== 1 && d.severity !== 'error') continue; // 1 = error
    const err: TemplateError = { message: String(d.message ?? 'Lỗi mẫu') };
    const start = d.range?.start;
    if (start && typeof start.line === 'number') err.line = start.line + 1;
    if (start && typeof start.character === 'number') err.column = start.character + 1;
    errors.push(err);
  }
  return errors;
}

function render(job: WorkerJob): RenderResult {
  const logoPath = job.logo ? path.join(ROOT, `logo.${job.logo.ext}`) : null;
  try {
    if (job.logo && logoPath) compiler.mapShadow(logoPath, job.logo.bytes);
    // File-backed (shadow) main so diagnostics carry line/column ranges.
    compiler.mapShadow(MAIN_PATH, Buffer.from(job.template, 'utf8'));
    const args = { mainFilePath: MAIN_PATH, inputs: { data: JSON.stringify(job.data) } };
    const res = compiler.compile(args);
    if (res.hasError()) {
      const diag = res.takeDiagnostics();
      let list: any[] = [];
      if (diag) {
        try {
          list = compiler.fetchDiagnostics(diag);
        } catch {
          list = diag.shortDiagnostics;
        }
      }
      const errors = toTemplateErrors(list);
      return { ok: false, errors: errors.length ? errors : [{ message: 'Mẫu không biên dịch được' }] };
    }
    const doc = res.result;
    if (!doc) return { ok: false, errors: [{ message: 'Mẫu không tạo ra trang nào' }] };
    const svg = compiler.svg(doc);
    const img = new Resvg(svg, {
      fitTo: { mode: 'width', value: PAPER_WIDTH_PX },
      background: 'white',
      font: { loadSystemFonts: false },
    }).render();
    return { ok: true, png: toOneBitPng(img.pixels, img.width, img.height) };
  } catch (e) {
    return { ok: false, errors: [{ message: e instanceof Error ? e.message : String(e) }] };
  } finally {
    if (logoPath) compiler.unmapShadow(logoPath);
    compiler.resetShadow();
  }
}

parentPort!.on('message', (job: WorkerJob) => {
  const reply: WorkerReply = { id: job.id, result: render(job) };
  parentPort!.postMessage(reply);
});
