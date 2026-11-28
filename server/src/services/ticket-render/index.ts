import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { LogoFile, RenderResult, TicketData, WorkerJob, WorkerReply } from './types.js';

export type { LogoFile, RenderResult, TemplateError, TicketData } from './types.js';

const MAX_TEMPLATE_BYTES = 50 * 1024;
const RENDER_TIMEOUT_MS = 3000;

let worker: Worker | null = null;
let nextId = 1;
// Jobs run strictly one at a time through this chain.
let queue: Promise<unknown> = Promise.resolve();

// Typst downloads @preview packages through the native HTTP client, which honours these
// proxy variables. Point them at a dead port so templates can never reach the network.
// (Set on the real process env: the native code reads the process environ, not a Worker's copy.)
function blockTypstNetwork(): void {
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    process.env[k] = 'http://127.0.0.1:9';
  }
  process.env.NO_PROXY = process.env.no_proxy = '';
}

function spawnWorker(): Worker {
  blockTypstNetwork();
  const isTs = __filename.endsWith('.ts');
  const file = path.join(__dirname, isTs ? 'worker.ts' : 'worker.js');
  const w = new Worker(file, isTs ? { execArgv: ['--require', 'tsx/cjs'] } : {});
  w.unref();
  return w;
}

function killWorker(): Promise<number> | undefined {
  const w = worker;
  worker = null;
  return w?.terminate();
}

function runJob(job: WorkerJob): Promise<RenderResult> {
  return new Promise((resolve) => {
    const w = (worker ??= spawnWorker());
    let done = false;
    const finish = (result: RenderResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      w.off('message', onMessage);
      w.off('error', onError);
      w.off('exit', onExit);
      resolve(result);
    };
    // Terminating/recreating the worker is the only way to stop a runaway template.
    const fail = (message: string) => {
      if (worker === w) killWorker();
      finish({ ok: false, errors: [{ message }] });
    };
    const timer = setTimeout(() => fail('Mẫu chạy quá lâu (quá 3 giây)'), RENDER_TIMEOUT_MS);
    const onMessage = (reply: WorkerReply) => {
      if (reply.id !== job.id) return;
      const r = reply.result;
      finish(r.ok ? { ok: true, png: Buffer.from(r.png) } : r);
    };
    const onError = (e: Error) => fail(`Lỗi bộ dựng phiếu: ${e.message}`);
    const onExit = () => fail('Bộ dựng phiếu đã dừng đột ngột');
    w.on('message', onMessage);
    w.on('error', onError);
    w.on('exit', onExit);
    w.postMessage(job);
  });
}

export function renderTicket(template: string, data: TicketData, logo?: LogoFile): Promise<RenderResult> {
  if (Buffer.byteLength(template, 'utf8') > MAX_TEMPLATE_BYTES) {
    return Promise.resolve({ ok: false, errors: [{ message: 'Mẫu quá lớn (tối đa 50 KB)' }] });
  }
  const job: WorkerJob = {
    id: nextId++,
    template,
    data: { ...data, logo: logo ? `/logo.${logo.ext}` : data.logo },
    logo,
  };
  const result = queue.then(() => runJob(job));
  queue = result.catch(() => undefined);
  return result;
}

export async function shutdownRenderer(): Promise<void> {
  await queue.catch(() => undefined);
  await killWorker();
}
