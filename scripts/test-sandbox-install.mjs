// Sandbox installs, saved runs, the IPC contract and the box security policy. Live paths use a fake spawner and a fake
// probe host: no real install, elevation prompt, registry write, VM start or Docker command ever runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import {
  sb, bundle, dir, ok, failed, DOCKER_INFO, ROOTLESS_INFO, SYSBOX, RUNSC, OS_RELEASE, CPUINFO, WSL_VERSION, WSL_LIST, DOCKER_INFO_CMD, PS_KEY, HYPERVISOR, IN_VM,
  fakeHost, keys, PREFS, PATHS, validateChecklist, cleanup,
} from './sandbox-fixtures.mjs';

const PLATFORMS = ['linux', 'win32', 'darwin', 'other'];
const home = p => p === 'win32' ? 'C:\\Users\\josh' : p === 'darwin' ? '/Users/josh' : '/home/josh';
const ALL_PREREQS = { uidmap: true, subuid: true, subgid: true, userns: true, apparmorRestricted: false, systemdUser: true, linger: true };
const ctx = (platform, { prefs: prefPatch, paths: pathPatch, ...o } = {}) => {
  const host = { platform, home: home(platform), env: { XDG_RUNTIME_DIR: '/run/user/1000', LOCALAPPDATA: 'C:\\Users\\josh\\AppData\\Local' }, uid: 1000 };
  return { platform, arch: 'x64', user: 'josh', home: home(platform), linuxPackageManager: 'apt', linuxPrereqs: ALL_PREREQS, ...o, prefs: PREFS(prefPatch), paths: sb.relayPaths(host, PATHS(pathPatch)) };
};
const runs = plan => plan.commands.filter(c => c.kind === 'run');
const text = plan => JSON.stringify(plan);

// ---- 1. Plans: what each step would run, per OS and mode ----
for (const platform of PLATFORMS) for (const linuxMode of sb.SANDBOX_LINUX_MODES) for (const macEngine of sb.SANDBOX_MAC_ENGINES) for (const id of sb.SANDBOX_STEP_IDS) {
  const plan = sb.installPlan(id, ctx(platform, { prefs: { linuxMode, macEngine } }));
  assert.equal(plan.actionId, id); assert.ok(plan.title); assert.ok(plan.commands.length, `${platform}/${id}`);
  assert.ok(['none', 'reboot', 'relogin'].includes(plan.restart));
  const t = text(plan);
  assert.doesNotMatch(t, /\bbrew\b/, 'no Homebrew');
  assert.doesNotMatch(t, /context (use|create)/, 'never changes the user\'s Docker context');
  assert.doesNotMatch(t, /id -nu 1000|--no-launch|Ubuntu-24\.04/, 'never the user\'s distro or a --no-launch distro');
  assert.doesNotMatch(t, /\/\.lima\b/, 'never ~/.lima');
  for (const c of runs(plan)) {
    assert.ok(c.argv.every(a => typeof a === 'string'));
    if (c.elevate && platform === 'linux') assert.ok(path.posix.isAbsolute(c.argv[0]), 'pkexec gets an absolute program path');
    if (platform === 'win32' && c.argv.includes('--distribution')) {
      assert.deepEqual(c.argv.slice(0, 5), ['wsl.exe', '--distribution', 'relay-sandbox', '--user', 'root']);
      assert.equal(c.elevate, false, 'root inside relay-sandbox needs no UAC');
    }
  }
}
{ // Linux rootless: per-user Docker, no docker group, elevation only for missing prerequisites.
  const all = sb.installPlan('docker', ctx('linux'));
  assert.equal(runs(all).some(c => c.elevate), false, 'prerequisites met → no admin prompt');
  assert.doesNotMatch(text(all), /usermod|docker\.io|docker group/);
  assert.equal(all.consent, undefined); assert.equal(all.restart, 'none');
  const setup = runs(all).at(-1);
  assert.equal(setup.argv[0], '/home/josh/.local/share/relay/docker/bin/dockerd-rootless-setuptool.sh'); assert.deepEqual(setup.argv.slice(1), ['install', '--skip-iptables']);
  assert.match(setup.env.PATH, /^\/home\/josh\/\.local\/share\/relay\/docker\/bin:/);
  const missing = sb.installPlan('docker', ctx('linux', { linuxPrereqs: { ...ALL_PREREQS, uidmap: false, subuid: false, linger: false, apparmorRestricted: true } }));
  const elevated = runs(missing).filter(c => c.elevate);
  assert.equal(elevated.length, 1, 'one password prompt for all prerequisites');
  assert.match(elevated[0].argv[2], /apt-get install -y uidmap dbus-user-session/);
  assert.match(elevated[0].argv[2], /\/etc\/subuid/); assert.doesNotMatch(elevated[0].argv[2], /\/etc\/subgid/);
  assert.match(elevated[0].argv[2], /loginctl enable-linger "\$1"/); assert.match(elevated[0].argv[2], /apparmor_parser/);
  assert.deepEqual(elevated[0].argv.slice(-2), ['josh', '/home/josh/.local/share/relay/docker'], 'user input passed as $1/$2, never in the script');
  assert.equal(sb.installPlan('docker', ctx('linux', { linuxPackageManager: undefined, linuxPrereqs: { ...ALL_PREREQS, uidmap: false } })).commands[0].kind, 'manual');
  assert.deepEqual(runs(sb.installPlan('docker-daemon', ctx('linux')))[0].argv, ['systemctl', '--user', 'enable', '--now', 'docker']);
  assert.equal(sb.installPlan('sysbox', ctx('linux')).commands[0].kind, 'manual', 'Sysbox isn\'t used with rootless Docker');
  // gVisor rootless: the per-user daemon.json, --ignore-cgroups, never /etc/docker or `runsc install`.
  const gv = sb.installPlan('gvisor', ctx('linux'));
  assert.doesNotMatch(text(gv), /\/etc\/docker|runsc install/);
  assert.equal(runs(gv).some(c => c.elevate), false);
  const merge = gv.commands.find(c => c.kind === 'json-merge');
  assert.equal(merge.file, '/home/josh/.config/docker/daemon.json');
  assert.deepEqual(merge.merge, { runtimes: { runsc: { path: '/home/josh/.local/share/relay/gvisor/runsc', runtimeArgs: ['--ignore-cgroups'] } } });
  assert.deepEqual(runs(gv).at(-1).argv, ['systemctl', '--user', 'restart', 'docker']);
}
{ // Linux rootful + Sysbox: the docker group needs consent and a sign-out; KVM is optional and also needs a sign-out.
  const rootful = o => ctx('linux', { prefs: { linuxMode: 'rootful-sysbox' }, ...o });
  const d = sb.installPlan('docker', rootful({ user: 'x"; rm -rf / #' }));
  assert.equal(d.consent, 'docker-group'); assert.equal(d.restart, 'relogin');
  assert.equal(runs(d)[0].argv.at(-1), 'x"; rm -rf / #'); assert.doesNotMatch(runs(d)[0].argv[2], /rm -rf/);
  const inGroup = sb.installPlan('docker', rootful({ inDockerGroup: true }));
  assert.equal(inGroup.consent, undefined); assert.equal(inGroup.restart, 'none'); assert.doesNotMatch(text(inGroup), /usermod/);
  assert.match(text(sb.installPlan('gvisor', rootful())), /runsc install/, 'rootful gVisor registers with the system daemon');
  const sysbox = sb.installPlan('sysbox', rootful({ arch: 'arm64' }));
  const sysboxDl = sysbox.commands.find(c => c.kind === 'download');
  assert.equal(sysboxDl.pin, sb.SYSBOX_DEB.aarch64); assert.equal(path.basename(sysboxDl.file), 'sysbox-ce_0.7.1.linux_arm64.deb');
  assert.ok(sysbox.commands.indexOf(sysboxDl) < sysbox.commands.indexOf(runs(sysbox)[0]), 'downloaded and verified before the install runs');
  assert.equal(runs(sysbox)[0].argv.at(-1), sysboxDl.file, 'the root script gets the verified file');
  assert.match(runs(sysbox)[0].argv[2], new RegExp(`^set -e; d=\\$\\(mktemp -d\\); install -m 0644 "\\$1" "\\$d/sysbox\\.deb"; echo "${sb.SYSBOX_DEB.aarch64.sha256}  \\$d/sysbox\\.deb" \\| sha256sum -c -; apt-get install -y "\\$d/sysbox\\.deb"; systemctl enable --now sysbox`), 'root re-checks the hash after copying, before installing');
  assert.equal(sb.installPlan('sysbox', rootful({ linuxPackageManager: 'dnf' })).commands[0].kind, 'manual');
  assert.equal(sb.installPlan('virtualization', ctx('linux')).restart, 'relogin');
}
{ // Windows: WSL with UAC + restart, then Relay's own distro (no UAC), Linux-side steps inside it as root.
  const wsl = sb.installPlan('wsl', ctx('win32'));
  assert.equal(wsl.restart, 'reboot'); assert.ok(runs(wsl).every(c => c.elevate));
  assert.deepEqual(runs(wsl).map(c => c.argv.join(' ')), ['wsl.exe --install --no-distribution', 'wsl.exe --update']);
  const vm = sb.installPlan('relay-vm', ctx('win32', { paths: { userData: 'C:\\Users\\josh\\AppData\\Roaming\\Relay', resources: 'C:\\Program Files\\Relay\\resources' } }));
  assert.deepEqual(runs(vm)[0].argv, ['wsl.exe', '--import', 'relay-sandbox', 'C:\\Users\\josh\\AppData\\Local\\Relay\\wsl\\relay-sandbox', 'C:\\Users\\josh\\AppData\\Roaming\\Relay\\sandbox\\cache\\ubuntu-24.04.4.wsl', '--version', '2']);
  assert.equal(vm.commands[0].kind, 'download'); assert.equal(vm.commands[0].pin, sb.UBUNTU_WSL.x86_64);
  assert.doesNotMatch(text(vm), /relay-sandbox-init|resources.*rootfs/);
  const repair = sb.installPlan('relay-vm', { ...ctx('win32'), wslDistroExists: true });
  assert.ok(!repair.commands.some(c => c.kind === 'download' || c.argv?.includes('--import')), 'retry configures an existing import instead of importing again');
  assert.equal(runs(vm).some(c => c.elevate), false); assert.equal(vm.minFreeGb, 6);
  const docker = sb.installPlan('docker', ctx('win32'));
  assert.doesNotMatch(text(docker), /usermod/, 'Relay talks to Docker as root in the VM; no group');
  assert.equal(sb.installPlan('virtualization', ctx('win32')).restart, 'reboot');
}
{ // macOS: bundled engines, Relay's LIMA_HOME, Rosetta through the admin prompt.
  const vm = sb.installPlan('relay-vm', ctx('darwin', { paths: { userData: '/Users/josh/Library/Application Support/Relay', resources: '/Applications/Relay.app/Contents/Resources' } }));
  assert.deepEqual(runs(vm)[0].argv, ['/Applications/Relay.app/Contents/Resources/lima/bin/limactl', 'create', '--name=relay-sandbox', '--tty=false', '/Applications/Relay.app/Contents/Resources/lima/relay-sandbox.yaml']);
  assert.ok(runs(vm).every(c => c.env.LIMA_HOME === '/Users/josh/Library/Application Support/Relay/lima' && !c.elevate));
  assert.equal(sb.installPlan('lima', ctx('darwin')).commands[0].kind, 'manual', 'bundled with Relay, never installed separately');
  assert.match(runs(sb.installPlan('relay-vm', ctx('darwin', { prefs: { macEngine: 'microsandbox' } })))[0].argv[0], /microsandbox\/bin\/msb$/);
  const rosetta = sb.installPlan('rosetta', { ...ctx('darwin'), arch: 'arm64' });
  assert.deepEqual(runs(rosetta)[0], { kind: 'run', label: 'Install Rosetta from Apple', argv: ['/usr/sbin/softwareupdate', '--install-rosetta', '--agree-to-license'], elevate: true });
  assert.equal(sb.installPlan('docker-desktop', ctx('darwin')).commands[0].kind, 'manual', 'Relay never installs Docker Desktop');
}

// ---- 2. Elevation and the box engine ----
{
  assert.deepEqual(sb.elevate('linux', ['/bin/sh', '-c', 'echo hi'], ''), { argv: ['pkexec', '/bin/sh', '-c', 'echo hi'] });
  // Windows: the elevated command travels as -EncodedCommand (no script file, no execution-policy bypass); its log
  // goes into the private per-run folder.
  const priv = path.join(dir, "o'brien private");
  const win = sb.elevate('win32', ['dism.exe', '/online', "it's"], priv);
  assert.deepEqual(win.argv.slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command']);
  const launcher = win.argv.at(-1);
  assert.doesNotMatch(win.argv.join(' '), /ExecutionPolicy|Bypass|-File\b|\.ps1/);
  const m = /^\$p = Start-Process -FilePath 'powershell\.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','([A-Za-z0-9+/=]+)'; exit \$p\.ExitCode$/.exec(launcher);
  assert.ok(m, launcher);
  const inner = Buffer.from(m[1], 'base64').toString('utf16le');
  assert.equal(win.logFile, path.join(priv, 'output.log'));
  assert.equal(inner, `& 'dism.exe' '/online' 'it''s' *>&1 | ForEach-Object { "$_" } | Out-File -LiteralPath ${sb.psQuote(path.join(priv, 'output.log'))} -Append -Encoding utf8; exit $LASTEXITCODE`);
  assert.equal(sb.encodePowerShell('é'), Buffer.from('é', 'utf16le').toString('base64'));
  // Windows' 32,767-character command line: refuse rather than send a truncated command.
  assert.ok(sb.windowsCommandLineLength(win.argv) < sb.MAX_WINDOWS_COMMAND_LINE);
  assert.throws(() => sb.elevate('win32', ['wsl.exe', 'x'.repeat(12_000)], priv), /too long for Windows .* limit is 32000/);
  assert.doesNotThrow(() => sb.elevate('win32', ['wsl.exe', 'x'.repeat(8_000)], priv));
  // The folder lock-down: the current user's SID and SYSTEM only, inheritance removed.
  assert.equal(sb.parseWhoamiSid('"desktop-1\\josh","S-1-5-21-1004336348-1177238915-682003330-1001"\r\n'), 'S-1-5-21-1004336348-1177238915-682003330-1001');
  assert.equal(sb.parseWhoamiSid('ERROR: Access is denied.'), undefined);
  const aclCalls = [];
  const aclRun = results => async (cmd, args) => { aclCalls.push([cmd, ...args]); return results[cmd]; };
  await sb.lockDownWindowsDir('C:\\R\\relay-elevated-x', aclRun({ whoami: ok('"pc\\josh","S-1-5-21-1-2-3-1001"\n'), icacls: ok('processed 1 files') }));
  assert.deepEqual(aclCalls, [['whoami', '/user', '/fo', 'csv', '/nh'], ['icacls', 'C:\\R\\relay-elevated-x', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']]);
  await assert.rejects(sb.lockDownWindowsDir('C:\\x', aclRun({ whoami: failed('', 'denied') })), /security ID/);
  await assert.rejects(sb.lockDownWindowsDir('C:\\x', aclRun({ whoami: ok('"pc\\josh","S-1-5-21-9"'), icacls: failed('', 'no', 5) })), /icacls exited with code 5/);
  const mac = sb.elevate('darwin', ['/usr/sbin/softwareupdate', '--install-rosetta'], '');
  assert.equal(mac.argv[2], 'do shell script "/usr/sbin/softwareupdate --install-rosetta 2>&1" with administrator privileges');
  assert.deepEqual(sb.elevationFailure('linux', 126, ''), { code: 'ELEVATION_DENIED', message: 'You dismissed the permission prompt. Nothing was changed.' });
  assert.equal(sb.elevationFailure('linux', 127, '').code, 'ELEVATION_UNAVAILABLE');
  assert.equal(sb.elevationFailure('win32', 1223, '').code, 'ELEVATION_DENIED');
  assert.equal(sb.elevationFailure('win32', 1, 'The operation was canceled by the user.').code, 'ELEVATION_DENIED');
  assert.equal(sb.elevationFailure('darwin', 1, 'execution error: User canceled. (-128)').code, 'ELEVATION_DENIED');
  assert.equal(sb.elevationFailure('linux', 1, ''), undefined);
}
{
  const rp = (platform, o) => sb.relayPaths({ platform, home: home(platform), env: { XDG_RUNTIME_DIR: '/run/user/1000' }, uid: 1000 }, PATHS(o));
  const engines = [
    sb.boxEngine('linux', PREFS(), rp('linux')), sb.boxEngine('linux', PREFS({ linuxMode: 'rootful-sysbox' }), rp('linux')),
    sb.boxEngine('win32', PREFS(), rp('win32')), sb.boxEngine('darwin', PREFS(), rp('darwin')), sb.boxEngine('darwin', PREFS({ macEngine: 'microsandbox' }), rp('darwin')),
    sb.boxEngine('linux', PREFS({ engine: 'docker-desktop' }), rp('linux')),
  ];
  assert.deepEqual(engines[0].argv, ['/home/josh/.local/share/relay/docker/bin/docker', '--host', 'unix:///run/user/1000/docker.sock']);
  assert.deepEqual(engines[1].argv, ['docker', '--host', 'unix:///var/run/docker.sock']); assert.equal(engines[1].sysbox, true);
  assert.deepEqual(engines[2].argv, ['wsl.exe', '--distribution', 'relay-sandbox', '--user', 'root', '--exec', 'docker']);
  assert.equal(engines[3].env.LIMA_HOME, path.posix.join(PATHS().userData, 'lima'));
  assert.equal(engines[4].kind, 'microsandbox');
  assert.deepEqual(engines[5].argv, ['docker', '--context', 'desktop-linux'], 'Docker Desktop per call, never `docker context use`');
  for (const e of engines) assert.doesNotMatch(e.argv.join(' '), /context use/);
  assert.throws(() => sb.boxEngine('linux', PREFS(), sb.relayPaths({ platform: 'linux', home: '/home/josh', env: {} }, PATHS())), /XDG_RUNTIME_DIR/);
}

// ---- 3. Executing plans ----
const collect = () => { const events = []; return { events, emit: e => events.push(e), kinds: () => events.map(e => e.kind) }; };
const noSpawn = () => { throw new Error('dry run must not spawn'); };
const fakeChild = script => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { setImmediate(() => child.emit('close', null)); return true; };
  setImmediate(() => script(child));
  return child;
};
const noNetwork = async url => { throw new Error(`tests never touch the network (${url})`); };
const exec = (plan, o = {}) => { const out = collect(); return sb.executePlan(plan, { runId: 'r', platform: 'linux', dryRun: false, spawn: noSpawn, emit: out.emit, scratchDir: dir, now: () => 5, fetch: noNetwork, lockDown: async () => {}, ...o }).then(outcome => ({ outcome, ...out })); };
const plan = (commands, extra = {}) => ({ actionId: 'docker', title: 'T', commands, restart: 'none', ...extra });
{
  let r = await exec(sb.installPlan('docker', ctx('linux', { prefs: { linuxMode: 'rootful-sysbox' } })), { dryRun: true });
  assert.deepEqual(r.kinds(), ['start', 'progress', 'log', 'log', 'log', 'progress', 'log', 'progress', 'done']);
  assert.deepEqual(r.events.at(-1), { runId: 'r', actionId: 'docker', at: 5, kind: 'done', recheck: true, restart: 'relogin' });
  assert.deepEqual(r.outcome, { ok: true, restart: 'relogin' });
  r = await exec(sb.installPlan('docker', ctx('linux')), { dryRun: true });
  assert.ok(r.events.some(e => e.kind === 'log' && /would run: PATH=\/home\/josh\/\.local\/share\/relay\/docker\/bin:\/usr\/bin:\/bin HOME=\/home\/josh /.test(e.line)), 'env shown in the dry-run log');
  r = await exec(sb.installPlan('gvisor', ctx('linux')), { dryRun: true });
  assert.ok(r.events.some(e => /\[dry run\] would merge .*--ignore-cgroups.* into \/home\/josh\/\.config\/docker\/daemon\.json/.test(e.line ?? '')));
  // Disk space is checked before anything runs.
  r = await exec(plan([{ kind: 'run', label: 'x', argv: ['/bin/true'], elevate: false }], { minFreeGb: 6 }), { freeGb: 2.1 });
  assert.equal(r.events.at(-1).code, 'DISK_SPACE'); assert.match(r.events.at(-1).message, /about 6 GB free, and there's 2\.1 GB/);
  // finish() runs before done/error is sent.
  const order = [];
  await sb.executePlan(plan([]), { runId: 'f', platform: 'linux', dryRun: true, spawn: noSpawn, scratchDir: dir, emit: e => order.push(e.kind), finish: async () => { await new Promise(res => setTimeout(res, 5)); order.push('finish'); } });
  assert.deepEqual(order.slice(-2), ['finish', 'done']);
}
{ // json-merge keeps existing settings; invalid JSON is a CONFLICT, never overwritten.
  const file = path.join(dir, 'cfg', 'docker', 'daemon.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'log-level': 'warn', runtimes: { other: { path: '/x' } } }));
  let r = await exec(plan([{ kind: 'json-merge', label: 'm', file, merge: { runtimes: { runsc: { path: '/r', runtimeArgs: ['--ignore-cgroups'] } } } }]));
  assert.equal(r.outcome.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'log-level': 'warn', runtimes: { other: { path: '/x' }, runsc: { path: '/r', runtimeArgs: ['--ignore-cgroups'] } } });
  fs.writeFileSync(file, '{ broken');
  r = await exec(plan([{ kind: 'json-merge', label: 'm', file, merge: { a: 1 } }]));
  assert.equal(r.events.at(-1).code, 'CONFLICT'); assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
}
{ // Live with a fake spawner: pkexec wrapping, env, line streaming (\r progress too), error codes.
  const spawned = [];
  let r = await exec(sb.installPlan('docker-daemon', ctx('linux', { prefs: { linuxMode: 'rootful-sysbox' } })), {
    spawn: (argv, env) => { spawned.push([argv, env]); return fakeChild(c => { c.stdout.write('Reading pack'); c.stdout.write('age lists...\n10%\r50%\r100%\n'); c.stderr.write('W: warn'); setImmediate(() => c.emit('close', 0)); }); },
  });
  assert.deepEqual(spawned[0][0], ['pkexec', '/bin/sh', '-c', 'systemctl enable --now docker', 'sh']);
  assert.deepEqual(r.events.filter(e => e.kind === 'log').map(e => [e.stream, e.line]), [['stdout', 'Reading package lists...'], ['stdout', '10%'], ['stdout', '50%'], ['stdout', '100%'], ['stderr', 'W: warn']]);
  assert.equal(r.events.at(-1).kind, 'done');
  spawned.length = 0;
  await exec(plan([{ kind: 'run', label: 'env', argv: ['/x/setup.sh'], elevate: false, env: { PATH: '/home/josh/.local/share/relay/docker/bin:/usr/bin' } }]), { spawn: (argv, env) => { spawned.push([argv, env]); return fakeChild(c => c.emit('close', 0)); } });
  assert.match(spawned.at(-1)[1].PATH, /relay\/docker\/bin/, 'per-command env reaches the process');
  const fail = async (code, stderr, o = {}) => (await exec(o.plan ?? sb.installPlan('docker-daemon', ctx('linux', { prefs: { linuxMode: 'rootful-sysbox' } })), { platform: o.platform ?? 'linux', spawn: () => fakeChild(c => { if (stderr) c.stderr.write(stderr); setImmediate(() => c.emit('close', code)); }) })).events.at(-1);
  assert.equal((await fail(126)).code, 'ELEVATION_DENIED');
  assert.equal((await fail(127)).code, 'ELEVATION_UNAVAILABLE');
  assert.equal((await fail(100, 'E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1234')).code, 'PKG_MANAGER_BUSY');
  assert.equal((await fail(6, 'curl: (6) Could not resolve host: download.docker.com')).code, 'NETWORK');
  assert.equal((await fail(1, '', { plan: plan([{ kind: 'run', label: 'Thing', argv: ['x'], elevate: false }]) })).message, 'Thing didn\'t finish (x exited with code 1).');
  const wslPlan = sb.installPlan('wsl', ctx('win32'));
  const winDone = (await exec(wslPlan, { platform: 'win32', scratchDir: path.join(dir, 'w'), spawn: () => fakeChild(c => c.emit('close', 3010)) })).events.at(-1);
  assert.deepEqual([winDone.kind, winDone.restart], ['done', 'reboot'], 'exit 3010 = installed, restart required');
  assert.equal((await fail(1, 'The operation was canceled by the user.', { platform: 'win32', plan: wslPlan })).code, 'ELEVATION_DENIED');
  const noPkexec = await exec(sb.installPlan('docker-daemon', ctx('linux', { prefs: { linuxMode: 'rootful-sysbox' } })), { spawn: () => fakeChild(c => c.emit('error', Object.assign(new Error('spawn pkexec ENOENT'), { code: 'ENOENT' }))) });
  assert.equal(noPkexec.events.at(-1).code, 'ELEVATION_UNAVAILABLE');
}
{ // Windows UAC: a fresh private folder per command, locked down before anything runs, its log tailed, then removed.
  const scratchDir = path.join(dir, 'win');
  const locked = [];
  const decodeLog = argv => /-LiteralPath '([^']+)'/.exec(Buffer.from(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(argv.at(-1))[1], 'base64').toString('utf16le'))[1];
  const r = await exec(sb.installPlan('virtualization', ctx('win32')), { platform: 'win32', scratchDir, lockDown: async d => { locked.push(d); }, spawn: argv => {
    const log = decodeLog(argv);
    return fakeChild(c => {
      assert.equal(path.dirname(log), locked.at(-1), 'the log lives in the locked-down folder');
      assert.match(path.basename(path.dirname(log)), /^relay-elevated-[0-9a-f-]{36}$/, 'random folder name');
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.dirname(log)).mode & 0o777, 0o700);
      fs.writeFileSync(log, '\uFEFFDeployment Image Servicing\r\n');
      setTimeout(() => { fs.appendFileSync(log, 'The operation completed successfully.\r\n'); c.emit('close', 0); }, 300);
    });
  } });
  assert.equal(r.events[0].elevation, 'uac');
  assert.equal(locked.length, 1);
  assert.deepEqual(r.events.filter(e => e.kind === 'log' && e.stream === 'stdout').map(e => e.line), ['Deployment Image Servicing', 'The operation completed successfully.']);
  assert.deepEqual(fs.readdirSync(scratchDir), [], 'the private folder is deleted afterwards');
  // If the folder can't be locked down, nothing is elevated and the folder is still removed.
  const refused = await exec(sb.installPlan('virtualization', ctx('win32')), { platform: 'win32', scratchDir, lockDown: async () => { throw new Error('Couldn\'t restrict access to Relay\'s temporary folder.'); } });
  assert.equal(refused.events.at(-1).kind, 'error'); assert.match(refused.events.at(-1).message, /Couldn't restrict access.*Nothing was changed/);
  assert.deepEqual(fs.readdirSync(scratchDir), []);
  // Dry runs and previews never create a folder.
  const dry = await exec(sb.installPlan('wsl', ctx('win32')), { platform: 'win32', scratchDir: path.join(dir, 'win-dry'), dryRun: true });
  assert.ok(dry.events.some(e => /\[dry run\] as: powershell\.exe .*-EncodedCommand/.test(e.line ?? '')));
  assert.equal(fs.existsSync(path.join(dir, 'win-dry')), false);
}
{ // Verified downloads: hashed while streaming, moved into place only on a match, cached copies re-checked.
  const body = Buffer.from('pinned bytes\n');
  const goodPin = { url: 'https://downloads.example/x.tgz', sha256: createHash('sha256').update(body).digest('hex'), source: 'test' };
  const fetches = [];
  const fakeFetch = bytes => async url => { fetches.push(url); return new Response(bytes, { status: 200 }); };
  const file = path.join(dir, 'cache', 'x.tgz');
  const progress = [];
  assert.equal(await sb.downloadVerified(goodPin, file, async () => new Response(body, { headers: { 'content-length': String(body.length) } }), undefined, (...args) => progress.push(args)), 'downloaded');
  assert.deepEqual(progress.at(-1), [1, body.length, body.length], 'download progress reports real bytes');
  fetches.push(goodPin.url);
  assert.deepEqual(fs.readFileSync(file), body);
  assert.equal(await sb.downloadVerified(goodPin, file, fakeFetch(body)), 'cached'); assert.equal(fetches.length, 1, 'a verified cached file is reused');
  fs.writeFileSync(file, 'tampered');
  assert.equal(await sb.downloadVerified(goodPin, file, fakeFetch(body)), 'downloaded', 'a cached file with the wrong hash is fetched again');
  const wrong = path.join(dir, 'cache', 'y.tgz');
  await assert.rejects(sb.downloadVerified(goodPin, wrong, fakeFetch(Buffer.from('evil'))), e => e.code === 'CHECKSUM' && /expected/.test(e.message));
  assert.equal(fs.existsSync(wrong), false, 'a mismatched download never reaches its final path');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'cache')), ['x.tgz'], 'no partial files left behind');
  await assert.rejects(sb.downloadVerified({ ...goodPin, url: 'http://downloads.example/x.tgz' }, wrong, fakeFetch(body)), /only downloads over HTTPS/);
  await assert.rejects(sb.downloadVerified({ ...goodPin, sha256: 'latest' }, wrong, fakeFetch(body)), e => e.code === 'CHECKSUM');
  await assert.rejects(sb.downloadVerified(goodPin, wrong, async () => new Response('nope', { status: 503 })), e => e.code === 'NETWORK' && /HTTP 503/.test(e.message));
  await assert.rejects(sb.downloadVerified(goodPin, wrong, async () => { throw new TypeError('fetch failed'); }), e => e.code === 'NETWORK');
  assert.equal(await sb.sha256File(file), goodPin.sha256);
  // Through the executor: a bad download stops the plan before the command that would use it.
  const spawned = [];
  const r = await exec(plan([{ kind: 'download', label: 'dl', pin: goodPin, file: wrong }, { kind: 'run', label: 'install', argv: ['/bin/install-it'], elevate: false }]),
    { fetch: fakeFetch(Buffer.from('evil')), spawn: argv => { spawned.push(argv); return fakeChild(c => c.emit('close', 0)); } });
  assert.equal(r.events.at(-1).code, 'CHECKSUM'); assert.equal(spawned.length, 0, 'nothing installs after a failed check');
}
if (process.platform !== 'win32') { // POSIX shell checks use /bin/sh and Unix file paths.
  const f = path.join(dir, 'shell-check.bin');
  fs.writeFileSync(f, 'payload');
  const pin = { url: `file://${f}`, sha256: createHash('sha256').update('payload').digest('hex'), source: 'test' };
  const sh = script => spawnSync('/bin/sh', ['-c', script, 'sh', f], { encoding: 'utf8' });
  let out = sh(`set -e; d=$(mktemp -d); ${sb.rootCopyVerifiedSh('$1', pin, '$d/copy')}; echo INSTALLED; rm -rf "$d"`);
  assert.equal(out.status, 0); assert.match(out.stdout, /INSTALLED/);
  out = sh(`set -e; d=$(mktemp -d); ${sb.rootCopyVerifiedSh('$1', { ...pin, sha256: '0'.repeat(64) }, '$d/copy')}; echo INSTALLED`);
  assert.notEqual(out.status, 0); assert.doesNotMatch(out.stdout, /INSTALLED/, 'a wrong hash stops before the install');
  out = sh(`set -e; d=$(mktemp -d); ${sb.rootCopyVerifiedSh('/nonexistent/file', pin, '$d/copy')}; echo INSTALLED`);
  assert.notEqual(out.status, 0); assert.doesNotMatch(out.stdout, /INSTALLED/, 'a failed copy stops before the install');
  if (spawnSync('curl', ['--version']).status === 0) {
    out = sh(`set -e; d=$(mktemp -d); ${sb.fetchVerifiedSh(pin, '$d/dl')}; echo INSTALLED; rm -rf "$d"`);
    assert.equal(out.status, 0); assert.match(out.stdout, /INSTALLED/);
    out = sh(`set -e; d=$(mktemp -d); ${sb.fetchVerifiedSh({ ...pin, url: 'file:///nonexistent' }, '$d/dl')}; echo INSTALLED`);
    assert.notEqual(out.status, 0); assert.doesNotMatch(out.stdout, /INSTALLED/, 'a failed download stops before the install');
  }
}
{ // The pins themselves: exact versions, HTTPS, real-looking SHA-256s, a documented source, no "latest".
  assert.equal(sb.ALL_PINS.length, 10);
  for (const p of sb.ALL_PINS) {
    assert.match(p.url, /^https:\/\/(download\.docker\.com|releases\.ubuntu\.com|cdimage\.ubuntu\.com|github\.com\/(nestybox\/sysbox|google\/gvisor)\/releases\/download)\//);
    assert.doesNotMatch(p.url, /latest/i);
    assert.match(p.sha256, /^[0-9a-f]{64}$/);
    assert.ok(p.source.length > 20);
  }
  assert.equal(new Set(sb.ALL_PINS.map(p => p.sha256)).size, 10, 'no copy-pasted checksums');
  assert.match(sb.DOCKER_STATIC.x86_64.docker.url, new RegExp(`/x86_64/docker-${sb.DOCKER_STATIC_VERSION.replace(/\./g, '\\.')}\\.tgz$`));
  assert.match(sb.DOCKER_STATIC.aarch64.rootlessExtras.url, /\/aarch64\/docker-rootless-extras-29\.9\.2\.tgz$/);
  assert.match(sb.SYSBOX_DEB.x86_64.url, /\/v0\.7\.1\/sysbox-ce_0\.7\.1\.linux_amd64\.deb$/);
  assert.match(sb.GVISOR_TARBALL.aarch64.url, /\/release-20261019\.0\/gvisor-aarch64\.tar\.bz2$/);
  assert.match(sb.DOCKER_STATIC.x86_64.docker.source, /^Not published by Docker/, 'the computed Docker hashes say so');
  assert.match(sb.SYSBOX_DEB.x86_64.source, /^Official/); assert.match(sb.GVISOR_TARBALL.x86_64.source, /^Official/);
  // Every plan that downloads uses a pinned file, verifies it first, and the next step uses that verified file.
  for (const [mode, id] of [['rootless', 'docker'], ['rootless', 'gvisor'], ['rootful-sysbox', 'sysbox'], ['rootful-sysbox', 'gvisor']]) {
    for (const arch of ['x64', 'arm64']) {
      const p = sb.installPlan(id, ctx('linux', { prefs: { linuxMode: mode }, arch }));
      const dls = p.commands.filter(c => c.kind === 'download');
      assert.ok(dls.length, `${mode}/${id}/${arch} downloads`);
      for (const d of dls) {
        assert.ok(sb.ALL_PINS.includes(d.pin));
        const user = p.commands.find((c, i) => i > p.commands.indexOf(d) && c.kind === 'run' && c.argv.includes(d.file));
        assert.ok(user, `${mode}/${id}: a later step uses ${d.file}`);
        if (user.elevate) assert.ok(user.argv[2].includes(`echo "${d.pin.sha256}  `), 'root re-verifies after copying');
      }
    }
  }
  for (const id of ['sysbox', 'gvisor']) {
    const script = runs(sb.installPlan(id, ctx('win32')))[0].argv.at(-1);
    const pin = id === 'sysbox' ? sb.SYSBOX_DEB.x86_64 : sb.GVISOR_TARBALL.x86_64;
    assert.ok(script.startsWith('set -e; '));
    assert.ok(script.indexOf(`sha256sum -c -`) < script.search(/apt-get install|tar -xjf/), `${id} in relay-sandbox: checked before it's installed`);
    assert.ok(script.includes(pin.url) && script.includes(pin.sha256));
  }
  assert.equal(sb.installPlan('gvisor', ctx('linux', { arch: 'ppc64' })).commands[0].kind, 'manual', 'no pinned build → no download');
}

// ---- 4. The service: preferences, consent, saved runs, resume, the Windows VM, the test ----
const RL = '/home/josh/.local/share/relay';
const linuxHost = (o = {}) => fakeHost({
  platform: 'linux', release: '6.8.0-45-generic', env: { XDG_RUNTIME_DIR: '/run/user/1000', XDG_CONFIG_HOME: path.join(dir, 'xdg', String(Math.random()).slice(2)) },
  files: { '/etc/os-release': OS_RELEASE, '/proc/cpuinfo': CPUINFO('vmx'), '/etc/subuid': 'josh:100000:65536\n', '/etc/subgid': 'josh:100000:65536\n', '/etc/group': 'docker:x:998:\n', ...o.files },
  existing: ['/usr/bin/newuidmap', '/usr/bin/newgidmap', '/var/lib/systemd/linger/josh', ...(o.existing ?? [])],
  commands: { 'systemctl --user is-system-running': ok('running\n'), 'id -nG': ok('josh\n'), ...o.commands },
});
let profiles = 0;
const service = (o = {}) => {
  const host = o.host ?? linuxHost();
  const paths = PATHS({ userData: path.join(dir, `profile-${++profiles}`), ...o.paths });
  return { host, paths, svc: new sb.SandboxService({ host, paths, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn, now: () => 1_000_000, bootTime: () => 500_000, ...o.opts }) };
};
const settle = async (svc, events) => { for (let i = 0; i < 100 && !events.some(e => e.kind === 'done' || e.kind === 'error'); i++) await new Promise(r => setTimeout(r, 5)); };
const watch = svc => { const events = []; svc.onEvent(e => events.push(e)); return events; };
const settleSetup = async svc => {
  for (let i = 0; i < 300 && svc.getSetupProgress()?.phase === 'running'; i++) await new Promise(r => setTimeout(r, 5));
  assert.notEqual(svc.getSetupProgress()?.phase, 'running', 'setup finishes within the fake-run budget');
  return svc.getSetupProgress();
};
{ // One-click preview drives all required Windows steps, but downloads and installs nothing.
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('')),
  } });
  const { svc } = service({ host });
  const events = watch(svc);
  await svc.startSetup();
  await assert.rejects(svc.startSetup(), /already running/);
  await assert.rejects(svc.install('docker'), /already running/);
  assert.equal((await settleSetup(svc)).phase, 'preview');
  assert.deepEqual(events.filter(e => e.kind === 'start').map(e => e.actionId), ['relay-vm', 'docker', 'docker-daemon']);
  assert.equal(await svc.getState(), null);
  assert.ok(events.some(e => e.kind === 'setup' && e.progress.title === 'Download Ubuntu from Canonical'));
}
{ // Existing Relay guest: sequential live setup installs Docker, starts it, and checks the result.
  let installed = false, running = false;
  const spawned = [];
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION),
    'wsl.exe --list --verbose': ok(WSL_LIST('  relay-sandbox Running 2')),
    [IN_VM('cat /etc/relay-sandbox-version')]: ok('0.1.0'), [IN_VM('/bin/true')]: ok(''),
    [IN_VM('docker --version')]: () => installed ? ok('Docker version 27.3.1') : { kind: 'not-found' },
    [IN_VM('docker info --format {{json .}}')]: () => running ? ok(DOCKER_INFO()) : failed('', 'Cannot connect to the Docker daemon'),
  } });
  const { svc } = service({ host, opts: { mode: 'live', spawn: argv => {
    spawned.push(argv.join(' '));
    return fakeChild(c => { if (argv.includes('infinity')) return;
      if (argv.some(x => x.includes('apt-get install'))) installed = true;
      if (argv.some(x => x.includes('systemctl enable --now docker'))) running = true;
      c.emit('close', 0);
    });
  } } });
  await svc.startSetup();
  assert.equal((await settleSetup(svc)).phase, 'ready');
  assert.equal((await svc.checklist()).ready, true);
  assert.equal(spawned.filter(x => x.includes('apt-get install')).length, 1);
  assert.ok(spawned.findIndex(x => x.includes('apt-get install')) < spawned.findIndex(x => x.includes('systemctl enable --now docker')));
  svc.dispose();
}
{ // Unsupported firmware is explained without trying commands.
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: ok(JSON.stringify({ VirtualizationFirmwareEnabled: false, VMMonitorModeExtensions: false, HypervisorPresent: false })),
    'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('')),
  } });
  const { svc } = service({ host, opts: { mode: 'live', spawn: noSpawn } });
  await svc.startSetup();
  assert.equal((await settleSetup(svc)).phase, 'error', 'unsupported firmware is explained without trying commands');
}
{ // A Windows feature install pauses for reboot; another click cannot bypass that pause.
  let spawned = 0;
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: failed('', 'Cannot read virtualization'), 'wsl.exe --version': ok(WSL_VERSION),
    'wsl.exe --list --verbose': ok(WSL_LIST('')), 'reg.exe add*': ok(''),
  } });
  const { svc } = service({ host, opts: { mode: 'live', lockDown: async () => {}, spawn: () => {
    spawned++; return fakeChild(c => c.emit('close', 3010));
  } } });
  await svc.startSetup();
  assert.equal((await settleSetup(svc)).phase, 'paused');
  assert.match(svc.getSetupProgress().title, /Restart your computer/);
  assert.equal((await svc.getState()).phase, 'awaiting-reboot');
  await svc.startSetup();
  assert.equal((await settleSetup(svc)).phase, 'paused');
  assert.equal(spawned, 1, 'no install is repeated until the computer restarts');
}
{ // A damaged Linux download fails before import, with recoverable saved progress.
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('')),
  } });
  const { svc } = service({ host, opts: { mode: 'live', spawn: noSpawn, fetch: async () => new Response('corrupted') } });
  await svc.startSetup();
  assert.equal((await settleSetup(svc)).phase, 'error');
  assert.match(svc.getSetupProgress().title, /download was damaged/);
  assert.equal((await svc.getState()).steps['relay-vm'].status, 'failed');
  assert.equal((await svc.resume()).next, 'relay-vm');
}
{ // Cancelling a one-click preview stops the sequence; it never reports ready.
  const { svc } = service({ opts: { dryRunDelayMs: 100 } });
  const started = await svc.startSetup();
  svc.cancel(started.runId);
  assert.equal((await settleSetup(svc)).phase, 'cancelled');
}
{ // Windows: missing distro blocks guest installs before spawning or changing the saved run.
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('')),
  } });
  const { svc, paths } = service({ host, opts: { mode: 'live', spawn: noSpawn } });
  const checklist = await svc.checklist();
  assert.match(checklist.steps.find(s => s.id === 'relay-vm').details, /downloads Ubuntu from Canonical/);
  assert.deepEqual(sb.sandboxInstallBlockers(checklist.steps, 'docker').map(s => s.id), ['relay-vm']);
  await assert.rejects(svc.install('docker'), /prerequisites first/);
  await assert.rejects(svc.install('docker-daemon'), /prerequisites first/);
  assert.match(JSON.stringify(await svc.getCommands('relay-vm')), /download.*releases.ubuntu.com/);
  assert.equal(await svc.getState(), null, 'blocked installs save no run and spawn no commands');
  const file = path.join(paths.userData, 'sandbox', 'setup-state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runId: 'old', createdAt: 1, updatedAt: 1,
    appVersion: '0.1.0', platform: 'win32', engine: 'relay', phase: 'error', queue: ['relay-vm', 'docker'],
    optionalChosen: [], optionalSkipped: [], steps: { docker: { status: 'failed', attempts: 1 } } }));
  const resumed = await svc.resume();
  assert.equal(resumed.next, 'relay-vm', 'resume repairs the missing distro before retrying Docker');
}
{ // Defaults (Q4 rootless, Q5 Lima, Relay's engine), switching, validation, persistence.
  const { svc, paths } = service();
  assert.equal(svc.mode, 'dry-run');
  assert.deepEqual(svc.preferences(), { engine: 'relay', linuxMode: 'rootless', macEngine: 'lima' });
  assert.deepEqual(sb.DEFAULT_PREFERENCES, { engine: 'relay', linuxMode: 'rootless', macEngine: 'lima' });
  svc.setPreferences({ linuxMode: 'rootful-sysbox' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(paths.userData, 'sandbox', 'preferences.json'), 'utf8')).linuxMode, 'rootful-sysbox');
  assert.equal((await svc.checklist()).preferences.linuxMode, 'rootful-sysbox');
  assert.throws(() => svc.setPreferences({ linuxMode: 'yolo' }), /Unknown Linux mode/);
  assert.throws(() => svc.setPreferences({ macEngine: 'orbstack' }), /Unknown macOS engine/);
  await assert.rejects(svc.chooseEngine('docker-desktop'), /isn't installed/);
  const withDesktop = service({ host: linuxHost({ existing: ['/home/josh/.docker/desktop'] }) }).svc;
  assert.equal((await withDesktop.chooseEngine('docker-desktop')).preferences.engine, 'docker-desktop');
  assert.equal((await withDesktop.chooseEngine('relay')).engineExclusive, true);
}
{ // Consent is enforced by the backend, not only the UI; unsupported steps are refused; one install at a time.
  const { svc } = service();
  svc.setPreferences({ linuxMode: 'rootful-sysbox' });
  await assert.rejects(svc.install('docker'), /explicit consent first \(docker-group\)/);
  await assert.rejects(svc.install('docker', { consent: [] }), /explicit consent/);
  const events = watch(svc);
  const started = await svc.install('docker', { consent: ['docker-group'] });
  assert.equal(started.dryRun, true);
  await assert.rejects(svc.install('sysbox'), /Another install is still running/);
  await settle(svc, events);
  assert.equal(events.at(-1).kind, 'done'); assert.equal(events.at(-1).restart, 'relogin');
  assert.equal(await svc.getState(), null, 'a dry run saves no setup state and registers no relaunch hook');
  const noSystemd = service({ host: linuxHost({ commands: { 'systemctl --user is-system-running': { kind: 'not-found' } } }) }).svc;
  await assert.rejects(noSystemd.install('docker'), /UNSUPPORTED: Rootless Docker needs a systemd user session/);
  const slow = service({ opts: { dryRunDelayMs: 40 } }).svc;
  const ev = watch(slow);
  const s2 = await slow.install('docker');
  slow.cancel('not-this-run'); slow.cancel(s2.runId);
  await settle(slow, ev);
  assert.deepEqual([ev.at(-1).kind, ev.at(-1).code, ev.at(-1).message], ['error', 'INTERRUPTED', 'Cancelled.']);
}
{ // Saved run (live, fake spawn): written atomically with 0600, steps tracked, queue in install order.
  const host = linuxHost({ existing: [`${RL}/docker/bin/dockerd-rootless.sh`], commands: { 'docker --version': ok('Docker version 29.9.2') } });
  const { svc, paths } = service({ host, opts: { mode: 'live', spawn: () => fakeChild(c => c.emit('close', 0)) } });
  const events = watch(svc);
  await svc.install('docker-daemon');
  await settle(svc, events);
  const file = path.join(paths.userData, 'sandbox', 'setup-state.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = await svc.getState();
  assert.equal(saved.schema, 1); assert.equal(saved.platform, 'linux'); assert.equal(saved.linuxMode, 'rootless'); assert.equal(saved.engine, 'relay');
  assert.equal(saved.steps['docker-daemon'].status, 'done'); assert.equal(saved.steps['docker-daemon'].attempts, 1); assert.equal(saved.phase, 'installing');
  assert.deepEqual(saved.queue, [], 'Docker is installed and docker-daemon completed; optional steps are not chosen');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /password|token|PATH=/i);
  await svc.discardRun();
  assert.equal(fs.existsSync(file), false); assert.equal(await svc.getState(), null);
  await assert.rejects(svc.resume(), /no saved sandbox setup/);
}
{ // Review finding 1: a dry run must not make resume skip a step. Reproduction: dry-run Docker, live run, resume.
  const host = linuxHost();
  const paths = PATHS({ userData: path.join(dir, 'repro-1') });
  const dry = new sb.SandboxService({ host, paths, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn });
  let ev = watch(dry);
  await dry.install('docker');
  await settle(dry, ev);
  assert.equal(ev.at(-1).kind, 'done', 'the dry run itself completes');
  assert.equal(fs.existsSync(path.join(paths.userData, 'sandbox', 'setup-state.json')), false, 'a dry run writes no setup state');
  const live = new sb.SandboxService({ host, paths, mode: 'live', dryRunDelayMs: 0, scratchDir: dir, spawn: () => fakeChild(c => c.emit('close', 0)) });
  ev = watch(live);
  await assert.rejects(live.install('docker-daemon'), /prerequisites first/);
  // Simulate Docker present at install time, then removed before resume.
  const originalExists = host.exists;
  const originalRun = host.run;
  host.exists = p => p === `${RL}/docker/bin/dockerd-rootless.sh` || originalExists(p);
  host.run = (cmd, args, opts) => cmd === 'docker' && args[0] === '--version' ? Promise.resolve(ok('Docker version 29.9.2')) : originalRun(cmd, args, opts);
  await live.install('docker-daemon');
  await settle(live, ev);
  host.exists = originalExists; host.run = originalRun;
  let r = await live.resume();
  assert.equal(r.checklist.steps.find(s => s.id === 'docker').status, 'missing');
  assert.equal(r.next, 'docker', 'resume goes to Docker, which detection says is missing');
  assert.notEqual(r.state.steps.docker?.status, 'done');
  assert.equal(r.state.steps['docker-daemon'].status, 'pending', 'a "done" step detection disagrees with is reopened');
  assert.deepEqual(r.state.queue, ['docker', 'docker-daemon']);
}
{ // State already corrupted by an older dry run is repaired on resume; "done" survives while a restart is pending or Relay couldn't look.
  const { svc, paths } = service();
  const file = path.join(paths.userData, 'sandbox', 'setup-state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const base = { schema: 1, runId: 'x', createdAt: 1, updatedAt: 1, appVersion: '0.1.0', platform: 'linux', engine: 'relay', queue: ['docker-daemon'], optionalChosen: [], optionalSkipped: [] };
  fs.writeFileSync(file, JSON.stringify({ ...base, phase: 'ready', steps: { docker: { status: 'done', attempts: 1, finishedAt: 1 } } }));
  let r = await svc.resume();
  assert.equal(r.state.steps.docker.status, 'pending'); assert.equal(r.next, 'docker'); assert.equal(r.state.phase, 'installing', 'a "ready" run that\'s missing a step isn\'t ready');
  fs.writeFileSync(file, JSON.stringify({ ...base, phase: 'awaiting-relogin', relogin: { requestedAt: 1, bootTimeAtRequest: 500_000 }, steps: { docker: { status: 'done', attempts: 1 } } }));
  r = await svc.resume();
  assert.equal(r.state.steps.docker.status, 'done', 'waiting for a sign-out: the change can\'t show yet'); assert.equal(r.next, undefined);
  // Windows with relay-sandbox stopped: Docker inside is "not-checked", which doesn't contradict "done".
  const winHost = fakeHost({ platform: 'win32', release: '10.0.22631', commands: { [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('  relay-sandbox     Stopped         2')) } });
  const win = new sb.SandboxService({ host: winHost, paths: PATHS({ userData: path.join(dir, 'repro-win') }), spawn: noSpawn });
  const wfile = path.join(dir, 'repro-win', 'sandbox', 'setup-state.json');
  fs.mkdirSync(path.dirname(wfile), { recursive: true });
  fs.writeFileSync(wfile, JSON.stringify({ ...base, platform: 'win32', phase: 'installing', steps: { docker: { status: 'done', attempts: 1 } } }));
  r = await win.resume();
  assert.equal(r.checklist.steps.find(s => s.id === 'docker').status, 'not-checked');
  assert.equal(r.state.steps.docker.status, 'done');
}
{ // A step left "running" (Relay quit or crashed) becomes INTERRUPTED; a copied profile or old schema is discarded.
  const { svc, paths } = service();
  const file = path.join(paths.userData, 'sandbox', 'setup-state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const base = { schema: 1, runId: 'x', createdAt: 1, updatedAt: 1, appVersion: '0.1.0', platform: 'linux', engine: 'relay', phase: 'installing', queue: ['docker'], optionalChosen: [], optionalSkipped: [] };
  fs.writeFileSync(file, JSON.stringify({ ...base, steps: { docker: { status: 'running', attempts: 1 } } }));
  const saved = await svc.getState();
  assert.equal(saved.phase, 'error'); assert.equal(saved.steps.docker.status, 'failed'); assert.equal(saved.steps.docker.lastError.code, 'INTERRUPTED');
  const r = await svc.resume();
  assert.equal(r.next, 'docker', 'resume at the failed step (screen 06c)'); assert.equal(r.state.phase, 'error');
  validateChecklist(assert, r.checklist);
  fs.writeFileSync(file, JSON.stringify({ ...base, platform: 'win32', steps: {} }));
  assert.equal(await svc.getState(), null); assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, JSON.stringify({ ...base, schema: 2, steps: {} }));
  assert.equal(await svc.getState(), null);
}
{ // Linux sign-out flow (live, fake spawn): autostart entry written, resumed in a new session, entry removed on resume.
  const host = linuxHost({ commands: { 'docker --version': ok('Docker version 27.3.1, build ce12230\n') } });
  const opts = { mode: 'live', spawn: () => fakeChild(c => c.emit('close', 0)), sessionId: '3' };
  const { svc, paths } = service({ host, opts });
  svc.setPreferences({ linuxMode: 'rootful-sysbox' });
  const events = watch(svc);
  await svc.install('docker', { consent: ['docker-group'] });
  await settle(svc, events);
  const autostart = path.posix.join(host.env.XDG_CONFIG_HOME, 'autostart', 'relay-sandbox-resume.desktop');
  assert.ok(fs.existsSync(autostart));
  assert.match(fs.readFileSync(autostart, 'utf8'), /^\[Desktop Entry\][\s\S]*Exec=\/opt\/relay\/relay --resume-sandbox-setup/);
  let saved = await svc.getState();
  assert.equal(saved.phase, 'awaiting-relogin'); assert.equal(saved.relogin.sessionId, '3'); assert.equal(saved.relogin.autostartFile, autostart);
  const waiting = await svc.resume();
  assert.equal(waiting.next, undefined, 'same session: still waiting for the sign-out'); assert.ok(fs.existsSync(autostart));
  const after = new sb.SandboxService({ host, paths, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn, now: () => 2_000_000, bootTime: () => 500_000, sessionId: '7' });
  saved = await after.getState();
  assert.equal(saved.phase, 'resumed');
  const r = await after.resume();
  assert.equal(r.state.phase, 'installing'); assert.equal(r.next, 'docker-daemon');
  assert.equal(fs.existsSync(autostart), false, 'autostart entry removed on resume');
}
{ // Windows restart flow (live, fake host): RunOnce registered, resumed after a newer boot, RunOnce removed.
  const regAdd = [];
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', env: { LOCALAPPDATA: 'C:\\L' }, commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': { kind: 'not-found' }, 'wsl.exe --list --verbose': { kind: 'not-found' },
    'reg.exe add*': () => { regAdd.push(true); return ok('The operation completed successfully.'); }, 'reg.exe delete*': ok(''),
  } });
  const paths = PATHS({ userData: path.join(dir, 'winprofile'), relaunch: ['C:\\Program Files\\Relay\\Relay.exe'] });
  const svc = new sb.SandboxService({ host, paths, mode: 'live', dryRunDelayMs: 0, scratchDir: path.join(dir, 'winscratch'), spawn: () => fakeChild(c => c.emit('close', 3010)), now: () => 1_000_000, bootTime: () => 500_000, lockDown: async () => {} });
  const events = watch(svc);
  await svc.install('wsl');
  await settle(svc, events);
  assert.equal(events.at(-1).restart, 'reboot');
  const add = keys(host).find(k => k.startsWith('reg.exe add'));
  assert.equal(add, 'reg.exe add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce /v RelaySandboxResume /t REG_SZ /d "C:\\Program Files\\Relay\\Relay.exe" --resume-sandbox-setup /f');
  let saved = await svc.getState();
  assert.equal(saved.phase, 'awaiting-reboot'); assert.equal(saved.reboot.runOnceRegistered, true); assert.equal(saved.reboot.bootTimeAtRequest, 500_000);
  const later = new sb.SandboxService({ host, paths, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn, now: () => 9_000_000, bootTime: () => 500_000 + 30_000 });
  assert.equal((await later.getState()).phase, 'awaiting-reboot', '"Restart later": same boot, still waiting');
  const rebooted = new sb.SandboxService({ host, paths, dryRunDelayMs: 0, scratchDir: dir, spawn: noSpawn, now: () => 9_000_000, bootTime: () => 8_000_000 });
  assert.equal((await rebooted.getState()).phase, 'resumed');
  const r = await rebooted.resume();
  assert.ok(keys(host).some(k => k.startsWith('reg.exe delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce /v RelaySandboxResume')));
  assert.equal(r.state.reboot.runOnceRegistered, false);
}
{ // Windows "Starting Linux…": 90 s budget, one retry after terminate, keepalive held once, released on dispose.
  const bootCalls = [];
  let bootResults = [{ kind: 'timeout' }, { kind: 'timeout' }];
  const host = fakeHost({ platform: 'win32', release: '10.0.22631', commands: {
    [`${PS_KEY}*`]: HYPERVISOR, 'wsl.exe --version': ok(WSL_VERSION), 'wsl.exe --list --verbose': ok(WSL_LIST('  relay-sandbox     Running         2')),
    [IN_VM('/bin/true')]: opts => { bootCalls.push(opts.timeoutMs); return bootResults.shift() ?? ok(''); },
    'wsl.exe --terminate relay-sandbox': ok(''),
    [IN_VM('cat /etc/relay-sandbox-version')]: ok('0.1.0'), [IN_VM('docker --version')]: ok('Docker version 27.3.1, build x'), [IN_VM(DOCKER_INFO_CMD)]: ok(DOCKER_INFO()),
    [IN_VM('sysbox-runc --version')]: ok(SYSBOX('0.7.1')), [IN_VM('runsc --version')]: ok(RUNSC),
  } });
  const spawned = [];
  const kids = [];
  const spawnKeepalive = argv => { spawned.push(argv); const k = new EventEmitter(); k.kill = () => { kids.push('killed'); k.emit('close', null); }; return k; };
  // Review finding 2: a dry run never starts the distro; it says what it would run and checks without it.
  const dryVm = new sb.SandboxService({ host, paths: PATHS({ userData: path.join(dir, 'vmprofile-dry') }), spawn: spawnKeepalive });
  let r = await dryVm.startVm();
  assert.equal(r.ok, true); assert.equal(r.dryRun, true); assert.equal(r.bootMs, 0);
  assert.deepEqual(r.wouldRun, ['wsl.exe --distribution relay-sandbox --user root --exec /bin/true', 'wsl.exe --distribution relay-sandbox --user root --exec sleep infinity']);
  assert.ok(!keys(host).some(k => /\/bin\/true|--terminate/.test(k)), 'no boot command ran');
  assert.equal(spawned.length, 0, 'no keepalive in a dry run');
  validateChecklist(assert, r.checklist);
  await dryVm.checklist({ startVms: true });
  assert.ok(!keys(host).some(k => /\/bin\/true/.test(k)), 'getSandboxChecklist({ startVms }) doesn\'t start it either');
  const svc = new sb.SandboxService({ host, mode: 'live', paths: PATHS({ userData: path.join(dir, 'vmprofile') }), spawn: spawnKeepalive });
  r = await svc.startVm();
  assert.deepEqual(r, { ok: false, code: 'VM_START_TIMEOUT', message: 'Relay\'s Linux system didn\'t answer within a minute and a half.' });
  assert.deepEqual(bootCalls, [90_000, 90_000]); assert.equal(sb.VM_BOOT_TIMEOUT_MS, 90_000);
  assert.equal(keys(host).filter(k => k === 'wsl.exe --terminate relay-sandbox').length, 1, 'one terminate between the two tries');
  assert.equal(spawned.length, 0, 'no keepalive when it didn\'t start');
  bootResults = [ok('')];
  r = await svc.startVm();
  assert.equal(r.ok, true); assert.equal(r.dryRun, false); validateChecklist(assert, r.checklist); assert.equal(r.checklist.steps.find(s => s.id === 'docker').status, 'ok');
  assert.deepEqual(spawned, [['wsl.exe', '--distribution', 'relay-sandbox', '--user', 'root', '--exec', 'sleep', 'infinity']]);
  bootResults = [ok('')];
  await svc.startVm();
  assert.equal(spawned.length, 1, 'one keepalive at a time');
  assert.equal((await svc.checklist({ startVms: true })).platform, 'win32', 'getSandboxChecklist({ startVms }) goes through startVm');
  assert.equal(spawned.length, 1);
  svc.dispose();
  assert.deepEqual(kids, ['killed']);
  bootResults = [failed('', 'There is no distribution with the supplied name.')];
  assert.deepEqual(await svc.startVm(), { ok: false, code: 'UNKNOWN', message: 'There is no distribution with the supplied name.' });
  assert.equal((await service().svc.startVm()).code, 'UNSUPPORTED');
}
{ // Exact commands for the consent card.
  const { svc } = service();
  svc.setPreferences({ linuxMode: 'rootful-sysbox' });
  const p = await svc.getCommands('docker');
  assert.equal(p.elevation, 'pkexec'); assert.equal(p.consent, 'docker-group'); assert.equal(p.restart, 'relogin');
  assert.equal(p.lines[0].elevated, true);
  assert.equal(p.lines[0].command, `pkexec /bin/sh -c 'apt-get update && apt-get install -y docker.io && usermod -aG docker "$1"' sh josh`);
  assert.match(p.manual[0], /Sign out/);
  svc.setPreferences({ linuxMode: 'rootless' });
  const g = await svc.getCommands('gvisor');
  assert.equal(g.elevation, null); assert.ok(g.lines.some(l => /^# merge into .*daemon\.json/.test(l.command)));
  assert.ok(g.lines.some(l => l.command.includes(`# download ${sb.GVISOR_TARBALL.x86_64.url}`) && l.command.includes(sb.GVISOR_TARBALL.x86_64.sha256)), 'the consent card shows the pinned download and its hash');
  const winPreview = await new sb.SandboxService({ host: fakeHost({ platform: 'win32', release: '10.0.22631', commands: { [`${PS_KEY}*`]: HYPERVISOR } }), paths: PATHS({ userData: path.join(dir, 'preview-win') }) }).getCommands('wsl');
  assert.equal(winPreview.elevation, 'uac'); assert.match(winPreview.lines[0].command, /-EncodedCommand/);
  assert.equal(fs.existsSync(path.join(dir, 'preview-win', 'sandbox', 'tmp')), false, 'a preview creates no folder');
}
{ // The final test: a sealed probe box. Dry run describes it; live (fake host) runs it and always cleans up.
  const host = linuxHost({ existing: [] });
  const { svc } = service({ host });
  svc.setPreferences({ linuxMode: 'rootful-sysbox' });
  const dry = await svc.runTest();
  assert.equal(dry.dryRun, true); assert.equal(dry.passed, false); assert.equal(dry.engine, 'Docker with Sysbox');
  const startCmd = dry.checks[0].detail;
  for (const flag of ['--runtime=sysbox-runc', '--network=none', '--read-only', '--memory=128m', '--pids-limit=64', 'relay/sandbox-probe:1']) assert.ok(startCmd.includes(flag), flag);
  assert.doesNotMatch(dry.checks.map(c => c.detail).join('\n'), /-v |--mount|docker\.sock:/, 'the probe gets no mounts');
  const checks = sb.sandboxTestPlan(sb.boxEngine('linux', PREFS({ linuxMode: 'rootful-sysbox' }), sb.relayPaths(host, PATHS())), 'abc', '/r/probe.tar');
  const answers = { exec: ok('hello-from-relay\n'), inspect: ok('[]\n') };
  const live = fakeHost({ platform: 'linux', release: '6', commands: {
    'docker --host unix:///var/run/docker.sock load*': ok(''), 'docker --host unix:///var/run/docker.sock run*': ok('id'),
    'docker --host unix:///var/run/docker.sock exec relay-probe-abc /bin/sh -c echo hello-from-relay': () => answers.exec,
    'docker --host unix:///var/run/docker.sock inspect*': () => answers.inspect,
    'docker --host unix:///var/run/docker.sock exec relay-probe-abc /bin/sh -c test*': ok(''),
    'docker --host unix:///var/run/docker.sock rm -f relay-probe-abc': ok(''),
  } });
  const engine = sb.boxEngine('linux', PREFS({ linuxMode: 'rootful-sysbox' }), sb.relayPaths(host, PATHS()));
  let r = await sb.runSandboxTest(live, engine, checks, false);
  assert.equal(r.passed, true); assert.deepEqual(r.checks.map(c => c.status), ['passed', 'passed', 'passed', 'passed']);
  answers.inspect = ok('[{"Type":"bind","Source":"/var/run/docker.sock"}]');
  r = await sb.runSandboxTest(live, engine, checks, false);
  assert.equal(r.passed, false); assert.deepEqual(r.checks.map(c => c.status), ['passed', 'passed', 'failed', 'passed'], 'a mounted socket fails "sealed off"; cleanup still runs');
  answers.exec = ok('nope');
  r = await sb.runSandboxTest(live, engine, checks, false);
  assert.deepEqual(r.checks.map(c => c.status), ['passed', 'failed', 'not-run', 'passed']);
  const ms = await sb.runSandboxTest(live, sb.boxEngine('darwin', PREFS({ macEngine: 'microsandbox' }), sb.relayPaths({ platform: 'darwin', home: '/Users/josh', env: {} }, PATHS())), [], false);
  assert.equal(ms.passed, false);
}

// ---- 5. IPC contract: preload bridge ↔ main handlers ----
{
  const preloadSrc = fs.readFileSync('src/preload/preload.ts', 'utf8');
  const mainSrc = fs.readFileSync('src/main/main.ts', 'utf8');
  const called = [...preloadSrc.matchAll(/call\('([^']+)'\)/g)].map(m => m[1]);
  const handled = new Set([...[...mainSrc.matchAll(/handle\('([^']+)'/g)].map(m => m[1]), ...(/registerSandboxIpc\(handle,/.test(mainSrc) ? sb.SANDBOX_CHANNELS : [])]);
  if (/registerEnvironmentFileIpc\(handle,/.test(mainSrc)) {
    const filesSrc = fs.readFileSync('src/main/sandbox/fileIpc.ts', 'utf8');
    for (const match of filesSrc.matchAll(/handle\('([^']+)'/g)) handled.add(match[1]);
  }
  for (const channel of called) assert.ok(handled.has(channel), `preload calls '${channel}' but main has no handler`);
  const typesSrc = fs.readFileSync('src/shared/types.ts', 'utf8');
  for (const channel of sb.SANDBOX_CHANNELS) {
    assert.ok(called.includes(channel), `preload exposes ${channel}`);
    assert.match(typesSrc, new RegExp(`^\\s+${channel}\\(`, 'm'), `RelayApi declares ${channel}`);
  }
  assert.match(mainSrc, /sandbox\?\.dispose\(\)/, 'the WSL keepalive is released on quit');
  // Review finding 2: packaged builds get no sandbox service and no sandbox channels, even with the live variable set.
  assert.deepEqual(sb.sandboxRuntimeConfig(true, {}), { enabled: false });
  assert.deepEqual(sb.sandboxRuntimeConfig(true, { RELAY_SANDBOX_INSTALL: 'live' }), { enabled: false });
  assert.deepEqual(sb.sandboxRuntimeConfig(false, {}), { enabled: true, mode: 'live' });
  assert.deepEqual(sb.sandboxRuntimeConfig(false, { RELAY_SANDBOX_INSTALL: 'yes' }), { enabled: true, mode: 'dry-run' });
  assert.deepEqual(sb.sandboxRuntimeConfig(false, { RELAY_SANDBOX_INSTALL: 'live' }), { enabled: true, mode: 'live' });
  assert.deepEqual(sb.sandboxRuntimeConfig(false, { RELAY_SANDBOX_INSTALL: 'dry-run' }), { enabled: true, mode: 'dry-run' });
  const gate = /const sandboxConfig = sandboxRuntimeConfig\(app\.isPackaged, process\.env\);\s*if \(sandboxConfig\.enabled\) \{([\s\S]*?)\n  \}/.exec(mainSrc);
  assert.ok(gate, 'main.ts gates the sandbox backend on sandboxRuntimeConfig(app.isPackaged, …)');
  assert.match(gate[1], /new SandboxService\(\{\s*mode: sandboxConfig\.mode/); assert.match(gate[1], /registerSandboxIpc\(handle, sandbox,/);
  assert.equal(mainSrc.match(/new SandboxService\(/g).length, 1); assert.equal(mainSrc.match(/registerSandboxIpc\(/g).length, 1, 'no registration outside the gate');
  assert.doesNotMatch(mainSrc, /env\.RELAY_SANDBOX_INSTALL|\['RELAY_SANDBOX_INSTALL'\]/, 'only sandboxRuntimeConfig reads the live switch');

  await bundle("import './src/preload/preload'", 'preload.cjs', [{ name: 'fake-electron', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fake' }));
    b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ loader: 'js', contents: `
      export const contextBridge = { exposeInMainWorld: (k, v) => { globalThis.__exposed = { k, v }; } };
      export const ipcRenderer = { invoke: (channel, ...args) => { globalThis.__invokes.push([channel, args]); return Promise.resolve(channel); }, on: (c, fn) => { globalThis.__on = [c, fn]; }, removeListener() {} };
      export const webUtils = { getPathForFile: () => '' };` }));
  } }]);
  globalThis.__invokes = [];
  const relay = globalThis.__exposed.v;
  await relay.runSandboxInstall('docker', { consent: ['docker-group'] });
  await relay.sandboxSetPreferences({ linuxMode: 'rootful-sysbox' });
  await relay.sandboxChooseEngine('docker-desktop');
  await relay.sandboxGetCommands('sysbox');
  for (const m of ['sandboxGetState', 'sandboxResume', 'sandboxDiscardRun', 'sandboxStartVm', 'sandboxRunTest']) await relay[m]();
  assert.deepEqual(globalThis.__invokes, [
    ['runSandboxInstall', ['docker', { consent: ['docker-group'] }]], ['sandboxSetPreferences', [{ linuxMode: 'rootful-sysbox' }]],
    ['sandboxChooseEngine', ['docker-desktop']], ['sandboxGetCommands', ['sysbox']],
    ['sandboxGetState', []], ['sandboxResume', []], ['sandboxDiscardRun', []], ['sandboxStartVm', []], ['sandboxRunTest', []],
  ]);
  const seenEvents = [];
  relay.onEvent(e => seenEvents.push(e));
  assert.equal(globalThis.__on[0], 'event', 'install progress uses the app\'s existing event channel');
  globalThis.__on[1]({}, { type: 'sandbox-install', event: { kind: 'done', restart: 'reboot' } });
  assert.deepEqual(seenEvents, [{ type: 'sandbox-install', event: { kind: 'done', restart: 'reboot' } }]);

  // Main side: untrusted input is validated; events are forwarded as AppEvents.
  const handlers = new Map();
  const sent = [];
  const { svc } = service();
  const seen = [];
  const realInstall = svc.install.bind(svc);
  svc.install = (id, o) => { seen.push(o); return realInstall(id, o); };
  sb.registerSandboxIpc((channel, fn) => handlers.set(channel, fn), svc, e => sent.push(e));
  assert.deepEqual([...handlers.keys()], [...sb.SANDBOX_CHANNELS]);
  validateChecklist(assert, await handlers.get('getSandboxChecklist')({ startVms: 'yes' }));
  for (const bad of ['../../etc/passwd', '', undefined, 42, { id: 'docker' }]) {
    assert.throws(() => handlers.get('runSandboxInstall')(bad), /Unknown sandbox install action/);
    assert.throws(() => handlers.get('sandboxGetCommands')(bad), /Unknown sandbox install action/);
  }
  assert.throws(() => handlers.get('sandboxChooseEngine')('orbstack'), /Unknown engine/);
  assert.throws(() => handlers.get('sandboxSetPreferences')({ linuxMode: 'yolo' }), /Unknown Linux mode/);
  assert.deepEqual(handlers.get('sandboxSetPreferences')({ engine: 'docker-desktop', linuxMode: 'rootless' }).engine, 'relay', 'engine only changes through sandboxChooseEngine');
  const started = await handlers.get('runSandboxInstall')('docker', { consent: ['docker-group', 'everything', 7] });
  assert.deepEqual(seen.at(-1), { consent: ['docker-group'] }, 'unknown consent values are dropped');
  for (let i = 0; i < 100 && sent.at(-1)?.event.kind !== 'done'; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(sent.every(e => e.type === 'sandbox-install' && e.event.runId === started.runId));
  for (const e of sent) {
    assert.deepEqual(JSON.parse(JSON.stringify(e)), e);
    if (e.event.kind === 'done') assert.ok(['none', 'reboot', 'relogin'].includes(e.event.restart));
    if (e.event.kind === 'error') assert.ok(sb.SANDBOX_ERROR_CODES.includes(e.event.code));
  }
  assert.equal(await handlers.get('sandboxGetState')(), null, 'the dry-run install through IPC saved nothing');
  assert.equal(handlers.get('cancelSandboxInstall')({ not: 'a string' }), undefined);
}

// ---- 6. Box security policy, and who may talk to the container engine ----
{
  const spec = sb.boxSpec('agent-1', { image: 'relay/box:dev', repo: '/home/josh/code/app' });
  assert.deepEqual(sb.validateBoxSpec(spec, '/home/josh'), []);
  const args = sb.dockerRunArgs(spec, '/home/josh');
  assert.deepEqual(args.slice(args.indexOf('--cpus'), args.indexOf('--cpus') + 6), ['--cpus', '2', '--memory', '4096m', '--pids-limit', '2048']);
  assert.ok(args.includes('type=volume,src=box-agent-1-home,dst=/home/agent'));
  const bad = (patch, re) => { const s = { ...spec, ...patch }; assert.ok(sb.validateBoxSpec(s, '/home/josh').some(p => re.test(p)), `${JSON.stringify(patch)} → ${re}`); assert.throws(() => sb.dockerRunArgs(s, '/home/josh')); };
  for (const socket of ['/var/run/docker.sock', '/run/user/1000/docker.sock', '/run/containerd/containerd.sock', '/var/run', '\\\\.\\pipe\\docker_engine']) {
    bad({ mounts: [...spec.mounts, { type: 'bind', source: socket, target: '/var/run/docker.sock', readOnly: true }] }, /socket is never mounted/);
  }
  bad({ mounts: [...spec.mounts, { type: 'volume', source: 'box-agent-2-home', target: '/other' }] }, /isn't this box's own volume/);
  bad({ mounts: [...spec.mounts, { type: 'bind', source: '/home/josh/code', target: '/code' }] }, /read-only/);
  bad({ privileged: true }, /never run privileged/);
  bad({ limits: { cpus: 1, memoryMiB: 64, pids: 100 } }, /memory limit/);
  bad({ runtime: 'runc' }, /needs Sysbox/);

  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const engineCall = /\b(execFile|spawn|execFileSync|spawnSync|exec)\s*\(\s*['"`](docker|podman|nerdctl|limactl|msb|wsl(\.exe)?|runsc|sysbox-runc|pkexec|osascript|reg(\.exe)?)['"`]/;
  for (const file of walk('src').filter(f => /\.(ts|tsx)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8');
    const inService = file.startsWith(path.join('src', 'main', 'sandbox') + path.sep);
    if (!inService) {
      assert.doesNotMatch(src, engineCall, `${file} must not call container/VM tools; go through src/main/sandbox`);
      assert.doesNotMatch(src, /docker\.sock|containerd\.sock|docker_engine/, `${file} must not reference the engine socket`);
    } else {
      assert.doesNotMatch(src, /'brew'|context', 'use'|\.lima['/]/, `${file}: no Homebrew, no global Docker context, no ~/.lima`);
    }
  }
}

cleanup();
console.log('PASS: sandbox installs. Plans per OS and mode (rootless vs rootful-sysbox, Lima vs microsandbox, relay-sandbox only on Windows); elevation and error codes; dry-run and fake-spawn live streaming; json-merge; consent enforced by the backend; saved runs with INTERRUPTED, sign-out and restart resume; the Windows VM boot budget and keepalive; the probe-box test; the IPC contract; the box policy. No installs, prompts or Docker calls.');
