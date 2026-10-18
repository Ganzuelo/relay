// Agent sandbox runtime checker: detection parsing per OS (mocked command output), install/elevation plumbing with a fake
// spawner, the IPC contract and the box security policy. Offline; never runs an install, elevation prompt or Docker command.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const dir = fs.mkdtempSync(path.join(scratch, 'sandbox-unit-'));
const bundle = async (contents, out, plugins = []) => {
  await build({ stdin: { contents, resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(dir, out), bundle: true, platform: 'node', format: 'cjs', plugins, logLevel: 'error' });
  return require(path.join(dir, out));
};
const sb = await bundle([
  "export * from './src/main/sandbox/parse'", "export * from './src/main/sandbox/detect'", "export * from './src/main/sandbox/exec'",
  "export * from './src/main/sandbox/install'", "export * from './src/main/sandbox/policy'", "export * from './src/main/sandbox/service'",
  "export * from './src/main/sandbox/ipc'", "export * from './src/shared/sandbox'",
].join(';\n'), 'sandbox.cjs');

// ---- Fixtures ----
const ok = stdout => ({ kind: 'ok', stdout, stderr: '' });
const failed = (stdout, stderr = '', code = 1) => ({ kind: 'failed', code, stdout, stderr });
const DOCKER_INFO = (extra = {}) => JSON.stringify({
  ServerVersion: '27.3.1', SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns'],
  Runtimes: { 'io.containerd.runc.v2': {}, runc: {}, runsc: { path: '/usr/local/bin/runsc' }, 'sysbox-runc': { path: '/usr/bin/sysbox-runc' } },
  DefaultRuntime: 'runc', OperatingSystem: 'Ubuntu 24.04.1 LTS', ...extra,
}) + '\n';
const SYSBOX = v => `sysbox-runc\n\tedition: \tCommunity Edition (CE)\n\tversion: \t${v}\n\tcommit: \t8f3b1c2\n\tbuilt at: \tThu Jul 31 2026\n\toci-specs: \t1.1.0+dev\n`;
const RUNSC = 'runsc version release-20241217.0\nspec: 1.1.0-rc.1\n';
const OS_RELEASE = 'PRETTY_NAME="Ubuntu 24.04.1 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n';
const CPUINFO = flag => `processor\t: 0\nvendor_id\t: GenuineIntel\nflags\t\t: fpu vme de pse ${flag} sse sse2 ht\n\nprocessor\t: 1\nflags\t\t: fpu ${flag}\n`;
const WSL_VERSION = 'WSL version: 2.3.26.0\nKernel version: 5.15.167.4-1\nWSLg version: 1.0.65\nMSRDC version: 1.2.5620\nDirect3D version: 1.611.1-81528511\nDXCore version: 10.0.26100.1-240331-1435.ge-release\nWindows version: 10.0.22631.4460\n';
const WSL_LIST = state => `  NAME              STATE           VERSION\n* Ubuntu-24.04      ${state}         2\n  docker-desktop    Stopped         2\n`;
const WIN_VIRT = v => JSON.stringify(v);
const WSL_GUEST = cmd => `wsl.exe --distribution Ubuntu-24.04 --exec ${cmd}`;
const DOCKER_INFO_CMD = 'docker info --format {{json .}}';

/** Probe host from a table of "command args" → outcome. Unknown commands aren't installed. Records every call. */
function fakeHost({ platform, arch = 'x64', release, commands = {}, files = {}, existing = [], accessible = [] }) {
  const calls = [];
  return {
    calls, platform, arch, release,
    async run(cmd, args) { const key = [cmd, ...args].join(' '); calls.push(key); const o = commands[key]; return typeof o === 'function' ? o() : o ?? { kind: 'not-found' }; },
    exists: p => existing.includes(p) || p in files,
    accessible: p => accessible.includes(p),
    readFile: p => files[p],
  };
}
const byId = list => Object.fromEntries(list.steps.map(s => [s.id, s]));
// Read-only probes only: detection must never install, start, elevate or create anything.
const READ_ONLY = /^(docker (--version|info --format \{\{json \.\}\})|sysbox-runc --version|runsc --version|limactl --version|sw_vers -productVersion|sysctl -n (kern\.hv_support|machdep\.cpu\.brand_string)|wsl\.exe (--version|--list --verbose)|powershell\.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \$p = Get-CimInstance .*ConvertTo-Json -Compress)$/;
const assertReadOnly = host => {
  for (const call of host.calls) {
    const inner = call.startsWith('wsl.exe --distribution ') ? call.replace(/^wsl\.exe --distribution \S+ --exec /, '') : call;
    assert.match(inner, READ_ONLY, `non-read-only probe: ${call}`);
    assert.doesNotMatch(call, /pkexec|sudo|runas|install(?! --)|start|administrator/i, `detection must not elevate or install: ${call}`);
  }
};
const checks = [];
const detect = async (host, opts) => { const c = await sb.detectSandbox(host, { now: () => 1, ...opts }); assertReadOnly(host); validateChecklist(c); checks.push(c); return c; };

/** The IPC contract for a checklist: every field typed, every step once in order, JSON round-trips (structured clone). */
function validateChecklist(c) {
  assert.ok(['linux', 'win32', 'darwin', 'other'].includes(c.platform));
  assert.equal(typeof c.arch, 'string'); assert.equal(typeof c.checkedAt, 'number'); assert.equal(typeof c.ready, 'boolean');
  assert.deepEqual(c.steps.map(s => s.id), [...sb.SANDBOX_STEP_IDS]);
  for (const s of c.steps) {
    assert.ok(sb.SANDBOX_STEP_STATUSES.includes(s.status), `${s.id} status ${s.status}`);
    assert.equal(typeof s.label, 'string'); assert.ok(s.label);
    assert.equal(typeof s.details, 'string'); assert.ok(s.details, `${s.id} has details`);
    assert.equal(typeof s.required, 'boolean');
    assert.equal(s.installActionId, s.id); assert.ok(sb.isSandboxActionId(s.installActionId));
    if ('version' in s) assert.equal(typeof s.version, 'string');
    if (s.status === 'not-applicable') assert.equal(s.required, false, `${s.id}: not-applicable steps are never required`);
  }
  assert.equal(c.ready, c.steps.every(s => !s.required || s.status === 'ok' || s.status === 'not-applicable'));
  assert.equal(typeof c.docker.daemonReachable, 'boolean'); assert.equal(typeof c.docker.rootless, 'boolean'); assert.ok(Array.isArray(c.docker.runtimes));
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
}

// ---- 1. Parsers ----
assert.equal(sb.compareVersions('27.3.1', '24.0.0'), 1);
assert.equal(sb.compareVersions('20.10.24+dfsg1', '24.0.0'), -1);
assert.equal(sb.compareVersions('0.7.0', '0.7'), 0);
assert.equal(sb.compareVersions('release-20241217.0', '0'), 1);
assert.deepEqual(sb.parseDockerCliVersion('Docker version 27.3.1, build ce12230\n'), { version: '27.3.1', podman: false });
assert.deepEqual(sb.parseDockerCliVersion('Docker version 28.0.0-rc.1, build abc'), { version: '28.0.0-rc.1', podman: false });
assert.deepEqual(sb.parseDockerCliVersion('podman version 5.2.2\n'), { version: '5.2.2', podman: true });
assert.equal(sb.parseDockerCliVersion('garbage').version, undefined);
{
  const info = sb.parseDockerInfo(DOCKER_INFO({ SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless', 'name=cgroupns'] }), '');
  assert.equal(info.reachable, true); assert.equal(info.rootless, true); assert.equal(info.serverVersion, '27.3.1');
  assert.deepEqual(info.runtimes, ['io.containerd.runc.v2', 'runc', 'runsc', 'sysbox-runc']);
  assert.equal(sb.parseDockerInfo(DOCKER_INFO(), '').rootless, false);
  const down = sb.parseDockerInfo(JSON.stringify({ ServerErrors: ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'] }), '');
  assert.equal(down.reachable, false); assert.equal(down.problem, 'not-running');
  const denied = sb.parseDockerInfo('', 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/info": dial unix /var/run/docker.sock: connect: permission denied\n');
  assert.equal(denied.problem, 'permission-denied');
  const desktopDown = sb.parseDockerInfo('', 'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/info": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.');
  assert.equal(desktopDown.problem, 'not-running');
  assert.equal(sb.parseDockerInfo('{not json', 'weird').problem, 'other');
}
assert.equal(sb.parseSysboxVersion(SYSBOX('0.7.1')), '0.7.1');
assert.equal(sb.parseRunscVersion(RUNSC), 'release-20241217.0');
assert.equal(sb.parseLimaVersion('limactl version 1.0.3\n'), '1.0.3');
assert.equal(sb.parseLimaVersion('limactl version v2.0.0-beta.1'), '2.0.0-beta.1');
assert.deepEqual(sb.parseWslVersion(WSL_VERSION), { wsl: '2.3.26.0', kernel: '5.15.167.4-1' });
assert.deepEqual(sb.parseWslVersion('Version de WSL : 2.3.26.0\nVersion du noyau : 5.15.167.4-1\n'), { wsl: '2.3.26.0', kernel: '5.15.167.4-1' }, 'localized labels');
assert.equal(sb.parseWslVersion('Copyright (c) Microsoft Corporation. All rights reserved.\n\nUsage: wsl.exe [Argument] [Options...] [CommandLine]\n'), undefined);
assert.deepEqual(sb.parseWslList(WSL_LIST('Running')), [
  { name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true },
  { name: 'docker-desktop', state: 'Stopped', version: 2, isDefault: false },
]);
assert.deepEqual(sb.parseWslList('Windows Subsystem for Linux has no installed distributions.\nUse \'wsl.exe --list --online\' to list available distributions\n'), []);
assert.deepEqual(sb.parseCpuVirtFlags(CPUINFO('vmx')), { vmx: true, svm: false });
assert.deepEqual(sb.parseCpuVirtFlags(CPUINFO('svm')), { vmx: false, svm: true });
assert.deepEqual(sb.parseCpuVirtFlags('Features\t: fp asimd evtstrm\n'), { vmx: false, svm: false });
assert.deepEqual(sb.parseWindowsVirt('\r\n{"VirtualizationFirmwareEnabled":false,"VMMonitorModeExtensions":true,"SecondLevelAddressTranslationExtensions":true,"HypervisorPresent":true}\r\n'),
  { firmwareEnabled: false, hypervisorPresent: true, vmMonitorMode: true, slat: true });
assert.equal(sb.parseWindowsVirt('Get-CimInstance : Access denied'), undefined);
assert.deepEqual(sb.parseOsRelease(OS_RELEASE), { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu 24.04.1 LTS' });
assert.equal(sb.windowsBuild('10.0.22631'), 22631);
assert.equal(sb.appleChipGeneration('Apple M3 Pro\n'), 3);
assert.equal(sb.appleChipGeneration('Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz'), undefined);
assert.equal(sb.packageManager(OS_RELEASE), 'apt');
assert.equal(sb.packageManager('ID=fedora\n'), 'dnf');
assert.equal(sb.packageManager('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n'), 'zypper');
assert.equal(sb.packageManager('ID=arch\n'), 'pacman');
assert.equal(sb.packageManager('ID=nixos\n'), undefined);
// wsl.exe answers in UTF-16LE (with or without BOM) unless WSL_UTF8=1.
assert.equal(sb.decodeOutput(Buffer.from(WSL_LIST('Running'), 'utf16le')), WSL_LIST('Running'));
assert.equal(sb.decodeOutput(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('WSL version: 2.3.26.0\r\n', 'utf16le')])), 'WSL version: 2.3.26.0\n');
assert.equal(sb.decodeOutput(Buffer.from('Docker version 27.3.1\n')), 'Docker version 27.3.1\n');

// ---- 2. Linux detection ----
const linuxCommands = (overrides = {}) => ({
  'docker --version': ok('Docker version 27.3.1, build ce12230\n'),
  [DOCKER_INFO_CMD]: ok(DOCKER_INFO()),
  'sysbox-runc --version': ok(SYSBOX('0.7.1')),
  'runsc --version': ok(RUNSC),
  ...overrides,
});
const linuxHost = (o = {}) => fakeHost({ platform: 'linux', release: '6.8.0-45-generic', files: { '/etc/os-release': OS_RELEASE, '/proc/cpuinfo': CPUINFO('vmx'), '/proc/version': 'Linux version 6.8.0-45-generic' }, existing: ['/dev/kvm'], accessible: ['/dev/kvm'], commands: linuxCommands(), ...o });
{
  const c = await detect(linuxHost());
  const s = byId(c);
  assert.equal(c.ready, true);
  for (const id of ['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor']) assert.equal(s[id].status, 'ok', `${id}: ${s[id].details}`);
  assert.equal(s.wsl.status, 'not-applicable'); assert.equal(s.lima.status, 'not-applicable');
  assert.equal(s.docker.version, '27.3.1'); assert.equal(s.sysbox.version, '0.7.1'); assert.equal(s.gvisor.version, 'release-20241217.0');
  assert.match(s.os.details, /Ubuntu 24\.04\.1 LTS/);
  assert.match(s['docker-daemon'].details, /Rootful mode/);
  assert.equal(s.virtualization.required, false, 'containers don\'t need KVM on Linux');
  assert.deepEqual(c.docker, { cliVersion: '27.3.1', serverVersion: '27.3.1', daemonReachable: true, rootless: false, runtimes: ['io.containerd.runc.v2', 'runc', 'runsc', 'sysbox-runc'], defaultRuntime: 'runc', operatingSystem: 'Ubuntu 24.04.1 LTS' });
}
{ // Rootless Docker, runsc not registered, old Sysbox, no KVM module.
  const c = await detect(linuxHost({ existing: [], accessible: [], files: { '/etc/os-release': OS_RELEASE, '/proc/cpuinfo': CPUINFO('svm') }, commands: linuxCommands({
    [DOCKER_INFO_CMD]: ok(DOCKER_INFO({ SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'], Runtimes: { runc: {} } })),
    'sysbox-runc --version': ok(SYSBOX('0.6.4')),
  }) }));
  const s = byId(c);
  assert.equal(c.docker.rootless, true); assert.match(s['docker-daemon'].details, /Rootless mode/);
  assert.equal(s.sysbox.status, 'error'); assert.match(s.sysbox.details, /rootful/);
  assert.equal(s.gvisor.status, 'error'); assert.match(s.gvisor.details, /not registered as a Docker runtime \(runsc\).*runsc install/);
  assert.equal(s.virtualization.status, 'missing'); assert.match(s.virtualization.details, /AMD-V/);
  assert.equal(c.ready, true, 'optional steps don\'t block');
}
{ // Rootful, Sysbox installed but outdated and registered; /dev/kvm not accessible.
  const c = await detect(linuxHost({ accessible: [], commands: linuxCommands({ 'sysbox-runc --version': ok(SYSBOX('0.6.4')) }) }));
  const s = byId(c);
  assert.equal(s.sysbox.status, 'outdated'); assert.equal(s.sysbox.version, '0.6.4');
  assert.equal(s.virtualization.status, 'error'); assert.match(s.virtualization.details, /kvm group/);
}
{ // Daemon down (newer CLI: JSON with ServerErrors, exit 1) and permission denied (older CLI: stderr only).
  let s = byId(await detect(linuxHost({ commands: linuxCommands({ [DOCKER_INFO_CMD]: failed(JSON.stringify({ ServerErrors: ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'] })) }) })));
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /isn't running/);
  assert.equal(s.sysbox.status, 'ok', 'registration is only judged when the daemon answers');
  s = byId(await detect(linuxHost({ commands: linuxCommands({ [DOCKER_INFO_CMD]: failed('', 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock') }) })));
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /docker group/);
}
{ // Nothing installed, no virtualization, ARM.
  const c = await detect(fakeHost({ platform: 'linux', arch: 'arm64', release: '6.1.0-rpi', files: { '/proc/cpuinfo': 'Features\t: fp asimd\n' } }));
  const s = byId(c);
  assert.equal(c.ready, false);
  assert.equal(s.os.status, 'ok'); assert.match(s.os.details, /^Linux,/);
  assert.equal(s.docker.status, 'missing'); assert.equal(s['docker-daemon'].status, 'missing');
  assert.equal(s.sysbox.status, 'missing'); assert.equal(s.gvisor.status, 'missing');
  assert.equal(s.virtualization.status, 'unsupported');
  assert.ok(!c.steps.some(st => st.id !== 'os' && st.version), 'no versions when nothing is installed');
}
{ // Timeouts and odd binaries are errors, never crashes; old Docker is outdated; Podman's shim is unsupported.
  let s = byId(await detect(linuxHost({ commands: linuxCommands({ 'docker --version': { kind: 'timeout' }, 'runsc --version': { kind: 'spawn-error', message: 'EACCES' } }) })));
  assert.equal(s.docker.status, 'error'); assert.match(s.docker.details, /timed out/);
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /CLI didn't answer/);
  assert.equal(s.gvisor.status, 'error'); assert.match(s.gvisor.details, /EACCES/);
  s = byId(await detect(linuxHost({ commands: linuxCommands({ [DOCKER_INFO_CMD]: { kind: 'timeout' } }) })));
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /timed out/);
  s = byId(await detect(linuxHost({ commands: linuxCommands({ 'docker --version': ok('Docker version 20.10.24+dfsg1, build 297e128'), [DOCKER_INFO_CMD]: ok(DOCKER_INFO({ ServerVersion: '20.10.24+dfsg1' })) }) })));
  assert.equal(s.docker.status, 'outdated'); assert.equal(s['docker-daemon'].status, 'outdated');
  s = byId(await detect(linuxHost({ commands: linuxCommands({ 'docker --version': ok('podman version 5.2.2\n') }) })));
  assert.equal(s.docker.status, 'unsupported'); assert.match(s.docker.details, /Podman/);
}
{ // Inside WSL itself; 32-bit is unsupported.
  const s = byId(await detect(linuxHost({ release: '5.15.167.4-microsoft-standard-WSL2', files: { '/etc/os-release': OS_RELEASE, '/proc/version': 'Linux version 5.15.167.4-microsoft-standard-WSL2' } })));
  assert.match(s.os.details, /inside WSL 2/);
  const c = await detect(linuxHost({ arch: 'ia32' }));
  assert.equal(byId(c).os.status, 'unsupported'); assert.equal(c.ready, false);
}

// ---- 3. Windows detection ----
const PS_KEY = 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ';
/** The PowerShell probe's command line is long, so any call starting with PS_KEY answers `__virt` (default: hypervisor running). */
const winCommands = (overrides = {}) => {
  const base = {
    'wsl.exe --version': ok(WSL_VERSION),
    'wsl.exe --list --verbose': ok(WSL_LIST('Running')),
    [WSL_GUEST('docker --version')]: ok('Docker version 27.3.1, build ce12230\n'),
    [WSL_GUEST(DOCKER_INFO_CMD)]: ok(DOCKER_INFO()),
    [WSL_GUEST('sysbox-runc --version')]: ok(SYSBOX('0.7.1')),
    [WSL_GUEST('runsc --version')]: ok(RUNSC),
    ...overrides,
  };
  return new Proxy(base, { get: (t, k) => typeof k === 'string' && k.startsWith(PS_KEY) ? t.__virt ?? ok(WIN_VIRT({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: true, SecondLevelAddressTranslationExtensions: true, HypervisorPresent: true })) : t[k] });
};
const winHost = (commands = winCommands(), release = '10.0.22631') => fakeHost({ platform: 'win32', release, commands });
{
  const host = winHost();
  const c = await detect(host);
  const s = byId(c);
  assert.equal(c.ready, true);
  assert.equal(s.os.status, 'ok'); assert.match(s.os.details, /Windows 11 \(build 22631\)/);
  assert.equal(s.virtualization.status, 'ok'); assert.match(s.virtualization.details, /hypervisor is running/);
  assert.equal(s.virtualization.required, true);
  assert.equal(s.wsl.status, 'ok'); assert.equal(s.wsl.version, '2.3.26.0'); assert.match(s.wsl.details, /Default distribution: Ubuntu-24\.04 \(WSL 2, running\)\. Kernel 5\.15\.167\.4-1/);
  assert.equal(s.docker.status, 'ok'); assert.match(s.docker.details, /WSL \(Ubuntu-24\.04\)/);
  assert.equal(s.sysbox.status, 'ok'); assert.equal(s.gvisor.status, 'ok');
  assert.equal(s.lima.status, 'not-applicable');
  assert.ok(host.calls.includes(WSL_GUEST('docker --version')), 'Docker is checked inside the running default distro');
}
{ // Stopped distro: a normal check doesn't start the WSL VM; startVms does.
  const commands = winCommands({ 'wsl.exe --list --verbose': ok(WSL_LIST('Stopped')) });
  let host = winHost(commands);
  let s = byId(await detect(host));
  assert.ok(!host.calls.some(call => call.startsWith('wsl.exe --distribution')), 'never starts WSL during a normal check');
  for (const id of ['docker', 'docker-daemon', 'sysbox', 'gvisor']) { assert.equal(s[id].status, 'error'); assert.match(s[id].details, /stopped.*Check inside WSL/); }
  host = winHost(commands);
  s = byId(await detect(host, { startVms: true }));
  assert.equal(s.docker.status, 'ok');
}
{ // Firmware virtualization on, hypervisor not started yet; then turned off; then absent; then a failed probe.
  const virt = v => { const c = winCommands(); c.__virt = ok(WIN_VIRT(v)); return c; };
  let s = byId(await detect(winHost(virt({ VirtualizationFirmwareEnabled: true, VMMonitorModeExtensions: true, HypervisorPresent: false }))));
  assert.equal(s.virtualization.status, 'ok'); assert.match(s.virtualization.details, /firmware/);
  s = byId(await detect(winHost(virt({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: true, HypervisorPresent: false }))));
  assert.equal(s.virtualization.status, 'missing'); assert.match(s.virtualization.details, /UEFI\/BIOS/);
  s = byId(await detect(winHost(virt({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: false, HypervisorPresent: false }))));
  assert.equal(s.virtualization.status, 'unsupported');
  const timeout = winCommands(); timeout.__virt = { kind: 'timeout' };
  s = byId(await detect(winHost(timeout)));
  assert.equal(s.virtualization.status, 'error'); assert.match(s.virtualization.details, /timed out/);
}
{ // WSL: not installed, inbox, no distributions, WSL 1 default, too-old Windows.
  let c = await detect(winHost(winCommands({ 'wsl.exe --version': { kind: 'not-found' }, 'wsl.exe --list --verbose': { kind: 'not-found' } })));
  let s = byId(c);
  assert.equal(s.wsl.status, 'missing'); assert.equal(c.ready, false);
  for (const id of ['docker', 'docker-daemon', 'sysbox', 'gvisor']) { assert.equal(s[id].status, 'missing'); assert.match(s[id].details, /Needs WSL 2/); }
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --version': failed('Copyright (c) Microsoft Corporation. All rights reserved.\n\nUsage: wsl.exe [Argument] [Options...] [CommandLine]\n', '', 4294967295) }))));
  assert.equal(s.wsl.status, 'outdated'); assert.match(s.wsl.details, /wsl --update/);
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --version': failed('The Windows Subsystem for Linux is not installed. You can install by running \'wsl.exe --install\'.\n') }))));
  assert.equal(s.wsl.status, 'missing');
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --list --verbose': failed('Windows Subsystem for Linux has no installed distributions.\n') }))));
  assert.equal(s.wsl.status, 'missing'); assert.match(s.wsl.details, /no default Linux distribution/); assert.equal(s.wsl.version, '2.3.26.0');
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --list --verbose': ok('  NAME      STATE      VERSION\n* Debian    Stopped    1\n') }))));
  assert.equal(s.wsl.status, 'outdated'); assert.match(s.wsl.details, /wsl --set-version Debian 2/);
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --version': ok('WSL version: 1.2.5.0\nKernel version: 5.15.90.1\n') }))));
  assert.equal(s.wsl.status, 'outdated');
  c = await detect(winHost(winCommands(), '10.0.18363'));
  assert.equal(byId(c).os.status, 'outdated'); assert.match(byId(c).os.details, /Windows 10 build 18363/);
}

// ---- 4. macOS detection ----
const macCommands = (overrides = {}) => ({
  'sw_vers -productVersion': ok('15.1\n'),
  'sysctl -n kern.hv_support': ok('1\n'),
  'sysctl -n machdep.cpu.brand_string': ok('Apple M3 Pro\n'),
  'limactl --version': ok('limactl version 1.0.3\n'),
  'docker --version': ok('Docker version 27.3.1, build ce12230\n'),
  [DOCKER_INFO_CMD]: ok(DOCKER_INFO({ OperatingSystem: 'Ubuntu 24.04.1 LTS', Runtimes: { runc: {} } })),
  ...overrides,
});
const macHost = (o = {}) => fakeHost({ platform: 'darwin', arch: 'arm64', release: '24.1.0', commands: macCommands(), ...o });
{
  const c = await detect(macHost());
  const s = byId(c);
  assert.equal(c.ready, true);
  assert.equal(s.os.status, 'ok'); assert.equal(s.os.version, '15.1'); assert.match(s.os.details, /Apple silicon/);
  assert.equal(s.virtualization.status, 'ok'); assert.match(s.virtualization.details, /Nested virtualization/);
  assert.equal(s.lima.status, 'ok'); assert.equal(s.lima.version, '1.0.3'); assert.equal(s.lima.required, true);
  assert.equal(s.docker.status, 'ok'); assert.equal(s['docker-daemon'].status, 'ok');
  for (const id of ['sysbox', 'gvisor', 'wsl']) assert.equal(s[id].status, 'not-applicable');
}
{ // M1 on macOS 14: no nested virt. Nothing installed. Intel. Old macOS. Old Lima. No hypervisor.
  let s = byId(await detect(macHost({ commands: macCommands({ 'sw_vers -productVersion': ok('14.6\n'), 'sysctl -n machdep.cpu.brand_string': ok('Apple M1\n') }) })));
  assert.doesNotMatch(s.virtualization.details, /Nested/);
  const c = await detect(macHost({ commands: macCommands({ 'limactl --version': { kind: 'not-found' }, 'docker --version': { kind: 'not-found' } }) }));
  s = byId(c);
  assert.equal(c.ready, false); assert.equal(s.lima.status, 'missing'); assert.equal(s.docker.status, 'missing'); assert.equal(s['docker-daemon'].status, 'missing');
  s = byId(await detect(macHost({ arch: 'x64', commands: macCommands({ 'sysctl -n machdep.cpu.brand_string': ok('Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz\n') }) })));
  assert.match(s.os.details, /Intel/); assert.doesNotMatch(s.virtualization.details, /Nested/);
  s = byId(await detect(macHost({ commands: macCommands({ 'sw_vers -productVersion': ok('12.7.6\n') }) })));
  assert.equal(s.os.status, 'outdated');
  s = byId(await detect(macHost({ commands: macCommands({ 'limactl --version': ok('limactl version 0.23.2\n') }) })));
  assert.equal(s.lima.status, 'outdated');
  s = byId(await detect(macHost({ commands: macCommands({ 'sysctl -n kern.hv_support': ok('0\n') }) })));
  assert.equal(s.virtualization.status, 'unsupported');
  s = byId(await detect(macHost({ commands: macCommands({ [DOCKER_INFO_CMD]: failed('', 'Cannot connect to the Docker daemon at unix:///Users/j/.lima/relay-docker/sock/docker.sock. Is the docker daemon running?') }) })));
  assert.equal(s['docker-daemon'].status, 'error');
}
{ // Other platforms.
  const c = await detect(fakeHost({ platform: 'freebsd', release: '14.1-RELEASE' }));
  assert.equal(byId(c).os.status, 'unsupported'); assert.equal(c.ready, false); assert.equal(c.platform, 'other');
}

// ---- 5. The real command runner: timeouts, missing binaries, exit codes (runs only node itself) ----
{
  assert.deepEqual(await sb.runCommand('relay-definitely-not-a-binary', ['--version']), { kind: 'not-found' });
  assert.deepEqual(await sb.runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], 300), { kind: 'timeout' });
  const r = await sb.runCommand(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)']);
  assert.deepEqual(r, { kind: 'failed', code: 3, stdout: 'out', stderr: 'err' });
  assert.deepEqual(await sb.runCommand(process.execPath, ['-e', 'console.log("hi")']), { kind: 'ok', stdout: 'hi\n', stderr: '' });
}

// ---- 6. Install plans and elevation ----
const PLATFORMS = ['linux', 'win32', 'darwin', 'other'];
const ctx = (platform, extra = {}) => ({ platform, arch: 'x64', user: 'josh', home: platform === 'darwin' ? '/Users/josh' : '/home/josh', linuxPackageManager: 'apt', wslDistro: 'Ubuntu-24.04', ...extra });
for (const platform of PLATFORMS) {
  for (const id of sb.SANDBOX_STEP_IDS) {
    const plan = sb.installPlan(id, ctx(platform));
    assert.equal(plan.actionId, id); assert.ok(plan.title); assert.ok(plan.commands.length, `${platform}/${id} has commands`);
    for (const c of plan.commands) {
      if (c.kind === 'manual') { assert.ok(c.lines.length); continue; }
      assert.ok(c.argv.length && c.argv.every(a => typeof a === 'string'));
      if (c.elevate && platform === 'linux') assert.ok(path.posix.isAbsolute(c.argv[0]), 'pkexec gets an absolute program path');
      assert.ok(!c.argv.some(a => /docker\.sock/.test(a)) || id === 'docker-daemon', 'only the host Docker context points at the socket');
    }
  }
}
{
  const linuxDocker = sb.installPlan('docker', ctx('linux', { user: 'x"; rm -rf / #' }));
  const run = linuxDocker.commands.find(c => c.kind === 'run');
  assert.equal(run.elevate, true);
  assert.equal(run.argv.at(-1), 'x"; rm -rf / #', 'the user name is a separate argument, never part of the script');
  assert.doesNotMatch(run.argv[2], /rm -rf/);
  assert.equal(sb.installPlan('docker', ctx('linux', { linuxPackageManager: undefined })).commands[0].kind, 'manual');
  const winDocker = sb.installPlan('docker', ctx('win32')).commands[0];
  assert.deepEqual(winDocker.argv.slice(0, 7), ['wsl.exe', '--distribution', 'Ubuntu-24.04', '--user', 'root', '--exec', '/bin/sh']);
  assert.equal(winDocker.elevate, false, 'root inside WSL needs no UAC prompt');
  assert.equal(sb.installPlan('docker', ctx('win32', { wslDistro: undefined })).commands[0].kind, 'manual');
  const wslPlan = sb.installPlan('wsl', ctx('win32', { wslDistro: undefined }));
  assert.ok(wslPlan.commands.some(c => c.kind === 'run' && c.elevate && c.argv.join(' ') === 'wsl.exe --install --no-distribution'));
  assert.ok(wslPlan.commands.some(c => c.kind === 'run' && !c.elevate && c.argv.includes('Ubuntu-24.04')));
  assert.deepEqual(sb.installPlan('lima', ctx('darwin')).commands[0].argv, ['brew', 'install', 'lima']);
  const macDaemon = sb.installPlan('docker-daemon', ctx('darwin')).commands;
  assert.ok(macDaemon[1].argv.includes('host=unix:///Users/josh/.lima/relay-docker/sock/docker.sock'));
  assert.match(sb.installPlan('sysbox', ctx('linux', { arch: 'arm64' })).commands[1].argv[2], /sysbox-ce_0\.7\.1-0\.linux_arm64\.deb/);
}
{
  assert.deepEqual(sb.elevate('linux', ['/bin/sh', '-c', 'echo hi'], { dir: '/tmp', id: '1' }), { argv: ['pkexec', '/bin/sh', '-c', 'echo hi'], files: [] });
  const tmp = path.join(dir, "o'brien temp");
  const win = sb.elevate('win32', ['dism.exe', '/online', "it's"], { dir: tmp, id: 'r1' });
  const script = path.join(tmp, 'relay-elevated-r1.ps1'), log = path.join(tmp, 'relay-elevated-r1.log');
  assert.equal(win.argv[0], 'powershell.exe');
  assert.match(win.argv.at(-1), /^\$p = Start-Process -FilePath 'powershell\.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',/);
  assert.ok(win.argv.at(-1).includes(sb.psQuote(`"${script}"`)), 'the script path is quoted for spaces and apostrophes');
  assert.match(win.argv.at(-1), /; exit \$p\.ExitCode$/);
  assert.equal(win.logFile, log);
  assert.equal(win.files[0].path, script);
  assert.ok(win.files[0].contents.includes(`& 'dism.exe' '/online' 'it''s' *>&1 | ForEach-Object { "$_" } | Out-File -FilePath ${sb.psQuote(log)} -Append -Encoding utf8`));
  assert.equal(sb.psQuote("o'brien"), "'o''brien'");
  assert.match(win.files[0].contents, /exit \$LASTEXITCODE/);
  const mac = sb.elevate('darwin', ['/bin/sh', '-c', 'echo "a b" \\ $HOME'], { dir: '/tmp', id: '1' });
  assert.deepEqual(mac.argv.slice(0, 2), ['osascript', '-e']);
  assert.equal(mac.argv[2], `do shell script "/bin/sh -c 'echo \\"a b\\" \\\\ $HOME' 2>&1" with administrator privileges`);
  assert.throws(() => sb.elevate('other', ['x'], { dir: '/tmp', id: '1' }), /can't ask for administrator rights/);
  assert.equal(sb.elevationFailure('linux', 126, ''), 'You dismissed the permission prompt.');
  assert.match(sb.elevationFailure('linux', 127, ''), /polkit/);
  assert.match(sb.elevationFailure('win32', 1, 'Start-Process : This command cannot be run due to the error: The operation was canceled by the user.'), /declined/);
  assert.match(sb.elevationFailure('darwin', 1, '0:47: execution error: User canceled. (-128)'), /cancelled/);
  assert.equal(sb.elevationFailure('linux', 1, ''), undefined);
  assert.equal(sb.shQuote('plain/path-1.2'), 'plain/path-1.2');
  assert.equal(sb.shQuote("it's"), `'it'\\''s'`);
}
{ // Line splitting across chunk boundaries.
  const lines = [];
  const split = sb.lineSplitter(l => lines.push(l));
  split.push('hel'); split.push('lo\r\nwor'); split.push(Buffer.from('ld\n\npart')); split.flush();
  assert.deepEqual(lines, ['hello', 'world', 'part']);
}

// ---- 7. Executing plans: dry run, and the live path with a fake spawner (no real process) ----
const collect = () => { const events = []; return { events, emit: e => events.push(e), kinds: () => events.map(e => e.kind) }; };
const noSpawn = () => { throw new Error('dry run must not spawn'); };
const fakeChild = (script) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.killed = false; child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); return true; };
  setImmediate(() => script(child));
  return child;
};
{
  const out = collect();
  const plan = sb.installPlan('gvisor', ctx('linux'));
  await sb.executePlan(plan, { runId: 'r', platform: 'linux', dryRun: true, spawn: noSpawn, emit: out.emit, scratchDir: dir, now: () => 5 });
  assert.deepEqual(out.kinds(), ['start', 'progress', 'log', 'log', 'log', 'progress', 'done']);
  assert.deepEqual(out.events[0], { runId: 'r', actionId: 'gvisor', at: 5, kind: 'start', title: 'Install gVisor', dryRun: true, elevation: 'pkexec' });
  assert.match(out.events[3].line, /^\[dry run\] would run: \/bin\/sh -c /);
  assert.match(out.events[4].line, /^\[dry run\] as: pkexec \/bin\/sh/);
  assert.deepEqual(out.events.at(-2), { runId: 'r', actionId: 'gvisor', at: 5, kind: 'progress', fraction: 1, label: 'Finished' });
  assert.equal(out.events.at(-1).recheck, true);
  const lima = collect();
  await sb.executePlan(sb.installPlan('lima', ctx('darwin')), { runId: 'm', platform: 'darwin', dryRun: true, spawn: noSpawn, emit: lima.emit, scratchDir: dir });
  assert.equal(lima.events[0].elevation, null, 'Homebrew installs don\'t ask for admin rights');
  const manualOnly = collect();
  await sb.executePlan(sb.installPlan('os', ctx('linux')), { runId: 'o', platform: 'linux', dryRun: true, spawn: noSpawn, emit: manualOnly.emit, scratchDir: dir });
  assert.ok(manualOnly.events.filter(e => e.kind === 'log').every(e => e.stream === 'info'));
}
{ // Live on Linux: pkexec wrapping, stdout/stderr streamed line by line, then success.
  const spawned = [];
  const out = collect();
  const spawn = argv => { spawned.push(argv); return fakeChild(c => { c.stdout.write('Reading pack'); c.stdout.write('age lists...\nDone\n'); c.stderr.write('W: warn'); setImmediate(() => c.emit('close', 0)); }); };
  await sb.executePlan(sb.installPlan('docker-daemon', ctx('linux')), { runId: 'l', platform: 'linux', dryRun: false, spawn, emit: out.emit, scratchDir: dir });
  assert.deepEqual(spawned, [['pkexec', '/bin/sh', '-c', 'systemctl enable --now docker', 'sh']]);
  assert.deepEqual(out.events.filter(e => e.kind === 'log').map(e => [e.stream, e.line]), [['stdout', 'Reading package lists...'], ['stdout', 'Done'], ['stderr', 'W: warn']]);
  assert.equal(out.events.at(-1).kind, 'done');
}
{ // Live failures: the user dismisses pkexec; a binary is missing; a plain non-zero exit.
  let out = collect();
  await sb.executePlan(sb.installPlan('docker-daemon', ctx('linux')), { runId: 'd', platform: 'linux', dryRun: false, emit: out.emit, scratchDir: dir, spawn: () => fakeChild(c => c.emit('close', 126)) });
  assert.deepEqual(out.events.at(-1).message, 'You dismissed the permission prompt.');
  out = collect();
  await sb.executePlan(sb.installPlan('lima', ctx('darwin')), { runId: 'b', platform: 'darwin', dryRun: false, emit: out.emit, scratchDir: dir,
    spawn: () => fakeChild(c => c.emit('error', Object.assign(new Error('spawn brew ENOENT'), { code: 'ENOENT' }))) });
  assert.equal(out.events.at(-1).message, 'brew isn\'t installed on this computer.');
  out = collect();
  await sb.executePlan(sb.installPlan('lima', ctx('darwin')), { runId: 'b', platform: 'darwin', dryRun: false, emit: out.emit, scratchDir: dir, spawn: () => fakeChild(c => c.emit('close', 1)) });
  assert.equal(out.events.at(-1).message, 'brew exited with code 1.');
}
{ // Live on Windows: the elevated script's log file is tailed into log events, then the temp files are removed.
  const out = collect();
  const spawned = [];
  const spawn = argv => {
    spawned.push(argv);
    const script = /'"(.+\.ps1)"'/.exec(argv.at(-1))?.[1];
    return fakeChild(c => {
      if (script) {
        assert.ok(fs.existsSync(script), 'the elevated script is written before launch');
        const log = script.replace(/\.ps1$/, '.log');
        fs.writeFileSync(log, '\uFEFFDeployment Image Servicing\r\n');
        setTimeout(() => { fs.appendFileSync(log, 'The operation completed successfully.\r\n'); c.emit('close', 0); }, 300);
      } else c.emit('close', 0);
    });
  };
  const scratchDir = path.join(dir, 'win');
  await sb.executePlan(sb.installPlan('virtualization', ctx('win32')), { runId: 'w', platform: 'win32', dryRun: false, spawn, emit: out.emit, scratchDir });
  assert.equal(out.events[0].elevation, 'uac');
  assert.equal(spawned.length, 1); assert.equal(spawned[0][0], 'powershell.exe');
  assert.deepEqual(out.events.filter(e => e.kind === 'log' && e.stream === 'stdout').map(e => e.line), ['Deployment Image Servicing', 'The operation completed successfully.']);
  assert.equal(out.events.at(-1).kind, 'done');
  assert.deepEqual(fs.readdirSync(scratchDir), [], 'temp script and log are cleaned up');
  const declined = collect();
  await sb.executePlan(sb.installPlan('wsl', ctx('win32')), { runId: 'x', platform: 'win32', dryRun: false, emit: declined.emit, scratchDir,
    spawn: () => fakeChild(c => { c.stderr.write('Start-Process : This command cannot be run due to the error: The operation was canceled by the user.\r\n'); setImmediate(() => c.emit('close', 1)); }) });
  assert.equal(declined.events.at(-1).message, 'You declined the Windows permission prompt.');
}

// ---- 8. The service: dry run by default, one install at a time, cancel ----
{
  const host = linuxHost();
  const svc = new sb.SandboxService({ host, dryRunDelayMs: 40, scratchDir: dir, spawn: noSpawn });
  assert.equal(svc.mode, 'dry-run');
  const events = [];
  svc.onEvent(e => events.push(e));
  const started = await svc.install('sysbox');
  assert.equal(started.dryRun, true); assert.equal(typeof started.runId, 'string');
  await assert.rejects(svc.install('gvisor'), /Another install is still running/);
  svc.cancel('not-this-run');
  svc.cancel(started.runId);
  for (let i = 0; i < 50 && !events.some(e => e.kind === 'error' || e.kind === 'done'); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(events.at(-1).kind, 'error'); assert.equal(events.at(-1).message, 'Cancelled.');
  assert.ok(events.every(e => e.runId === started.runId));
  const next = await svc.install('gvisor');
  assert.notEqual(next.runId, started.runId, 'a finished run frees the slot');
  // Windows plans install into the default WSL 2 distro.
  const win = new sb.SandboxService({ host: winHost(), dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn });
  const winEvents = []; win.onEvent(e => winEvents.push(e));
  await win.install('docker');
  for (let i = 0; i < 50 && winEvents.at(-1)?.kind !== 'done'; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(winEvents.some(e => e.kind === 'log' && /wsl\.exe --distribution Ubuntu-24\.04 --user root/.test(e.line)));
}

// ---- 9. IPC contract: preload bridge ↔ main handlers ----
{
  // Every channel the preload calls has a main-process handler (the whole app, not only the sandbox).
  const preloadSrc = fs.readFileSync('src/preload/preload.ts', 'utf8');
  const mainSrc = fs.readFileSync('src/main/main.ts', 'utf8');
  const called = [...preloadSrc.matchAll(/call\('([^']+)'\)/g)].map(m => m[1]);
  const handled = new Set([...[...mainSrc.matchAll(/handle\('([^']+)'/g)].map(m => m[1]), ...(/registerSandboxIpc\(handle,/.test(mainSrc) ? sb.SANDBOX_CHANNELS : [])]);
  for (const channel of called) assert.ok(handled.has(channel), `preload calls '${channel}' but main has no handler`);
  for (const channel of sb.SANDBOX_CHANNELS) assert.ok(called.includes(channel), `preload exposes ${channel}`);
  const typesSrc = fs.readFileSync('src/shared/types.ts', 'utf8');
  for (const channel of sb.SANDBOX_CHANNELS) assert.match(typesSrc, new RegExp(`^\\s+${channel}\\(`, 'm'), `RelayApi declares ${channel}`);
  assert.match(typesSrc, /\| \{ type: 'sandbox-install'; event: SandboxInstallEvent \}/);

  // The preload, bundled with a fake Electron: methods invoke same-named channels with their arguments.
  const preload = await bundle("import './src/preload/preload'", 'preload.cjs', [{ name: 'fake-electron', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fake' }));
    b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ loader: 'js', contents: `
      export const contextBridge = { exposeInMainWorld: (k, v) => { globalThis.__exposed = { k, v }; } };
      export const ipcRenderer = { invoke: (channel, ...args) => { globalThis.__invokes.push([channel, args]); return Promise.resolve(channel); }, on: (c, fn) => { globalThis.__on = [c, fn]; }, removeListener() {} };
      export const webUtils = { getPathForFile: () => '' };` }));
  } }]);
  void preload;
  globalThis.__invokes = [];
  const { k, v: relay } = globalThis.__exposed;
  assert.equal(k, 'relay');
  await relay.getSandboxChecklist({ startVms: true });
  await relay.runSandboxInstall('docker');
  await relay.cancelSandboxInstall('run-1');
  assert.deepEqual(globalThis.__invokes, [['getSandboxChecklist', [{ startVms: true }]], ['runSandboxInstall', ['docker']], ['cancelSandboxInstall', ['run-1']]]);
  const seen = [];
  relay.onEvent(e => seen.push(e));
  assert.equal(globalThis.__on[0], 'event', 'install progress uses the app\'s existing event channel');
  globalThis.__on[1]({}, { type: 'sandbox-install', event: { kind: 'done' } });
  assert.deepEqual(seen, [{ type: 'sandbox-install', event: { kind: 'done' } }]);

  // Main side: registered channels, untrusted input, events forwarded as AppEvents.
  const handlers = new Map();
  const sent = [];
  const host = linuxHost();
  const svc = new sb.SandboxService({ host, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn });
  const seenOptions = [];
  const realChecklist = svc.checklist.bind(svc);
  svc.checklist = o => { seenOptions.push(o); return realChecklist(o); };
  sb.registerSandboxIpc((channel, fn) => handlers.set(channel, fn), svc, e => sent.push(e));
  assert.deepEqual([...handlers.keys()], [...sb.SANDBOX_CHANNELS]);
  const checklist = await handlers.get('getSandboxChecklist')({ startVms: 'yes please' });
  validateChecklist(checklist);
  await handlers.get('getSandboxChecklist')();
  await handlers.get('getSandboxChecklist')({ startVms: true });
  assert.deepEqual(seenOptions, [{ startVms: false }, { startVms: false }, { startVms: true }]);
  for (const bad of ['../../etc/passwd', 'rm -rf', '', undefined, 42, { id: 'docker' }]) {
    assert.throws(() => handlers.get('runSandboxInstall')(bad), /Unknown sandbox install action/);
  }
  const started = await handlers.get('runSandboxInstall')('docker');
  assert.deepEqual(Object.keys(started).sort(), ['dryRun', 'runId']);
  for (let i = 0; i < 50 && sent.at(-1)?.event.kind !== 'done'; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(sent.length > 2 && sent.every(e => e.type === 'sandbox-install' && e.event.runId === started.runId));
  assert.deepEqual(sent.map(e => e.event.kind).filter((k, i, a) => a.indexOf(k) === i), ['start', 'progress', 'log', 'done']);
  for (const e of sent) {
    assert.deepEqual(JSON.parse(JSON.stringify(e)), e);
    assert.ok(['start', 'log', 'progress', 'done', 'error'].includes(e.event.kind));
    assert.ok(sb.isSandboxActionId(e.event.actionId)); assert.equal(typeof e.event.at, 'number');
  }
  assert.equal(handlers.get('cancelSandboxInstall')({ not: 'a string' }), undefined);
}

// ---- 10. Box security policy, and who may talk to the container engine ----
{
  const spec = sb.boxSpec('agent-1', { image: 'relay/box:dev', repo: '/home/josh/code/app' });
  assert.deepEqual(sb.validateBoxSpec(spec, '/home/josh'), []);
  const args = sb.dockerRunArgs(spec, '/home/josh');
  assert.ok(args.includes('--runtime') && args[args.indexOf('--runtime') + 1] === 'sysbox-runc');
  assert.deepEqual(args.slice(args.indexOf('--cpus'), args.indexOf('--cpus') + 6), ['--cpus', '2', '--memory', '4096m', '--pids-limit', '2048']);
  assert.ok(args.includes('type=volume,src=box-agent-1-home,dst=/home/agent'));
  assert.ok(args.includes('type=volume,src=box-agent-1-docker,dst=/var/lib/docker'));
  assert.ok(args.includes('type=bind,src=/home/josh/code/app,dst=/mnt/repo,readonly'));
  assert.ok(!args.some(a => /docker\.sock|--privileged|-v$/.test(a)));
  assert.equal(sb.boxSpec('b', { image: 'i', runtime: 'runsc' }).mounts.length, 1, 'no inner Docker volume without Sysbox');
  const bad = (patch, re) => { const s = { ...spec, ...patch }; assert.ok(sb.validateBoxSpec(s, '/home/josh').some(p => re.test(p)), `${JSON.stringify(patch)} → ${re}`); assert.throws(() => sb.dockerRunArgs(s, '/home/josh')); };
  for (const socket of ['/var/run/docker.sock', '/run/docker.sock', '/run/containerd/containerd.sock', '/run/user/1000/docker.sock', '/var/run', '/run/podman/podman.sock', '\\\\.\\pipe\\docker_engine']) {
    bad({ mounts: [...spec.mounts, { type: 'bind', source: socket, target: '/var/run/docker.sock', readOnly: true }] }, /socket is never mounted/);
  }
  bad({ mounts: [...spec.mounts, { type: 'volume', source: 'box-agent-2-home', target: '/other' }] }, /isn't this box's own volume/);
  bad({ mounts: [...spec.mounts, { type: 'volume', source: 'shared', target: '/shared' }] }, /isn't this box's own volume/);
  bad({ mounts: spec.mounts.filter(m => m.target !== '/home/agent') }, /own home volume/);
  bad({ mounts: [...spec.mounts, { type: 'bind', source: '/home/josh/code', target: '/code' }] }, /read-only/);
  bad({ mounts: [...spec.mounts, { type: 'bind', source: '/home/josh/', target: '/h', readOnly: true }] }, /too broad/);
  bad({ privileged: true }, /never run privileged/);
  bad({ limits: { cpus: 0, memoryMiB: 4096, pids: 100 } }, /CPU limit/);
  bad({ limits: { cpus: 1, memoryMiB: 64, pids: 100 } }, /memory limit/);
  bad({ limits: { cpus: 1, memoryMiB: 1024 } }, /pids/);
  bad({ limits: undefined }, /CPU limit/);
  bad({ network: 'bridge' }, /own network/);
  bad({ boxId: 'Bad Id', network: 'box-Bad Id-net' }, /lowercase/);
  bad({ runtime: 'runc' }, /needs Sysbox/);

  // Only the sandbox runtime service invokes container/VM tooling; nothing else in main mounts or names the socket.
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const engineCall = /\b(execFile|spawn|execFileSync|spawnSync|exec)\s*\(\s*['"`](docker|podman|nerdctl|limactl|wsl(\.exe)?|runsc|sysbox-runc|firecracker|pkexec|osascript)['"`]/;
  for (const file of walk('src').filter(f => /\.(ts|tsx)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8');
    const inService = file.startsWith(path.join('src', 'main', 'sandbox') + path.sep);
    if (!inService) assert.doesNotMatch(src, engineCall, `${file} must not call container/VM tools; go through src/main/sandbox`);
    if (!inService) assert.doesNotMatch(src, /docker\.sock|containerd\.sock|docker_engine/, `${file} must not reference the engine socket`);
  }
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`PASS: sandbox checker. Parsers; detection for Linux (${checks.filter(c => c.platform === 'linux').length} scenarios), Windows (${checks.filter(c => c.platform === 'win32').length}) and macOS (${checks.filter(c => c.platform === 'darwin').length}) from mocked output, all read-only; the real runner's timeout/missing-binary handling; install plans and pkexec/UAC/macOS-admin wrapping; dry-run and fake-spawn live streaming; service concurrency and cancel; the IPC contract; the box security policy. No installs, prompts or Docker calls.`);
