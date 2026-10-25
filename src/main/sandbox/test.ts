// The final "sandbox ready" test (spec §8): start a tiny probe box with no network, no mounts and tight limits, run one
// command in it, check it's sealed off, then remove it. Cleanup always runs. Dry runs only describe the commands.
// Build the pinned probe artifact with scripts/build-sandbox-probe.mjs. Windows still needs WSL path translation.
import path from 'node:path';
import type { SandboxTestCheckId, SandboxTestResult } from '../../shared/sandbox';
import type { BoxEngine } from './engines';
import type { ProbeHost } from './exec';
import { displayCommand } from './install';

export const PROBE_IMAGE = 'relay/sandbox-probe:1';
export const probeTarball = (resources: string) => path.join(resources, 'sandbox', 'sandbox-probe.tar');

interface TestCommand { argv: string[]; expect?: (stdout: string) => boolean }
export interface TestCheck { id: SandboxTestCheckId; title: string; budgetMs: number; commands: TestCommand[] }

export function sandboxTestPlan(engine: BoxEngine, id: string, tarball: string): TestCheck[] {
  const d = (...args: string[]) => [...engine.argv, ...args];
  const name = `relay-probe-${id}`;
  return [
    { id: 'start', title: 'Start a test sandbox', budgetMs: 20_000, commands: [
      { argv: d('load', '-i', tarball) },
      { argv: d('run', '-d', '--name', name, ...(engine.sysbox ? ['--runtime=sysbox-runc'] : []), '--network=none', '--read-only', '--memory=128m', '--pids-limit=64', PROBE_IMAGE, 'sleep', '60') },
    ] },
    { id: 'exec', title: 'Run a command inside it', budgetMs: 30_000, commands: [{ argv: d('exec', name, '/bin/sh', '-c', 'echo hello-from-relay'), expect: out => out.trim() === 'hello-from-relay' }] },
    { id: 'sealed', title: 'Check it\'s sealed off', budgetMs: 30_000, commands: [
      { argv: d('inspect', '--format', '{{json .Mounts}}', name), expect: out => out.trim() === '[]' },
      { argv: d('exec', name, '/bin/sh', '-c', 'test ! -e /var/run/docker.sock && test ! -e /host && ! wget -q -T 3 -O /dev/null http://example.com') },
    ] },
    { id: 'cleanup', title: 'Clean up', budgetMs: 20_000, commands: [{ argv: d('rm', '-f', name) }] },
  ];
}

export async function runSandboxTest(host: ProbeHost, engine: BoxEngine, checks: TestCheck[], dryRun: boolean): Promise<SandboxTestResult> {
  const result: SandboxTestResult = { dryRun, passed: false, engine: engine.label, checks: [] };
  if (engine.kind === 'microsandbox') {
    result.checks = checks.map(c => ({ id: c.id, title: c.title, status: 'not-run', detail: 'The microsandbox probe isn\'t written yet.' }));
    return result;
  }
  if (dryRun) {
    result.checks = checks.map(c => ({ id: c.id, title: c.title, status: 'not-run', detail: c.commands.map(x => `would run: ${displayCommand(x.argv, engine.env)}`).join('\n') }));
    return result;
  }
  let failed = false;
  for (const check of checks) {
    if (failed && check.id !== 'cleanup') { result.checks.push({ id: check.id, title: check.title, status: 'not-run', detail: 'Skipped after an earlier failure.' }); continue; }
    let detail = '';
    let ok = true;
    for (const cmd of check.commands) {
      const out = await host.run(cmd.argv[0], cmd.argv.slice(1), { timeoutMs: check.budgetMs, env: engine.env });
      if (out.kind !== 'ok' || (cmd.expect && !cmd.expect(out.stdout))) {
        ok = false;
        detail = out.kind === 'ok' ? `Unexpected answer: ${out.stdout.trim().slice(0, 200)}` : out.kind === 'failed' ? (out.stderr.trim().split('\n').at(-1) ?? 'Failed.') : out.kind;
        break;
      }
    }
    result.checks.push({ id: check.id, title: check.title, status: ok ? 'passed' : 'failed', detail: ok ? 'Done.' : detail });
    if (!ok && check.id !== 'cleanup') failed = true;
  }
  result.passed = result.checks.every(c => c.status === 'passed');
  return result;
}
