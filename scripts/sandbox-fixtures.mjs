// Shared fixtures for the sandbox tests: bundling, a fake probe host and recorded command output per OS.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
export const dir = fs.mkdtempSync(path.join(scratch, 'sandbox-unit-'));

export async function bundle(contents, out, plugins = []) {
  await build({ stdin: { contents, resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(dir, out), bundle: true, platform: 'node', format: 'cjs', plugins, logLevel: 'error' });
  return require(path.join(dir, out));
}

export const sb = await bundle([
  "export * from './src/main/sandbox/parse'", "export * from './src/main/sandbox/detect'", "export * from './src/main/sandbox/exec'",
  "export * from './src/main/sandbox/install'", "export * from './src/main/sandbox/policy'", "export * from './src/main/sandbox/service'",
  "export * from './src/main/sandbox/ipc'", "export * from './src/main/sandbox/engines'", "export * from './src/main/sandbox/paths'",
  "export * from './src/main/sandbox/state'", "export * from './src/main/sandbox/order'", "export * from './src/main/sandbox/test'",
  "export * from './src/shared/sandbox'",
].join(';\n'), 'sandbox.cjs');

export const ok = stdout => ({ kind: 'ok', stdout, stderr: '' });
export const failed = (stdout, stderr = '', code = 1) => ({ kind: 'failed', code, stdout, stderr });
export const DOCKER_INFO = (extra = {}) => JSON.stringify({
  ServerVersion: '27.3.1', SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns'],
  Runtimes: { 'io.containerd.runc.v2': {}, runc: {}, runsc: { path: '/usr/local/bin/runsc' }, 'sysbox-runc': { path: '/usr/bin/sysbox-runc' } },
  DefaultRuntime: 'runc', OperatingSystem: 'Ubuntu 24.04.1 LTS', ...extra,
}) + '\n';
export const ROOTLESS_INFO = (extra = {}) => DOCKER_INFO({ SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless', 'name=cgroupns'], Runtimes: { runc: {}, runsc: { path: '/home/josh/.local/share/relay/gvisor/runsc' } }, ...extra });
export const SYSBOX = v => `sysbox-runc\n\tedition: \tCommunity Edition (CE)\n\tversion: \t${v}\n\tcommit: \t8f3b1c2\n`;
export const RUNSC = 'runsc version release-20241217.0\nspec: 1.1.0-rc.1\n';
export const OS_RELEASE = 'PRETTY_NAME="Ubuntu 24.04.1 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n';
export const CPUINFO = flag => `processor\t: 0\nflags\t\t: fpu vme ${flag} sse\n`;
export const WSL_VERSION = 'WSL version: 2.3.26.0\nKernel version: 5.15.167.4-1\nWSLg version: 1.0.65\n';
export const WSL_LIST = rows => `  NAME              STATE           VERSION\n${rows}\n`;
export const DOCKER_INFO_CMD = 'docker info --format {{json .}}';
export const PS_KEY = 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ';
export const HYPERVISOR = ok(JSON.stringify({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: true, HypervisorPresent: true }));
export const IN_VM = cmd => `wsl.exe --distribution relay-sandbox --user root --exec ${cmd}`;

/**
 * Probe host from a table of "command args" → outcome (or a function of the run options). Unknown commands aren't
 * installed. Any key ending in "*" matches by prefix. Records every call with its options.
 */
export function fakeHost({ platform, arch = 'x64', release, commands = {}, files = {}, existing = [], accessible = [], env = {}, user = 'josh', uid = 1000, home, freeBytes = 50 * 2 ** 30 }) {
  const calls = [];
  const lookup = key => key in commands ? commands[key] : Object.entries(commands).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)))?.[1];
  return {
    calls, platform, arch, release, user, uid: platform === 'win32' ? undefined : uid,
    home: home ?? (platform === 'win32' ? 'C:\\Users\\josh' : platform === 'darwin' ? '/Users/josh' : '/home/josh'),
    env: { PATH: platform === 'win32' ? 'C:\\Windows\\System32' : '/usr/local/bin:/usr/bin:/bin', ...env },
    cpus: 8, memBytes: 16 * 2 ** 30,
    async run(cmd, args, opts = {}) {
      const key = [cmd, ...args].join(' ');
      calls.push({ key, opts });
      const o = lookup(key);
      return typeof o === 'function' ? o(opts) : o ?? { kind: 'not-found' };
    },
    exists: p => existing.includes(p) || p in files,
    accessible: p => accessible.includes(p),
    readFile: p => files[p],
    freeBytes: () => freeBytes,
  };
}
export const keys = host => host.calls.map(c => c.key);
export const byId = c => Object.fromEntries(c.steps.map(s => [s.id, s]));
export const PREFS = (o = {}) => ({ engine: 'relay', linuxMode: 'rootless', macEngine: 'lima', ...o });
export const PATHS = (o = {}) => ({ userData: path.join(dir, 'userData'), resources: '/opt/relay/resources', relaunch: ['/opt/relay/relay'], ...o });

/** The IPC contract for a checklist: every field typed, every step once in order, JSON round-trips (structured clone). */
export function validateChecklist(assert, c) {
  assert.ok(['linux', 'win32', 'darwin', 'other'].includes(c.platform));
  assert.equal(typeof c.ready, 'boolean'); assert.equal(typeof c.checkedAt, 'number');
  assert.deepEqual(c.steps.map(s => s.id), [...sb.SANDBOX_STEP_IDS]);
  for (const s of c.steps) {
    assert.ok(sb.SANDBOX_STEP_STATUSES.includes(s.status), `${s.id} status ${s.status}`);
    assert.ok(s.label && typeof s.label === 'string'); assert.ok(s.details && typeof s.details === 'string', `${s.id} has details`);
    assert.equal(typeof s.required, 'boolean'); assert.equal(s.installActionId, s.id);
    assert.ok(Array.isArray(s.dependsOn) && s.dependsOn.every(d => sb.SANDBOX_STEP_IDS.includes(d)));
    assert.equal(typeof s.needsElevation, 'boolean'); assert.ok(['none', 'reboot', 'relogin'].includes(s.restart));
    if (s.consent) assert.ok(sb.SANDBOX_CONSENTS.includes(s.consent));
    if (s.status === 'not-applicable') assert.equal(s.required, false, `${s.id}: not-applicable steps are never required`);
  }
  assert.ok(c.installOrder.every(id => c.steps.find(s => s.id === id).status !== 'not-applicable'), 'install order has only applicable steps');
  for (const id of c.installOrder) for (const dep of c.steps.find(s => s.id === id).dependsOn) {
    if (c.installOrder.includes(dep)) assert.ok(c.installOrder.indexOf(dep) < c.installOrder.indexOf(id), `${dep} before ${id}`);
  }
  assert.equal(c.ready, c.steps.every(s => !s.required || s.status === 'ok' || s.status === 'not-applicable'));
  assert.ok(sb.SANDBOX_ENGINES.includes(c.preferences.engine) && sb.SANDBOX_LINUX_MODES.includes(c.preferences.linuxMode) && sb.SANDBOX_MAC_ENGINES.includes(c.preferences.macEngine));
  assert.equal(typeof c.system.cpus, 'number'); assert.equal(typeof c.system.minFreeGb, 'number');
  assert.equal(typeof c.dockerDesktop.installed, 'boolean'); assert.equal(typeof c.engineExclusive, 'boolean');
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
}

export function cleanup() { fs.rmSync(dir, { recursive: true, force: true }); }
