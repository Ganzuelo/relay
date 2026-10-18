// Sandbox installs, saved runs, the IPC contract and the box security policy. Live paths use a fake spawner and a fake
// probe host: no real install, elevation prompt, registry write, VM start or Docker command ever runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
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
  assert.match(runs(sb.installPlan('sysbox', rootful({ arch: 'arm64' })))[0].argv[2], /sysbox-ce_0\.7\.1-0\.linux_arm64\.deb.*systemctl enable --now sysbox/);
  assert.equal(sb.installPlan('sysbox', rootful({ linuxPackageManager: 'dnf' })).commands[0].kind, 'manual');
  assert.equal(sb.installPlan('virtualization', ctx('linux')).restart, 'relogin');
}
{ // Windows: WSL with UAC + restart, then Relay's own distro (no UAC), Linux-side steps inside it as root.
  const wsl = sb.installPlan('wsl', ctx('win32'));
  assert.equal(wsl.restart, 'reboot'); assert.ok(runs(wsl).every(c => c.elevate));
  assert.deepEqual(runs(wsl).map(c => c.argv.join(' ')), ['wsl.exe --install --no-distribution', 'wsl.exe --update']);
  const vm = sb.installPlan('relay-vm', ctx('win32', { paths: { userData: 'C:\\Users\\josh\\AppData\\Roaming\\Relay', resources: 'C:\\Program Files\\Relay\\resources' } }));
  assert.deepEqual(runs(vm)[0].argv, ['wsl.exe', '--import', 'relay-sandbox', 'C:\\Users\\josh\\AppData\\Local\\Relay\\wsl\\relay-sandbox', 'C:\\Program Files\\Relay\\resources\\wsl\\relay-sandbox-rootfs.tar', '--version', '2']);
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
  assert.deepEqual(sb.elevate('linux', ['/bin/sh', '-c', 'echo hi'], { dir: '/tmp', id: '1' }), { argv: ['pkexec', '/bin/sh', '-c', 'echo hi'], files: [] });
  const tmp = path.join(dir, "o'brien temp");
  const win = sb.elevate('win32', ['dism.exe', '/online', "it's"], { dir: tmp, id: 'r1' });
  assert.match(win.argv.at(-1), /^\$p = Start-Process -FilePath 'powershell\.exe' -Verb RunAs -Wait -PassThru/);
  assert.ok(win.argv.at(-1).includes(sb.psQuote(`"${path.join(tmp, 'relay-elevated-r1.ps1')}"`)));
  assert.ok(win.files[0].contents.includes(`& 'dism.exe' '/online' 'it''s' *>&1`));
  const mac = sb.elevate('darwin', ['/usr/sbin/softwareupdate', '--install-rosetta'], { dir: '/tmp', id: '1' });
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
const exec = (plan, o = {}) => { const out = collect(); return sb.executePlan(plan, { runId: 'r', platform: 'linux', dryRun: false, spawn: noSpawn, emit: out.emit, scratchDir: dir, now: () => 5, ...o }).then(outcome => ({ outcome, ...out })); };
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
  await exec(sb.installPlan('docker', ctx('linux')), { spawn: (argv, env) => { spawned.push([argv, env]); return fakeChild(c => c.emit('close', 0)); } });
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
{ // Windows UAC: the elevated script's log is tailed into log events, then the temp files are removed.
  const scratchDir = path.join(dir, 'win');
  const r = await exec(sb.installPlan('virtualization', ctx('win32')), { platform: 'win32', scratchDir, spawn: argv => {
    const script = /'"(.+\.ps1)"'/.exec(argv.at(-1))?.[1];
    return fakeChild(c => {
      assert.ok(fs.existsSync(script));
      const log = script.replace(/\.ps1$/, '.log');
      fs.writeFileSync(log, '\uFEFFDeployment Image Servicing\r\n');
      setTimeout(() => { fs.appendFileSync(log, 'The operation completed successfully.\r\n'); c.emit('close', 0); }, 300);
    });
  } });
  assert.equal(r.events[0].elevation, 'uac');
  assert.deepEqual(r.events.filter(e => e.kind === 'log' && e.stream === 'stdout').map(e => e.line), ['Deployment Image Servicing', 'The operation completed successfully.']);
  assert.deepEqual(fs.readdirSync(scratchDir), []);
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
  assert.ok(events.some(e => /\[dry run\] would write .*relay-sandbox-resume\.desktop/.test(e.line ?? '')), 'relaunch hook only described in a dry run');
  const noSystemd = service({ host: linuxHost({ commands: { 'systemctl --user is-system-running': { kind: 'not-found' } } }) }).svc;
  await assert.rejects(noSystemd.install('docker'), /UNSUPPORTED: Rootless Docker needs a systemd user session/);
  const slow = service({ opts: { dryRunDelayMs: 40 } }).svc;
  const ev = watch(slow);
  const s2 = await slow.install('docker');
  slow.cancel('not-this-run'); slow.cancel(s2.runId);
  await settle(slow, ev);
  assert.deepEqual([ev.at(-1).kind, ev.at(-1).code, ev.at(-1).message], ['error', 'INTERRUPTED', 'Cancelled.']);
}
{ // Saved run: written atomically with 0600, steps tracked, queue in install order.
  const { svc, paths } = service();
  const events = watch(svc);
  await svc.install('docker');
  await settle(svc, events);
  const file = path.join(paths.userData, 'sandbox', 'setup-state.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = await svc.getState();
  assert.equal(saved.schema, 1); assert.equal(saved.platform, 'linux'); assert.equal(saved.linuxMode, 'rootless'); assert.equal(saved.engine, 'relay');
  assert.equal(saved.steps.docker.status, 'done'); assert.equal(saved.steps.docker.attempts, 1); assert.equal(saved.phase, 'installing');
  assert.deepEqual(saved.queue, ['docker-daemon'], 'docker done; gVisor and KVM are optional and not chosen');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /password|token|PATH=/i);
  await svc.discardRun();
  assert.equal(fs.existsSync(file), false); assert.equal(await svc.getState(), null);
  await assert.rejects(svc.resume(), /no saved sandbox setup/);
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
  const autostart = path.join(host.env.XDG_CONFIG_HOME, 'autostart', 'relay-sandbox-resume.desktop');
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
  const svc = new sb.SandboxService({ host, paths, mode: 'live', dryRunDelayMs: 0, scratchDir: path.join(dir, 'winscratch'), spawn: () => fakeChild(c => c.emit('close', 3010)), now: () => 1_000_000, bootTime: () => 500_000 });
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
  const svc = new sb.SandboxService({ host, paths: PATHS({ userData: path.join(dir, 'vmprofile') }), spawn: argv => { spawned.push(argv); const k = new EventEmitter(); k.kill = () => { kids.push('killed'); k.emit('close', null); }; return k; } });
  let r = await svc.startVm();
  assert.deepEqual(r, { ok: false, code: 'VM_START_TIMEOUT', message: 'Relay\'s Linux system didn\'t answer within a minute and a half.' });
  assert.deepEqual(bootCalls, [90_000, 90_000]); assert.equal(sb.VM_BOOT_TIMEOUT_MS, 90_000);
  assert.equal(keys(host).filter(k => k === 'wsl.exe --terminate relay-sandbox').length, 1, 'one terminate between the two tries');
  assert.equal(spawned.length, 0, 'no keepalive when it didn\'t start');
  bootResults = [ok('')];
  r = await svc.startVm();
  assert.equal(r.ok, true); validateChecklist(assert, r.checklist); assert.equal(r.checklist.steps.find(s => s.id === 'docker').status, 'ok');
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
  for (const channel of called) assert.ok(handled.has(channel), `preload calls '${channel}' but main has no handler`);
  const typesSrc = fs.readFileSync('src/shared/types.ts', 'utf8');
  for (const channel of sb.SANDBOX_CHANNELS) {
    assert.ok(called.includes(channel), `preload exposes ${channel}`);
    assert.match(typesSrc, new RegExp(`^\\s+${channel}\\(`, 'm'), `RelayApi declares ${channel}`);
  }
  assert.match(mainSrc, /sandbox\?\.dispose\(\)/, 'the WSL keepalive is released on quit');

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
  assert.equal(await handlers.get('sandboxGetState')().then(s => s.schema), 1);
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
