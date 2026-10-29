import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { SandboxErrorCode, SandboxInstallEvent, SandboxPlatform, SandboxRestart } from '../../../shared/sandbox';
import { runCommand } from '../exec';
import { elevate, elevationFailure, elevationFor, lockDownWindowsDir, shQuote, type ElevatedCommand } from './elevate';
import type { PinnedFile } from './pins';
import type { InstallCommand, InstallPlan } from './types';

export class SandboxInstallError extends Error {
  constructor(readonly code: SandboxErrorCode, message: string) { super(message); }
}

/** Splits a byte stream into lines. A bare \r (progress bars) ends a line too, so they don't pile up. */
export function lineSplitter(onLine: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: Buffer | string) {
      const parts = (rest + chunk.toString()).replace(/\r\n/g, '\n').split(/[\r\n]/);
      rest = parts.pop()!;
      for (const p of parts) if (p.trim()) onLine(p);
    },
    flush() { if (rest.trim()) onLine(rest); rest = ''; },
  };
}

export type ChildLike = Pick<ChildProcess, 'stdout' | 'stderr' | 'on' | 'kill'>;
export type SpawnFn = (argv: string[], env?: Record<string, string>) => ChildLike;

type EventBody = SandboxInstallEvent extends infer E ? E extends unknown ? Omit<E, 'runId' | 'actionId' | 'at'> : never : never;
export type InstallOutcome = { ok: true; restart: SandboxRestart } | { ok: false; code: SandboxErrorCode; message: string };

export interface ExecuteOptions {
  runId: string;
  platform: SandboxPlatform;
  dryRun: boolean;
  spawn: SpawnFn;
  emit(event: SandboxInstallEvent): void;
  scratchDir: string;
  /** Free space where installs land, for plans with `minFreeGb`. */
  freeGb?: number;
  /** Pause between dry-run steps so the wizard's streaming can be seen. */
  dryRunDelayMs?: number;
  now?: () => number;
  signal?: AbortSignal;
  /** Runs before `done`/`error` is sent (saving the run, registering a relaunch), so the wizard never sees a stale state. */
  finish?(outcome: InstallOutcome): Promise<void>;
  /** For tests: replaces the global fetch used by verified downloads. */
  fetch?: typeof fetch;
  /** For tests: replaces the Windows icacls lock-down of the per-run elevation folder. */
  lockDown?(dir: string): Promise<void>;
}

/** Placeholder for the per-run folder in previews and dry runs, where no folder is created. */
export const PRIVATE_DIR_PLACEHOLDER = '<private folder>';

export const displayCommand = (argv: string[], env?: Record<string, string>) =>
  [...Object.entries(env ?? {}).map(([k, v]) => `${k}=${shQuote(v)}`), ...argv.map(shQuote)].join(' ');
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
});

export async function executePlan(plan: InstallPlan, o: ExecuteOptions): Promise<InstallOutcome> {
  const now = o.now ?? Date.now;
  const send = (body: EventBody) => o.emit({ runId: o.runId, actionId: plan.actionId, at: now(), ...body } as SandboxInstallEvent);
  const elevation = plan.commands.some(c => c.kind === 'run' && c.elevate) ? elevationFor(o.platform) : null;
  send({ kind: 'start', title: plan.title, dryRun: o.dryRun, elevation });
  let outcome: InstallOutcome;
  try {
    if (plan.minFreeGb && o.freeGb !== undefined && o.freeGb < plan.minFreeGb) {
      throw new SandboxInstallError('DISK_SPACE', `This needs about ${plan.minFreeGb} GB free, and there's ${o.freeGb.toFixed(1)} GB. Nothing was changed.`);
    }
    const total = plan.commands.length;
    for (const [i, cmd] of plan.commands.entries()) {
      if (o.signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
      send({ kind: 'progress', fraction: i / total, label: cmd.label });
      await runOne(cmd, o, send, elevation, (fraction, bytesReceived, totalBytes) => send({ kind: 'progress', fraction: (i + fraction) / total, label: cmd.label, bytesReceived, totalBytes }));
      if (o.signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
    }
    send({ kind: 'progress', fraction: 1, label: 'Finished' });
    outcome = { ok: true, restart: plan.restart };
  } catch (e) {
    outcome = e instanceof SandboxInstallError ? { ok: false, code: e.code, message: e.message } : { ok: false, code: 'UNKNOWN', message: e instanceof Error ? e.message : String(e) };
  }
  try { await o.finish?.(outcome); } catch (e) { send({ kind: 'log', stream: 'stderr', line: `Couldn't save setup progress: ${e instanceof Error ? e.message : String(e)}` }); }
  send(outcome.ok ? { kind: 'done', recheck: true, restart: outcome.restart } : { kind: 'error', code: outcome.code, message: outcome.message });
  return outcome;
}

async function runOne(cmd: InstallCommand, o: ExecuteOptions, send: (b: EventBody) => void, elevation: string | null, progress: (fraction: number, received: number, total?: number) => void) {
  switch (cmd.kind) {
    case 'mkdir':
      if (o.dryRun) send({ kind: 'log', stream: 'info', line: `[dry run] would create ${cmd.dir}` });
      else fs.mkdirSync(cmd.dir, { recursive: true });
      return;
    case 'manual':
      for (const line of cmd.lines) send({ kind: 'log', stream: 'info', line });
      return;
    case 'json-merge':
      if (o.dryRun) { send({ kind: 'log', stream: 'info', line: `[dry run] would merge ${JSON.stringify(cmd.merge)} into ${cmd.file}` }); return; }
      mergeJsonFile(cmd.file, cmd.merge);
      send({ kind: 'log', stream: 'stdout', line: `Updated ${cmd.file}` });
      return;
    case 'download':
      if (o.dryRun) {
        send({ kind: 'log', stream: 'info', line: `[dry run] would download ${cmd.pin.url} to ${cmd.file} and check SHA-256 ${cmd.pin.sha256}` });
        return;
      }
      send({ kind: 'log', stream: 'info', line: (await downloadVerified(cmd.pin, cmd.file, o.fetch ?? fetch, o.signal, progress)) === 'cached'
        ? `Already downloaded; SHA-256 matches (${path.basename(cmd.file)}).` : `Downloaded ${path.basename(cmd.file)}; SHA-256 verified.` });
      return;
    case 'run': {
      const out = (line: string) => send({ kind: 'log', stream: 'stdout', line });
      const err = (line: string) => send({ kind: 'log', stream: 'stderr', line });
      if (o.dryRun) {
        send({ kind: 'log', stream: 'info', line: `[dry run] ${cmd.label}${cmd.elevate ? ` (asks for permission via ${elevation})` : ''}` });
        send({ kind: 'log', stream: 'info', line: `[dry run] would run: ${displayCommand(cmd.argv, cmd.env)}` });
        if (cmd.elevate) send({ kind: 'log', stream: 'info', line: `[dry run] as: ${displayCommand(elevate(o.platform, cmd.argv, PRIVATE_DIR_PLACEHOLDER).argv)}` });
        if (o.dryRunDelayMs) await sleep(o.dryRunDelayMs, o.signal);
        return;
      }
      if (!cmd.elevate) return runStreaming({ argv: cmd.argv }, cmd, o, out, err);
      if (o.platform !== 'win32') return runStreaming(elevate(o.platform, cmd.argv, ''), cmd, o, out, err);
      // A fresh folder per elevated command: random name, locked to this user and SYSTEM, removed afterwards.
      fs.mkdirSync(o.scratchDir, { recursive: true });
      const dir = path.join(o.scratchDir, `relay-elevated-${randomUUID()}`);
      fs.mkdirSync(dir, { mode: 0o700 });
      try {
        try { await (o.lockDown ?? (d => lockDownWindowsDir(d, runCommand)))(dir); } catch (e) {
          throw new SandboxInstallError('UNKNOWN', `${e instanceof Error ? e.message : String(e)} Nothing was changed.`);
        }
        await runStreaming(elevate(o.platform, cmd.argv, dir), cmd, o, out, err);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    default: { const never: never = cmd; throw new Error(`Unknown command ${JSON.stringify(never)}`); }
  }
}

/** Deep-merges objects into a JSON file, keeping existing keys; written atomically. */
export function mergeJsonFile(file: string, merge: Record<string, unknown>) {
  let current: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try { current = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new SandboxInstallError('CONFLICT', `${file} isn't valid JSON, so Relay won't change it. Fix or move it, then retry.`); }
  }
  const deep = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])
        ? deep(a[k] as Record<string, unknown>, v as Record<string, unknown>) : v;
    }
    return out;
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.relay-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(deep(current, merge), null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * Downloads a pinned file over HTTPS into `file`, checking its SHA-256 before it's moved into place, so nothing later
 * can use an unverified file. A file already there with the right hash is reused.
 */
export async function downloadVerified(pin: PinnedFile, file: string, fetchImpl: typeof fetch, signal?: AbortSignal, progress?: (fraction: number, received: number, total?: number) => void): Promise<'cached' | 'downloaded'> {
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw new SandboxInstallError('CHECKSUM', `No valid SHA-256 is pinned for ${pin.url}.`);
  if (!pin.url.startsWith('https://')) throw new SandboxInstallError('NETWORK', `Relay only downloads over HTTPS (${pin.url}).`);
  if (fs.existsSync(file) && await sha256File(file) === pin.sha256) return 'cached';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${randomUUID()}.partial`;
  const hash = createHash('sha256');
  try {
    let res: Response;
    try { res = await fetchImpl(pin.url, { signal, redirect: 'follow' }); } catch (e) {
      if (signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
      throw new SandboxInstallError('NETWORK', `Couldn't download ${pin.url} (${e instanceof Error ? e.message : String(e)}).`);
    }
    if (!res.ok || !res.body) throw new SandboxInstallError('NETWORK', `Couldn't download ${pin.url} (HTTP ${res.status}).`);
    const length = Number(res.headers.get('content-length'));
    const total = Number.isFinite(length) && length > 0 ? length : undefined;
    let received = 0, lastProgress = 0;
    const fd = fs.openSync(partial, 'wx', 0o600);
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
        hash.update(chunk); fs.writeSync(fd, chunk); received += chunk.length;
        if (Date.now() - lastProgress > 150) { progress?.(total ? Math.min(received / total, 0.99) : 0, received, total); lastProgress = Date.now(); }
      }
    } finally { fs.closeSync(fd); }
    const actual = hash.digest('hex');
    if (actual !== pin.sha256) throw new SandboxInstallError('CHECKSUM', `The download was damaged or changed: ${path.basename(file)} has SHA-256 ${actual}, expected ${pin.sha256}. Nothing was installed.`);
    fs.renameSync(partial, file);
    progress?.(1, received, total);
    return 'downloaded';
  } catch (e) {
    if (signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
    if (e instanceof SandboxInstallError) throw e;
    throw new SandboxInstallError('NETWORK', `The download stopped before it finished (${e instanceof Error ? e.message : String(e)}). Retry setup to download it again.`);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

async function runStreaming(cmd: ElevatedCommand, source: Extract<InstallCommand, { kind: 'run' }>, o: ExecuteOptions, out: (l: string) => void, err: (l: string) => void): Promise<void> {
  let stderrText = '';
  const outLines = lineSplitter(out);
  const errLines = lineSplitter(l => { stderrText += l + '\n'; err(l); });
  const tail = cmd.logFile ? tailFile(cmd.logFile, out) : undefined;
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = o.spawn(cmd.argv, source.env);
      const abort = () => child.kill();
      o.signal?.addEventListener('abort', abort, { once: true });
      child.stdout?.on('data', d => outLines.push(d));
      child.stderr?.on('data', d => errLines.push(d));
      child.on('error', e => reject((e as NodeJS.ErrnoException).code === 'ENOENT'
        ? new SandboxInstallError(source.elevate && cmd.argv[0] === 'pkexec' ? 'ELEVATION_UNAVAILABLE' : 'UNKNOWN', `${cmd.argv[0]} isn't installed on this computer.`) : e));
      child.on('close', c => { o.signal?.removeEventListener('abort', abort); resolve(c); });
    });
    outLines.flush(); errLines.flush();
    if (o.signal?.aborted) throw new SandboxInstallError('INTERRUPTED', 'Cancelled.');
    if (code === 3010 && o.platform === 'win32') return; // ERROR_SUCCESS_REBOOT_REQUIRED: the plan's restart covers it.
    if (code !== 0) {
      const elevated = source.elevate ? elevationFailure(o.platform, code, stderrText) : undefined;
      if (elevated) throw new SandboxInstallError(elevated.code, elevated.message);
      if (/could not get lock|dpkg.*lock|Unable to acquire the dpkg/i.test(stderrText)) throw new SandboxInstallError('PKG_MANAGER_BUSY', 'Your computer is installing other updates. Try again when they finish.');
      if (/could not resolve host|connection (timed out|reset|refused)|temporary failure in name resolution|curl: \((6|7|28|35|56)\)/i.test(stderrText)) throw new SandboxInstallError('NETWORK', 'A download failed. Check your internet connection and retry.');
      if (/no space left on device/i.test(stderrText)) throw new SandboxInstallError('DISK_SPACE', 'The disk filled up during the install.');
      throw new SandboxInstallError('UNKNOWN', `${source.label} didn't finish (${cmd.argv[0]} exited with code ${code}).`);
    }
  } finally {
    tail?.stop();
    if (cmd.logFile) fs.rmSync(cmd.logFile, { force: true });
  }
}

/** Polls a log file that another (elevated) process appends to and emits its new lines. */
export function tailFile(file: string, onLine: (line: string) => void, intervalMs = 250) {
  let offset = 0;
  const lines = lineSplitter(onLine);
  const read = () => {
    try {
      const size = fs.statSync(file).size;
      if (size <= offset) return;
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = size;
        lines.push(buf.toString('utf8').replace(/^\uFEFF/, ''));
      } finally { fs.closeSync(fd); }
    } catch { /* Not created yet. */ }
  };
  const timer = setInterval(read, intervalMs);
  return { stop() { clearInterval(timer); read(); lines.flush(); } };
}
