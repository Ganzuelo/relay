import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { SandboxErrorCode, SandboxInstallEvent, SandboxPlatform, SandboxRestart } from '../../../shared/sandbox';
import { elevate, elevationFailure, elevationFor, shQuote, type ElevatedCommand } from './elevate';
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
}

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
      await runOne(cmd, i, o, send, elevation);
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

async function runOne(cmd: InstallCommand, i: number, o: ExecuteOptions, send: (b: EventBody) => void, elevation: string | null) {
  switch (cmd.kind) {
    case 'manual':
      for (const line of cmd.lines) send({ kind: 'log', stream: 'info', line });
      return;
    case 'json-merge':
      if (o.dryRun) { send({ kind: 'log', stream: 'info', line: `[dry run] would merge ${JSON.stringify(cmd.merge)} into ${cmd.file}` }); return; }
      mergeJsonFile(cmd.file, cmd.merge);
      send({ kind: 'log', stream: 'stdout', line: `Updated ${cmd.file}` });
      return;
    case 'run': {
      const wrapped: ElevatedCommand = cmd.elevate ? elevate(o.platform, cmd.argv, { dir: o.scratchDir, id: `${o.runId}-${i}` }) : { argv: cmd.argv, files: [] };
      if (o.dryRun) {
        send({ kind: 'log', stream: 'info', line: `[dry run] ${cmd.label}${cmd.elevate ? ` (asks for permission via ${elevation})` : ''}` });
        send({ kind: 'log', stream: 'info', line: `[dry run] would run: ${displayCommand(cmd.argv, cmd.env)}` });
        if (cmd.elevate) send({ kind: 'log', stream: 'info', line: `[dry run] as: ${displayCommand(wrapped.argv)}` });
        if (o.dryRunDelayMs) await sleep(o.dryRunDelayMs, o.signal);
        return;
      }
      await runStreaming(wrapped, cmd, o, line => send({ kind: 'log', stream: 'stdout', line }), line => send({ kind: 'log', stream: 'stderr', line }));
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

async function runStreaming(cmd: ElevatedCommand, source: Extract<InstallCommand, { kind: 'run' }>, o: ExecuteOptions, out: (l: string) => void, err: (l: string) => void): Promise<void> {
  for (const f of cmd.files) { fs.mkdirSync(path.dirname(f.path), { recursive: true }); fs.writeFileSync(f.path, f.contents, 'utf8'); }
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
    for (const f of [...cmd.files.map(f => f.path), ...(cmd.logFile ? [cmd.logFile] : [])]) fs.rmSync(f, { force: true });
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
