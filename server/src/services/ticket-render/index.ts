import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogoFile, RenderResult, TicketData, WorkerJob, WorkerReply } from './types.js';

export type { LogoFile, RenderResult, TemplateError, TicketData } from './types.js';

const MAX_TEMPLATE_BYTES = 50 * 1024;
const RENDER_TIMEOUT_MS = 3000;

const CHILD_ENV_ALLOW = new Set(['PATH', 'SystemRoot', 'WINDIR', 'TMPDIR', 'TEMP', 'TMP', 'LANG']);

type Renderer = { child: ChildProcess; base: string };

let renderer: Renderer | null = null;
let nextId = 1;
// Jobs run strictly one at a time through this chain.
let queue: Promise<unknown> = Promise.resolve();

function spawnRenderer(): Renderer {
  // base/root = empty Typst workspace; base/home = fake HOME so the host's Typst package cache
  // (e.g. ~/Library/Caches/typst, ~/.cache/typst) is not visible to templates.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bamso-typst-'));
  const root = path.join(base, 'root');
  const home = path.join(base, 'home');
  fs.mkdirSync(root);
  fs.mkdirSync(home);

  // Typst downloads @preview packages through a native HTTP client that honours the proxy
  // variables: point them at a dead port. Set ONLY in the child's env, never in this process.
  const deadProxy = 'http://127.0.0.1:9';
  // Allowlist (not process.env) so secrets such as JWT_SECRET never reach the child.
  const inherited: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && (CHILD_ENV_ALLOW.has(k) || k.startsWith('LC_'))) inherited[k] = v;
  }
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CONFIG_HOME: path.join(home, 'config'),
    HTTP_PROXY: deadProxy,
    HTTPS_PROXY: deadProxy,
    ALL_PROXY: deadProxy,
    http_proxy: deadProxy,
    https_proxy: deadProxy,
    all_proxy: deadProxy,
    NO_PROXY: '',
    no_proxy: '',
    BAMSO_TYPST_ROOT: root,
  };

  const isTs = __filename.endsWith('.ts');
  const file = path.join(__dirname, isTs ? 'worker.ts' : 'worker.js');
  const child = fork(file, [], {
    env,
    execArgv: isTs ? ['--require', 'tsx/cjs'] : [],
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  child.unref();
  // The IPC channel keeps the event loop alive; unref it too so an idle renderer never blocks exit.
  (child.channel as { unref?: () => void } | undefined)?.unref?.();
  const r: Renderer = { child, base };
  child.once('exit', () => cleanup(r));
  return r;
}

function cleanup(r: Renderer): void {
  if (renderer === r) renderer = null;
  try {
    fs.rmSync(r.base, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

/** SIGKILL the child (the only way to stop a synchronous native compile) and drop its tmp dir. */
function killRenderer(): Promise<void> {
  const r = renderer;
  if (!r) return Promise.resolve();
  renderer = null;
  return new Promise((resolve) => {
    if (r.child.exitCode !== null || r.child.signalCode !== null) {
      cleanup(r);
      return resolve();
    }
    r.child.once('exit', () => resolve());
    r.child.kill('SIGKILL');
  });
}

function runJob(job: WorkerJob): Promise<RenderResult> {
  return new Promise((resolve) => {
    let r: Renderer;
    try {
      r = renderer ??= spawnRenderer();
    } catch (e) {
      return resolve({ ok: false, errors: [{ message: `Không khởi động được bộ dựng phiếu: ${(e as Error).message}` }] });
    }
    const child = r.child;
    let done = false;
    const finish = (result: RenderResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('error', onError);
      child.off('exit', onExit);
      resolve(result);
    };
    const fail = (message: string) => {
      if (renderer === r) void killRenderer();
      finish({ ok: false, errors: [{ message }] });
    };
    const timer = setTimeout(() => fail('Mẫu chạy quá lâu (quá 3 giây)'), RENDER_TIMEOUT_MS);
    const onMessage = (reply: WorkerReply) => {
      if (reply.id !== job.id) return;
      const res = reply.result;
      finish(res.ok ? { ok: true, png: Buffer.from(res.png) } : res);
    };
    const onError = (e: Error) => fail(`Lỗi bộ dựng phiếu: ${e.message}`);
    const onExit = () => fail('Bộ dựng phiếu đã dừng đột ngột');
    child.on('message', onMessage);
    child.on('error', onError);
    child.on('exit', onExit);
    try {
      child.send(job, (err) => {
        if (err) fail(`Lỗi gửi mẫu tới bộ dựng phiếu: ${err.message}`);
      });
    } catch (e) {
      fail(`Lỗi gửi mẫu tới bộ dựng phiếu: ${(e as Error).message}`);
    }
  });
}

/** PID of the current renderer child (for tests), or null when none is running. */
export function rendererPid(): number | null {
  return renderer?.child.pid ?? null;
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
  const result = queue.then(() => runJob(job)).catch(
    (e): RenderResult => ({ ok: false, errors: [{ message: e instanceof Error ? e.message : String(e) }] }),
  );
  queue = result;
  return result;
}

export async function shutdownRenderer(): Promise<void> {
  await queue.catch(() => undefined);
  await killRenderer();
}
