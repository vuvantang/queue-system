// Runs in a forked child process (so a runaway compile can be SIGKILLed):
// Typst compile -> SVG -> resvg -> 1-bit PNG.
import path from 'node:path';
import { NodeCompiler } from '@myriaddreamin/typst-ts-node-compiler';
import { Resvg } from '@resvg/resvg-js';
import { toOneBitPng } from './dither.js';
import type { RenderResult, TemplateError, WorkerJob, WorkerReply } from './types.js';

const PAPER_WIDTH_PX = 576;

// server/fonts from both src/services/ticket-render and dist/services/ticket-render.
const FONT_DIR = path.resolve(__dirname, '../../../fonts');

// Empty directory (created by the parent) used as the Typst workspace root,
// so templates cannot read server files.
const ROOT = process.env.BAMSO_TYPST_ROOT!;

const MAIN_PATH = path.join(ROOT, 'main.typ');

// KNOWN LIMITATION: typst-ts-node-compiler 0.7.0 exposes no option to disable system font
// discovery (CompileArgs only has fontArgs/workspace/inputs), so host system fonts remain
// usable (e.g. macOS: `#text(font: "Helvetica", fallback: false)` renders glyphs). fontPaths only
// ADDS server/fonts. Fonts still cannot read files or reach the network; only glyph sources leak.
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

process.on('message', (msg: any) => {
  // 'advanced' IPC serialization: Buffers arrive as plain Uint8Arrays.
  const job: WorkerJob = msg;
  if (job.logo) job.logo = { ext: job.logo.ext, bytes: Buffer.from(job.logo.bytes) };
  const reply: WorkerReply = { id: job.id, result: render(job) };
  process.send!(reply);
});
process.on('disconnect', () => process.exit(0));
