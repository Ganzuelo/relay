// Sandbox checker detection: parsers and per-OS/per-mode detection from mocked command output, all read-only.
// Offline; never runs an install, elevation prompt or Docker command. Install/service/IPC: test-sandbox-install.mjs.
import assert from 'node:assert/strict';
import {
  sb, ok, failed, DOCKER_INFO, ROOTLESS_INFO, SYSBOX, RUNSC, OS_RELEASE, CPUINFO, WSL_VERSION, WSL_LIST, DOCKER_INFO_CMD, PS_KEY, HYPERVISOR, IN_VM,
  fakeHost, keys, byId, PREFS, PATHS, validateChecklist, cleanup,
} from './sandbox-fixtures.mjs';

// Read-only probes only: detection must never install, start, elevate, change a context or create anything.
const READ_ONLY = [
  /^(\S*\/)?docker (--host unix:\/\/\S+ |--context desktop-linux )?(--version|info --format \{\{json \.\}\})$/,
  /^(\S*\/)?(sysbox-runc|runsc) --version$/, /^systemctl --user (is-system-running|is-active docker-desktop)$/, /^id -nG$/,
  /^sw_vers -productVersion$/, /^sysctl -n (kern\.hv_support|machdep\.cpu\.brand_string)$/,
  /^\S*limactl (--version|list --json)$/, /^\S*msb (--version|server status)$/,
  /^wsl\.exe (--version|--list --verbose)$/, /^reg\.exe query HKLM\\SOFTWARE\\.+$/,
  /^wsl\.exe --distribution relay-sandbox --user root --exec (docker (--version|info --format \{\{json \.\}\})|sysbox-runc --version|runsc --version|cat \/etc\/relay-sandbox-version)$/,
  /^powershell\.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \$p = Get-CimInstance .*ConvertTo-Json -Compress$/,
];
const assertReadOnly = host => {
  for (const call of keys(host)) {
    assert.ok(READ_ONLY.some(r => r.test(call)), `non-read-only probe: ${call}`);
    assert.doesNotMatch(call, /pkexec|sudo|runas|brew|context (use|create)|--install|--import|--terminate|\bstart\b|\benable\b/i, `detection must not change anything: ${call}`);
  }
};
const scenarios = { linux: 0, win32: 0, darwin: 0 };
async function detect(host, prefs = PREFS(), paths = PATHS()) {
  const { checklist, context } = await sb.detectSandbox(host, paths, prefs, { now: () => 1 });
  assertReadOnly(host); validateChecklist(assert, checklist);
  scenarios[checklist.platform] = (scenarios[checklist.platform] ?? 0) + 1;
  return Object.assign(checklist, { context });
}

// ---- 1. Parsers ----
assert.equal(sb.compareVersions('27.3.1', '24.0.0'), 1);
assert.equal(sb.compareVersions('20.10.24+dfsg1', '24.0.0'), -1);
assert.equal(sb.compareVersions('0.7.0', '0.7'), 0);
assert.deepEqual(sb.parseDockerCliVersion('Docker version 27.3.1, build ce12230\n'), { version: '27.3.1', podman: false });
assert.deepEqual(sb.parseDockerCliVersion('podman version 5.2.2\n'), { version: '5.2.2', podman: true });
{
  const info = sb.parseDockerInfo(ROOTLESS_INFO(), '');
  assert.equal(info.reachable, true); assert.equal(info.rootless, true); assert.deepEqual(info.runtimes, ['runc', 'runsc']);
  assert.equal(sb.parseDockerInfo(JSON.stringify({ ServerErrors: ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'] }), '').problem, 'not-running');
  assert.equal(sb.parseDockerInfo('', 'permission denied while trying to connect to the Docker daemon socket').problem, 'permission-denied');
  assert.equal(sb.parseDockerInfo('', 'open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.').problem, 'not-running');
}
assert.equal(sb.parseSysboxVersion(SYSBOX('0.7.1')), '0.7.1');
assert.equal(sb.parseRunscVersion(RUNSC), 'release-20241217.0');
assert.equal(sb.parseLimaVersion('limactl version 1.0.3\n'), '1.0.3');
assert.deepEqual(sb.parseWslVersion(WSL_VERSION), { wsl: '2.3.26.0', kernel: '5.15.167.4-1' });
assert.deepEqual(sb.parseWslVersion('Version de WSL : 2.3.26.0\nVersion du noyau : 5.15.167.4-1\n'), { wsl: '2.3.26.0', kernel: '5.15.167.4-1' }, 'localized labels');
assert.equal(sb.parseWslVersion('Copyright (c) Microsoft Corporation.\n\nUsage: wsl.exe [Argument]\n'), undefined);
assert.deepEqual(sb.parseWslList(WSL_LIST('* Ubuntu-24.04      Stopped         2\n  relay-sandbox     Running         2')).map(d => [d.name, d.state, d.version, d.isDefault]),
  [['Ubuntu-24.04', 'Stopped', 2, true], ['relay-sandbox', 'Running', 2, false]]);
assert.deepEqual(sb.parseWslList('Windows Subsystem for Linux has no installed distributions.\n'), []);
assert.deepEqual(sb.parseCpuVirtFlags(CPUINFO('svm')), { vmx: false, svm: true });
assert.equal(sb.subIdRange('root:100000:65536\njosh:165536:65536\njosh:300000:1000\n', 'josh'), 65536);
assert.equal(sb.subIdRange('ana:100000:65536\n', 'josh'), 0);
assert.deepEqual(sb.groupMembers('sudo:x:27:josh\ndocker:x:998:ana,josh\n', 'docker'), ['ana', 'josh']);
assert.deepEqual(sb.groupMembers('docker:x:998:\n', 'docker'), []);
assert.deepEqual(sb.parseLimaList('{"name":"relay-sandbox","status":"Running"}\n{"name":"default","status":"Stopped"}\n'), [{ name: 'relay-sandbox', status: 'Running' }, { name: 'default', status: 'Stopped' }]);
assert.deepEqual(sb.parseLimaList('[{"name":"relay-sandbox","status":"Stopped"}]'), [{ name: 'relay-sandbox', status: 'Stopped' }]);
assert.equal(sb.kernelVersion('6.8.0-45-generic'), '6.8.0');
assert.equal(sb.packageManager(OS_RELEASE), 'apt');
assert.equal(sb.packageManager('ID=fedora\n'), 'dnf');
assert.equal(sb.decodeOutput(Buffer.from(WSL_VERSION, 'utf16le')), WSL_VERSION);
assert.equal(sb.decodeOutput(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('WSL version: 2.3.26.0\r\n', 'utf16le')])), 'WSL version: 2.3.26.0\n');

// ---- 2. Linux, rootless (the default until Q4 is decided) ----
const RL = '/home/josh/.local/share/relay';
const SOCK = '/run/user/1000/docker.sock';
const RL_INFO = `${RL}/docker/bin/docker --host unix://${SOCK} info --format {{json .}}`;
const linuxFiles = (o = {}) => ({
  '/etc/os-release': OS_RELEASE, '/proc/cpuinfo': CPUINFO('vmx'), '/proc/version': 'Linux version 6.8.0-45-generic',
  '/etc/subuid': 'josh:100000:65536\n', '/etc/subgid': 'josh:100000:65536\n',
  '/proc/sys/kernel/unprivileged_userns_clone': '1\n', '/proc/sys/user/max_user_namespaces': '63000\n', '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '0\n',
  '/etc/group': 'docker:x:998:\n', ...o,
});
const rootlessHost = (o = {}) => fakeHost({
  platform: 'linux', release: '6.8.0-45-generic', env: { XDG_RUNTIME_DIR: '/run/user/1000' },
  files: linuxFiles(o.files),
  existing: ['/dev/kvm', '/usr/bin/newuidmap', '/usr/bin/newgidmap', '/var/lib/systemd/linger/josh', `${RL}/docker/bin/docker`, `${RL}/docker/bin/dockerd-rootless.sh`, SOCK, `${RL}/gvisor/runsc`, ...(o.existing ?? [])].filter(p => !(o.missing ?? []).includes(p)),
  accessible: ['/dev/kvm'],
  commands: {
    'systemctl --user is-system-running': ok('running\n'),
    [`${RL}/docker/bin/docker --version`]: ok('Docker version 27.3.1, build ce12230\n'),
    [RL_INFO]: ok(ROOTLESS_INFO()),
    [`${RL}/gvisor/runsc --version`]: ok(RUNSC),
    ...o.commands,
  },
});
{
  const host = rootlessHost();
  const c = await detect(host);
  const s = byId(c);
  assert.equal(c.ready, true);
  for (const id of ['os', 'virtualization', 'docker', 'docker-daemon', 'gvisor']) assert.equal(s[id].status, 'ok', `${id}: ${s[id].details}`);
  assert.equal(s.docker.label, 'Docker (rootless)'); assert.equal(s.docker.version, '27.3.1');
  assert.equal(s.sysbox.status, 'not-applicable'); assert.match(s.sysbox.details, /root-run Docker/);
  assert.match(s.gvisor.details, /rootless, experimental/);
  assert.equal(s.docker.needsElevation, false, 'prerequisites already met: no admin prompt');
  assert.equal(s.docker.restart, 'none'); assert.equal(s.docker.consent, undefined, 'no docker group, no consent card');
  assert.deepEqual(c.installOrder, ['os', 'docker', 'docker-daemon', 'gvisor', 'virtualization']);
  assert.deepEqual(s['docker-daemon'].dependsOn, ['docker']);
  assert.equal(c.docker.endpoint, `unix://${SOCK}`); assert.equal(c.docker.rootless, true);
  assert.equal(c.engineExclusive, true);
  assert.equal(s.virtualization.required, false); assert.equal(s.virtualization.restart, 'relogin');
  assert.ok(keys(host).includes(RL_INFO), 'asks the per-user socket');
  assert.ok(!keys(host).some(k => k.includes('/var/run/docker.sock')), 'never asks the system daemon in rootless mode');
  assert.equal(c.context.linuxPrereqs.uidmap, true);
}
{ // Nothing set up; prerequisites missing; a system Docker exists and is left alone.
  const c = await detect(rootlessHost({
    missing: ['/usr/bin/newuidmap', '/var/lib/systemd/linger/josh', `${RL}/docker/bin/docker`, `${RL}/docker/bin/dockerd-rootless.sh`, SOCK, `${RL}/gvisor/runsc`],
    existing: ['/var/run/docker.sock'],
    files: { '/etc/subuid': '', '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '1\n' },
    commands: { 'docker --version': ok('Docker version 27.3.1, build ce12230\n') },
  }));
  const s = byId(c);
  assert.equal(c.ready, false);
  assert.equal(s.docker.status, 'missing'); assert.match(s.docker.details, /password is needed once to add uidmap tools, user ID ranges, an AppArmor profile, lingering/);
  assert.match(s.docker.details, /system-wide Docker is also installed; Relay leaves it alone/);
  assert.equal(s.docker.needsElevation, true);
  assert.equal(s['docker-daemon'].status, 'missing');
  assert.deepEqual(sb.missingElevatedPrereqs(c.context.linuxPrereqs), ['uidmap', 'subuid', 'apparmor', 'linger']);
}
{ // No systemd user session; daemon on the user socket not rootless; runsc not registered with the user daemon.
  let s = byId(await detect(rootlessHost({ commands: { 'systemctl --user is-system-running': { kind: 'not-found' } } })));
  assert.equal(s.docker.status, 'unsupported'); assert.match(s.docker.details, /systemd user session/);
  s = byId(await detect(rootlessHost({ commands: { [RL_INFO]: ok(DOCKER_INFO()) } })));
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /isn't running rootless/);
  s = byId(await detect(rootlessHost({ commands: { [RL_INFO]: ok(ROOTLESS_INFO({ Runtimes: { runc: {} } })) } })));
  assert.equal(s.gvisor.status, 'error'); assert.match(s.gvisor.details, /user daemon\.json/);
  s = byId(await detect(rootlessHost({ missing: [SOCK] })));
  assert.equal(s['docker-daemon'].status, 'error'); assert.match(s['docker-daemon'].details, /set up but not running/);
  const noRuntimeDir = fakeHost({ platform: 'linux', release: '6.8.0', uid: undefined, files: linuxFiles(), commands: { 'systemctl --user is-system-running': ok('running') } });
  noRuntimeDir.uid = undefined;
  s = byId(await detect(noRuntimeDir));
  assert.match(s['docker-daemon'].details, /XDG_RUNTIME_DIR/);
}

// ---- 3. Linux, rootful + Sysbox (switchable) ----
const SYS_INFO = 'docker --host unix:///var/run/docker.sock info --format {{json .}}';
const rootfulHost = (o = {}) => fakeHost({
  platform: 'linux', release: o.release ?? '6.8.0-45-generic', env: { XDG_RUNTIME_DIR: '/run/user/1000' },
  files: linuxFiles({ '/etc/group': 'docker:x:998:josh\n', ...o.files }), existing: ['/dev/kvm', ...(o.existing ?? [])], accessible: ['/dev/kvm'],
  commands: {
    'systemctl --user is-system-running': ok('running\n'), 'id -nG': ok('josh sudo docker\n'),
    'docker --version': ok('Docker version 27.3.1, build ce12230\n'), [SYS_INFO]: ok(DOCKER_INFO()),
    'sysbox-runc --version': ok(SYSBOX('0.7.1')), 'runsc --version': ok(RUNSC), ...o.commands,
  },
});
const ROOTFUL = PREFS({ linuxMode: 'rootful-sysbox' });
{
  const host = rootfulHost();
  const c = await detect(host, ROOTFUL);
  const s = byId(c);
  assert.equal(c.ready, true);
  for (const id of ['docker', 'docker-daemon', 'sysbox', 'gvisor']) assert.equal(s[id].status, 'ok', `${id}: ${s[id].details}`);
  assert.deepEqual(c.installOrder, ['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor']);
  assert.equal(s.docker.consent, undefined, 'already in the docker group: no consent needed');
  assert.ok(keys(host).includes(SYS_INFO), 'asks the system socket explicitly, not the user\'s current context');
  assert.ok(!keys(host).includes(DOCKER_INFO_CMD));
}
{ // Not in the docker group: consent card + sign-out. In the group file but not this session: sign out.
  let c = await detect(rootfulHost({ files: { '/etc/group': 'docker:x:998:\n' }, commands: { 'id -nG': ok('josh sudo\n'), [SYS_INFO]: failed('', 'permission denied while trying to connect to the Docker daemon socket') } }), ROOTFUL);
  let s = byId(c);
  assert.equal(s.docker.consent, 'docker-group'); assert.equal(s.docker.restart, 'relogin'); assert.equal(s.docker.needsElevation, true);
  assert.match(s['docker-daemon'].details, /isn't in the docker group/);
  c = await detect(rootfulHost({ commands: { 'id -nG': ok('josh sudo\n'), [SYS_INFO]: failed('', 'permission denied while trying to connect') } }), ROOTFUL);
  s = byId(c);
  assert.match(s['docker-daemon'].details, /Sign out and back in/);
}
{ // Sysbox: non-Debian distro, old kernel (floor interpolated), rootless engine; Docker Desktop's engine isn't Relay's.
  let s = byId(await detect(rootfulHost({ files: { '/etc/os-release': 'ID=fedora\nPRETTY_NAME="Fedora 41"\n' }, commands: { 'sysbox-runc --version': { kind: 'not-found' } } }), ROOTFUL));
  assert.equal(s.sysbox.status, 'unsupported'); assert.match(s.sysbox.details, /Debian and Ubuntu only/);
  s = byId(await detect(rootfulHost({ release: '5.4.0-150-generic', commands: { 'sysbox-runc --version': { kind: 'not-found' } } }), ROOTFUL));
  assert.equal(s.sysbox.status, 'unsupported'); assert.equal(s.sysbox.details, `Sysbox needs Linux ${sb.MIN_KERNEL_SYSBOX} or newer. You have 5.4.0. Agents can still run, with a little less isolation.`);
  s = byId(await detect(rootfulHost({ commands: { [SYS_INFO]: ok(DOCKER_INFO({ OperatingSystem: 'Docker Desktop' })) } }), ROOTFUL));
  assert.equal(s['docker-daemon'].status, 'unsupported'); assert.match(s['docker-daemon'].details, /Docker Desktop's engine/);
  s = byId(await detect(rootfulHost({ commands: { 'docker --version': ok('podman version 5.2.2\n') } }), ROOTFUL));
  assert.equal(s.docker.status, 'unsupported');
}
{ // Docker Desktop on Linux: detected, optional, unused; chosen: Sysbox/gVisor unsupported and the engine isn't exclusive.
  const desktop = { existing: ['/home/josh/.docker/desktop'], commands: { 'systemctl --user is-active docker-desktop': ok('active\n'), 'docker --context desktop-linux info --format {{json .}}': ok(DOCKER_INFO({ OperatingSystem: 'Docker Desktop' })) } };
  let c = await detect(rootlessHost(desktop));
  let s = byId(c);
  assert.equal(s['docker-desktop'].status, 'ok'); assert.equal(s['docker-desktop'].required, false); assert.match(s['docker-desktop'].details, /doesn't use it/);
  assert.deepEqual(c.dockerDesktop, { installed: true, running: true }); assert.equal(c.engineExclusive, true);
  c = await detect(rootlessHost(desktop), PREFS({ engine: 'docker-desktop' }));
  s = byId(c);
  assert.equal(c.engineExclusive, false); assert.deepEqual(c.installOrder, ['os', 'docker-desktop']);
  assert.equal(s['docker-desktop'].required, true); assert.equal(s['docker-desktop'].status, 'ok');
  assert.equal(s.sysbox.status, 'not-applicable', 'already n/a in rootless mode');
  assert.equal(s.gvisor.status, 'unsupported'); assert.match(s.gvisor.details, /Not available with Docker Desktop/);
  assert.equal(s.docker.status, 'not-applicable');
  assert.equal(c.docker.endpoint, 'docker context desktop-linux'); assert.equal(c.docker.operatingSystem, 'Docker Desktop');
  s = byId(await detect(rootfulHost(desktop), PREFS({ engine: 'docker-desktop', linuxMode: 'rootful-sysbox' })));
  assert.equal(s.sysbox.status, 'unsupported');
  assert.equal(byId(await detect(rootlessHost()))['docker-desktop'].status, 'not-applicable', 'hidden when not installed');
}
{ // ARM without KVM; 32-bit unsupported; inside WSL.
  const s = byId(await detect(rootlessHost({ missing: ['/dev/kvm'], files: { '/proc/cpuinfo': 'Features\t: fp asimd\n' } })));
  assert.equal(s.virtualization.status, 'unsupported'); assert.equal(s.virtualization.required, false);
  const c = await detect(Object.assign(rootlessHost(), { arch: 'ia32' }));
  assert.equal(byId(c).os.status, 'unsupported'); assert.equal(c.ready, false);
  assert.match(byId(await detect(rootlessHost({ files: { '/proc/version': 'Linux version 5.15.167.4-microsoft-standard-WSL2' } }))).os.details, /inside WSL 2/);
}

// ---- 4. Windows: Relay's own relay-sandbox distro, never the default one ----
const VM_ROW = state => `  relay-sandbox     ${state}         2`;
const winCommands = (o = {}) => ({
  [`${PS_KEY}*`]: HYPERVISOR,
  'wsl.exe --version': ok(WSL_VERSION),
  'wsl.exe --list --verbose': ok(WSL_LIST(`* Ubuntu-24.04      Stopped         2\n${VM_ROW('Running')}`)),
  [IN_VM('cat /etc/relay-sandbox-version')]: ok('0.1.0\n'),
  [IN_VM('docker --version')]: ok('Docker version 27.3.1, build ce12230\n'),
  [IN_VM(DOCKER_INFO_CMD)]: ok(DOCKER_INFO()),
  [IN_VM('sysbox-runc --version')]: ok(SYSBOX('0.7.1')),
  [IN_VM('runsc --version')]: ok(RUNSC),
  ...o,
});
const winHost = (commands = winCommands(), o = {}) => fakeHost({ platform: 'win32', release: o.release ?? '10.0.22631', commands, existing: o.existing ?? [], env: { LOCALAPPDATA: 'C:\\Users\\josh\\AppData\\Local', ProgramFiles: 'C:\\Program Files' } });
const WIN_PATHS = PATHS({ userData: 'C:\\Users\\josh\\AppData\\Roaming\\Relay', resources: 'C:\\Program Files\\Relay\\resources' });
const assertOnlyRelayDistro = host => {
  for (const k of keys(host)) {
    assert.doesNotMatch(k, /Ubuntu/, `never touches the user's distro: ${k}`);
    if (k.includes('--distribution')) assert.match(k, /--distribution relay-sandbox --user root/, k);
  }
};
{
  const host = winHost();
  const c = await detect(host, PREFS(), WIN_PATHS);
  const s = byId(c);
  assert.equal(c.ready, true);
  for (const id of ['os', 'virtualization', 'wsl', 'relay-vm', 'docker', 'docker-daemon', 'sysbox', 'gvisor']) assert.equal(s[id].status, 'ok', `${id}: ${s[id].details}`);
  assert.match(s.wsl.details, /never changes your default distribution/);
  assert.equal(s['relay-vm'].version, '0.1.0');
  assert.match(s.docker.details, /Relay's Linux \(relay-sandbox\)/);
  assert.deepEqual(c.installOrder, ['os', 'virtualization', 'wsl', 'relay-vm', 'docker', 'docker-daemon', 'sysbox', 'gvisor']);
  assert.deepEqual(s['relay-vm'].dependsOn, ['wsl']); assert.deepEqual(s.docker.dependsOn, ['relay-vm']);
  assert.equal(s.docker.needsElevation, false, 'root inside relay-sandbox needs no UAC');
  assert.equal(s.wsl.needsElevation, true); assert.equal(s.wsl.restart, 'reboot');
  assert.equal(c.docker.endpoint, 'relay-sandbox (WSL)');
  assert.equal(c.rebootPending, false);
  for (const call of host.calls.filter(x => x.key.startsWith('wsl.exe --distribution'))) assert.equal(call.opts.timeoutMs, sb.WSL_GUEST_TIMEOUT_MS);
  assertOnlyRelayDistro(host);
}
{ // Stopped: not-checked, nothing run inside. Absent: missing, user's distro untouched. WSL 1: error.
  let host = winHost(winCommands({ 'wsl.exe --list --verbose': ok(WSL_LIST(`* Ubuntu-24.04      Running         2\n${VM_ROW('Stopped')}`)) }));
  let c = await detect(host, PREFS(), WIN_PATHS);
  let s = byId(c);
  assert.equal(s['relay-vm'].status, 'not-checked');
  for (const id of ['docker', 'docker-daemon', 'sysbox', 'gvisor']) { assert.equal(s[id].status, 'not-checked'); assert.match(s[id].details, /starts it before looking inside/); }
  assert.equal(c.ready, false);
  assert.ok(!keys(host).some(k => k.includes('--distribution')), 'a normal check never starts a WSL VM');
  host = winHost(winCommands({ 'wsl.exe --list --verbose': ok(WSL_LIST('* Ubuntu-24.04      Running         2')) }));
  s = byId(await detect(host, PREFS(), WIN_PATHS));
  assert.equal(s['relay-vm'].status, 'missing'); assert.match(s['relay-vm'].details, /downloads Ubuntu from Canonical/);
  assert.equal(s.docker.status, 'missing'); assert.match(s.docker.details, /Waits for Relay's Linux/);
  assertOnlyRelayDistro(host);
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --list --verbose': ok(WSL_LIST('  relay-sandbox     Running         1')) })), PREFS(), WIN_PATHS));
  assert.equal(s['relay-vm'].status, 'error'); assert.match(s['relay-vm'].details, /WSL 1/);
}
{ // Image version older / not a Relay image; reboot pending; WSL missing / inbox; virtualization off; old Windows.
  let s = byId(await detect(winHost(winCommands({ [IN_VM('cat /etc/relay-sandbox-version')]: ok('0.0.9\n') })), PREFS(), WIN_PATHS));
  assert.equal(s['relay-vm'].status, 'outdated'); assert.equal(s.docker.status, 'ok', 'an older image is still checked inside');
  s = byId(await detect(winHost(winCommands({ [IN_VM('cat /etc/relay-sandbox-version')]: failed('', 'cat: /etc/relay-sandbox-version: No such file or directory') })), PREFS(), WIN_PATHS));
  assert.equal(s['relay-vm'].status, 'error'); assert.match(s['relay-vm'].details, /isn't a Relay sandbox image/);
  let c = await detect(winHost(winCommands({ 'reg.exe query HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending': ok(''), 'wsl.exe --version': { kind: 'not-found' } })), PREFS(), WIN_PATHS);
  assert.equal(c.rebootPending, true); assert.match(byId(c).wsl.details, /restart is pending/);
  assert.equal(byId(c)['relay-vm'].status, 'missing'); assert.match(byId(c)['relay-vm'].details, /Waits for WSL 2/);
  s = byId(await detect(winHost(winCommands({ 'wsl.exe --version': failed('Copyright (c) Microsoft Corporation.\n\nUsage: wsl.exe [Argument]\n', '', 4294967295) })), PREFS(), WIN_PATHS));
  assert.equal(s.wsl.status, 'outdated');
  s = byId(await detect(winHost(winCommands({ [`${PS_KEY}*`]: ok(JSON.stringify({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: true, HypervisorPresent: false })) })), PREFS(), WIN_PATHS));
  assert.equal(s.virtualization.status, 'unsupported'); assert.match(s.virtualization.details, /BIOS or UEFI/);
  c = await detect(winHost(winCommands(), { release: '10.0.18363' }), PREFS(), WIN_PATHS);
  assert.equal(byId(c).os.status, 'unsupported'); assert.match(byId(c).os.details, new RegExp(`build ${sb.MIN_WINDOWS_BUILD}`));
}
{ // Docker Desktop on Windows: registry or exe, running = named pipe; chosen → relay-vm not used.
  const host = winHost(winCommands({ 'reg.exe query HKLM\\SOFTWARE\\Docker Inc.\\Docker Desktop': ok('') }), { existing: ['\\\\.\\pipe\\dockerDesktopLinuxEngine'] });
  let c = await detect(host, PREFS(), WIN_PATHS);
  assert.deepEqual(c.dockerDesktop, { installed: true, running: true });
  assert.equal(byId(c)['docker-desktop'].status, 'ok'); assert.equal(byId(c)['relay-vm'].status, 'ok', 'Relay\'s own runtime stays the default');
  c = await detect(winHost(winCommands({ 'reg.exe query HKLM\\SOFTWARE\\Docker Inc.\\Docker Desktop': ok('') }), { existing: ['\\\\.\\pipe\\dockerDesktopLinuxEngine'] }), PREFS({ engine: 'docker-desktop' }), WIN_PATHS);
  assert.equal(byId(c)['relay-vm'].status, 'not-applicable'); assert.equal(byId(c).sysbox.status, 'unsupported'); assert.equal(c.engineExclusive, false);
  c = await detect(winHost(winCommands(), { existing: ['C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe'] }), PREFS({ engine: 'docker-desktop' }), WIN_PATHS);
  assert.equal(byId(c)['docker-desktop'].status, 'error'); assert.match(byId(c)['docker-desktop'].details, /isn't running/);
}

// ---- 5. macOS: bundled engines under Relay's own folders ----
const MAC_PATHS = PATHS({ userData: '/Users/josh/Library/Application Support/Relay', resources: '/Applications/Relay.app/Contents/Resources' });
const LIMACTL = '/Applications/Relay.app/Contents/Resources/lima/bin/limactl';
const MSB = '/Applications/Relay.app/Contents/Resources/microsandbox/bin/msb';
const macHost = (o = {}) => fakeHost({
  platform: 'darwin', arch: o.arch ?? 'arm64', release: '24.1.0',
  existing: [LIMACTL, MSB, '/Library/Apple/usr/libexec/oah/libRosettaRuntime', ...(o.existing ?? [])].filter(p => !(o.missing ?? []).includes(p)),
  commands: {
    'sw_vers -productVersion': ok('15.1\n'), 'sysctl -n kern.hv_support': ok('1\n'), 'sysctl -n machdep.cpu.brand_string': ok('Apple M3 Pro\n'),
    [`${LIMACTL} --version`]: ok('limactl version 1.0.3\n'),
    [`${LIMACTL} list --json`]: ok('{"name":"default","status":"Running"}\n{"name":"relay-sandbox","status":"Running"}\n'),
    [`${MSB} --version`]: ok('msb 0.2.6\n'), [`${MSB} server status`]: ok('running\n'),
    ...o.commands,
  },
});
{
  const host = macHost();
  const c = await detect(host, PREFS(), MAC_PATHS);
  const s = byId(c);
  assert.equal(c.ready, true);
  for (const id of ['os', 'virtualization', 'lima', 'relay-vm', 'rosetta']) assert.equal(s[id].status, 'ok', `${id}: ${s[id].details}`);
  for (const id of ['docker', 'docker-daemon', 'sysbox', 'gvisor', 'wsl']) assert.equal(s[id].status, 'not-applicable');
  assert.match(s.lima.details, /separate from any Lima you use/);
  assert.deepEqual(c.installOrder, ['os', 'virtualization', 'rosetta', 'lima', 'relay-vm']);
  assert.equal(s['relay-vm'].needsElevation, false, 'no password for Relay\'s VM');
  assert.equal(s.rosetta.needsElevation, true);
  for (const call of host.calls.filter(x => x.key.includes('limactl'))) {
    assert.ok(call.key.startsWith(LIMACTL), 'only the bundled limactl');
    assert.equal(call.opts.env?.LIMA_HOME, '/Users/josh/Library/Application Support/Relay/lima', 'Relay\'s own LIMA_HOME, never ~/.lima');
  }
  assert.ok(!keys(host).some(k => /^docker /.test(k)), 'no host Docker CLI on a Mac');
  assert.equal(c.system.minFreeGb, 6);
}
{ // Not bundled; VM stopped / absent; microsandbox; Intel; old macOS; Docker Desktop.
  let s = byId(await detect(macHost({ missing: [LIMACTL] }), PREFS(), MAC_PATHS));
  assert.equal(s.lima.status, 'missing'); assert.match(s.lima.details, /never uses Homebrew/);
  assert.equal(s['relay-vm'].status, 'missing'); assert.match(s['relay-vm'].details, /Waits for Relay's Lima/);
  s = byId(await detect(macHost({ commands: { [`${LIMACTL} list --json`]: ok('{"name":"relay-sandbox","status":"Stopped"}\n') } }), PREFS(), MAC_PATHS));
  assert.equal(s['relay-vm'].status, 'ok'); assert.match(s['relay-vm'].details, /stopped/);
  s = byId(await detect(macHost({ commands: { [`${LIMACTL} list --json`]: ok('{"name":"default","status":"Running"}\n') } }), PREFS(), MAC_PATHS));
  assert.equal(s['relay-vm'].status, 'missing', 'the user\'s own "default" Lima VM doesn\'t count');
  const msHost = macHost();
  let c = await detect(msHost, PREFS({ macEngine: 'microsandbox' }), MAC_PATHS);
  s = byId(c);
  assert.equal(s['relay-vm'].status, 'ok'); assert.equal(s['relay-vm'].version, '0.2.6');
  assert.equal(s.lima.status, 'not-applicable'); assert.equal(s.rosetta.status, 'not-applicable');
  assert.deepEqual(c.installOrder, ['os', 'virtualization', 'relay-vm']);
  assert.ok(!keys(msHost).some(k => k.includes('limactl')));
  s = byId(await detect(macHost({ arch: 'x64', commands: { 'sysctl -n machdep.cpu.brand_string': ok('Intel(R) Core(TM) i9\n') } }), PREFS({ macEngine: 'microsandbox' }), MAC_PATHS));
  assert.equal(s['relay-vm'].status, 'unsupported'); assert.match(s['relay-vm'].details, /Apple silicon/);
  s = byId(await detect(macHost({ arch: 'x64', commands: { 'sysctl -n machdep.cpu.brand_string': ok('Intel(R) Core(TM) i9\n') } }), PREFS(), MAC_PATHS));
  assert.equal(s.rosetta.status, 'not-applicable'); assert.equal(s.lima.status, 'ok');
  s = byId(await detect(macHost({ commands: { 'sw_vers -productVersion': ok('12.7.6\n') } }), PREFS(), MAC_PATHS));
  assert.equal(s.os.status, 'unsupported');
  c = await detect(macHost({ existing: ['/Applications/Docker.app'] }), PREFS(), MAC_PATHS);
  assert.deepEqual(c.dockerDesktop, { installed: true, running: false }); assert.equal(byId(c)['docker-desktop'].status, 'ok');
  s = byId(await detect(macHost({ missing: ['/Library/Apple/usr/libexec/oah/libRosettaRuntime'] }), PREFS(), MAC_PATHS));
  assert.equal(s.rosetta.status, 'missing'); assert.equal(s.rosetta.required, false);
}
{
  const c = await detect(fakeHost({ platform: 'freebsd', release: '14.1-RELEASE' }));
  assert.equal(byId(c).os.status, 'unsupported'); assert.equal(c.platform, 'other'); assert.deepEqual(c.installOrder, ['os']);
}

// ---- 6. The real command runner (runs only node itself) ----
assert.deepEqual(await sb.runCommand('relay-definitely-not-a-binary', ['--version']), { kind: 'not-found' });
assert.deepEqual(await sb.runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 300 }), { kind: 'timeout' });
assert.deepEqual(await sb.runCommand(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)']), { kind: 'failed', code: 3, stdout: 'out', stderr: 'err' });
assert.deepEqual(await sb.runCommand(process.execPath, ['-e', 'process.stdout.write(process.env.LIMA_HOME)'], { env: { LIMA_HOME: '/relay/lima' } }), { kind: 'ok', stdout: '/relay/lima', stderr: '' });
assert.equal(sb.PROBE_TIMEOUT_MS, 10_000, 'spec §4: 10 s per probe');
assert.equal(sb.which(fakeHost({ platform: 'linux', release: '6', existing: ['/usr/bin/newuidmap'] }), 'newuidmap'), '/usr/bin/newuidmap');

cleanup();
console.log(`PASS: sandbox detection. Parsers; Linux rootless and rootful-sysbox, Windows (relay-sandbox only) and macOS (bundled Lima/microsandbox) from mocked output (${scenarios.linux}/${scenarios.win32}/${scenarios.darwin} scenarios), Docker Desktop as an opt-in engine, all probes read-only; the real runner. No installs, prompts or Docker calls.`);
