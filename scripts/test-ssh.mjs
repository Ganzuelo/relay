// Offline SSH integration: real command runner + connection service, isolated profile and fake OpenSSH process.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
fs.mkdirSync('scratch', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('scratch', 'ssh-test-'));
globalThis.__sshProfile = dir;
globalThis.__sshSpawns = [];
globalThis.__sshFixture = path.join(dir, 'fake-ssh.cjs');
fs.writeFileSync(globalThis.__sshFixture, `
const {spawnSync}=require('node:child_process');
const command=process.argv.at(-1);
if(command.includes('FIXTURE_WAIT'))setTimeout(()=>{},10000);
else if(command.includes('FIXTURE_LARGE'))process.stdout.write('x'.repeat(400000));
else if(command.includes('FIXTURE_TRANSPORT_ERROR')){process.stderr.write('Host key verification failed.');process.exitCode=255;}
else {const r=spawnSync('/bin/sh',['-c',command],{encoding:'utf8'});process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||'');process.exitCode=r.status??1;}
`);
await build({
  stdin: { contents: "export * from './src/main/ssh'; export {ConnectionService} from './src/main/connections'; export {ProjectService} from './src/main/projects'; export * from './src/main/projectSsh'; export {parseKeyscan, knownHostsLine, isUnknownHostKey} from './src/main/sshHostKeys'; export {applySshConnection, normalizeSshConnections} from './src/main/sshConnections';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'ssh-fixture', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    b.onResolve({ filter: /^node:child_process$/ }, a => a.importer.endsWith('/ssh.ts') ? ({ path: 'child_process', namespace: 'fixture' }) : undefined);
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__sshProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : `import cp from 'child_process'; export const spawn=(exe,args,opts)=>{globalThis.__sshSpawns.push({exe,args,opts}); return cp.spawn(process.execPath,[globalThis.__sshFixture,...args],opts)};` }));
  } }],
});
const { sshArguments, runSsh, ConnectionService, ProjectService, createSshProject, removeProjectWithConnection, checkSshProject, parseKeyscan, knownHostsLine, isUnknownHostKey, applySshConnection, normalizeSshConnections } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
const server = { host: 'example.test', username: 'josh', port: 2222, identityFile: '~/keys/with spaces' };
const ac = new AbortController();
let service;
try {
  const argv = sshArguments(server, "printf '%s' 'literal'", "/tmp/it's a folder");
  for (const option of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'ControlPath=none']) assert.ok(argv.includes(option));
  assert.equal(argv[argv.indexOf('-p') + 1], '2222');
  assert.equal(argv[argv.indexOf('-l') + 1], 'josh');
  assert.equal(argv[argv.indexOf('-i') + 1].endsWith('/keys/with spaces'), true);
  assert.equal(argv.at(-2), 'example.test');
  for (const host of ['-oProxyCommand=evil', 'host;touch x', 'user@host', 'host\nother', '$(touch x)']) assert.throws(() => sshArguments({ host }, 'true'));
  assert.throws(() => sshArguments({ host: 'valid', username: '-root' }, 'true'));
  assert.throws(() => sshArguments({ host: 'valid', port: 0 }, 'true'));
  assert.throws(() => sshArguments({ host: 'valid', identityFile: 'relative-key' }, 'true'));
  const cwd = path.join(dir, "literal ' $(touch injected)"); fs.mkdirSync(cwd);
  const r = await runSsh(server, { command: "printf '%s' \"$PWD\"; printf err >&2", cwd }, ac.signal);
  assert.equal(r.stdout, cwd); assert.equal(r.stderr, 'err'); assert.equal(r.exitCode, 0);
  assert.equal(fs.existsSync(path.join(dir, 'injected')), false);
  assert.equal(globalThis.__sshSpawns.at(-1).exe, 'ssh'); assert.equal(globalThis.__sshSpawns.at(-1).opts.shell, false);
  process.env.RELAY_SSH_TEST_SECRET = 'must-stay-local';
  await runSsh(server, { command: 'true' }, ac.signal);
  assert.equal(globalThis.__sshSpawns.at(-1).opts.env.RELAY_SSH_TEST_SECRET, undefined);
  delete process.env.RELAY_SSH_TEST_SECRET;
  assert.equal((await runSsh(server, { command: 'exit 7' }, ac.signal)).exitCode, 7);
  const large = await runSsh(server, { command: 'FIXTURE_LARGE' }, ac.signal);
  assert.equal(large.truncated, true); assert.equal(Buffer.byteLength(large.stdout), 256 * 1024);
  const cancel = new AbortController();
  const waiting = runSsh(server, { command: 'FIXTURE_WAIT' }, cancel.signal);
  setTimeout(() => cancel.abort(), 50); await assert.rejects(waiting, /cancelled.*Remote processes/);
  await assert.rejects(runSsh(server, { command: 'FIXTURE_WAIT', timeoutMs: 1000 }, ac.signal), /timed out.*Remote processes/);
  const before = globalThis.__sshSpawns.length;
  await assert.rejects(async () => runSsh(server, { command: 'bad\0command' }, ac.signal));
  const preAbort = new AbortController(); preAbort.abort();
  await assert.rejects(async () => runSsh(server, { command: 'true' }, preAbort.signal));
  assert.equal(globalThis.__sshSpawns.length, before);

  let approve = true, approvals = 0, approvalDetail = '', canRemember;
  const bot = { id: 'jim', name: 'Jim', permissions: 'auto', mcpConnectionIds: [] };
  const state = { bots: [bot], mcpConnections: [], projects: [] };
  const host = { state, changed() {}, assertIdle() {}, accessChanged() {}, botChanged() {}, notice() {}, runSignal: () => ac.signal,
    authorize: async (_id, _title, detail, remember) => { approvals++; approvalDetail = detail; canRemember = remember; if (!approve) throw new Error('Denied'); return ac.signal; } };
  service = new ConnectionService(host);
  const start = globalThis.__sshSpawns.length;
  const c = await service.save({ name: 'Test SSH', transport: 'ssh', ssh: server, enabled: true });
  assert.equal(c.hasCredentials, false); assert.equal(c.status, 'untested');
  await assert.rejects(service.listTools(bot.id, c.id), /not enabled/);
  service.setAccess(bot.id, c.id, true);
  assert.equal((await service.listTools(bot.id, c.id))[0].name, 'ssh_exec');
  assert.equal(globalThis.__sshSpawns.length, start, 'Saving and discovery never contact a server');
  await service.test(c.id); assert.equal(c.status, 'connected');
  assert.equal(globalThis.__sshSpawns.length, start + 1);
  assert.equal(approvals, 0, 'Explicit connection test does not require agent approval');
  const result = await service.callTool(bot.id, c.id, 'ssh_exec', { command: 'printf remote' });
  assert.equal(JSON.parse(result.content[0].text).stdout, 'remote');
  assert.equal(approvals, 1, 'Auto agents still need remote command approval'); assert.equal(canRemember, undefined);
  assert.match(approvalDetail, /josh@example.test:2222/); assert.match(approvalDetail, /printf remote/);
  approve = false;
  let count = globalThis.__sshSpawns.length;
  await assert.rejects(service.callTool(bot.id, c.id, 'ssh_exec', { command: 'true' }), /Denied/);
  assert.equal(globalThis.__sshSpawns.length, count);
  approve = true; bot.permissions = 'read-only';
  await assert.rejects(service.callTool(bot.id, c.id, 'ssh_exec', { command: 'true' }), /read-only/);
  assert.equal(globalThis.__sshSpawns.length, count);
  bot.permissions = 'standard';
  await assert.rejects(service.callTool(bot.id, c.id, 'ssh_exec', { command: 'true', extra: 'bad' }));
  await assert.rejects(service.callTool(bot.id, c.id, 'unknown', {}), /Tool not found/);
  assert.equal(globalThis.__sshSpawns.length, count);
  const failure = await service.callTool(bot.id, c.id, 'ssh_exec', { command: 'FIXTURE_TRANSPORT_ERROR' });
  assert.equal(failure.isError, true); assert.equal(c.status, 'error');
  assert.equal(globalThis.__sshSpawns.length, count + 1, 'A failed command is never retried');

  const projects = new ProjectService({ state, workspaceRoot: path.join(dir, 'workspaces'), changed() {} });
  const projectInput = { name: 'Remote app', path: '/srv/not-on-this-computer', instructions: 'Run the checks.', instructionFilePolicy: 'ask' };
  count = globalThis.__sshSpawns.length;
  const remote = await createSshProject(projects, service, projectInput, server);
  assert.equal(remote.path, projectInput.path);
  assert.equal(remote.location.type, 'ssh');
  assert.equal(projects.list().find(p => p.id === remote.id).folderMissing, false);
  assert.equal(globalThis.__sshSpawns.length, count, 'Adding a remote project never connects or inspects the remote path locally');
  await projects.update(remote.id, { name: 'Remote renamed', color: 'blue' });
  assert.equal(remote.location.type, 'ssh', 'Restyling and renaming preserve remote location');
  assert.throws(() => projects.localPath(remote.id), /SSH server/);
  await assert.rejects(projects.docs(remote.id), /wasn’t found on the server/);
  await assert.rejects(projects.docFolders(remote.id), /wasn’t found on the server/);
  assert.throws(() => projects.docPath(remote.id, 'README.md'), /SSH server/);
  await assert.rejects(projects.openDoc(remote.id, '../README.md'), /isn't in this project/);
  count = globalThis.__sshSpawns.length;
  assert.match((await projects.gitOverview(remote.id)).error, /\/srv\/not-on-this-computer wasn’t found on the server/);
  assert.equal(globalThis.__sshSpawns.length, count + 1, 'The Git overview is one SSH call');
  await assert.rejects(projects.branchCommits(remote.id, 'main'), /wasn’t found on the server/);
  await assert.rejects(projects.uncommittedChanges(remote.id), /wasn’t found on the server/);
  await assert.rejects(projects.branchCommits(remote.id, '--output=x'), /Invalid branch/);
  await assert.rejects(projects.prepare(remote.id, 'task', false), /SSH server/);
  const connectionCount = state.mcpConnections.length;
  await assert.rejects(createSshProject(projects, service, { ...projectInput, name: 'Duplicate folder' }, server), /already been added/);
  assert.equal(state.mcpConnections.length, connectionCount, 'Failed creation rolls back its SSH connection');
  await assert.rejects(createSshProject(projects, service, { ...projectInput, name: 'Invalid remote', path: 'relative/path' }, server), /absolute remote folder/);
  assert.equal(state.mcpConnections.length, connectionCount);
  // Use a local fake-remote directory to exercise the actual command runner's cwd default.
  await projects.update(remote.id, { path: cwd });
  // scratch/ is inside this checkout, so the plain-folder case needs a folder outside any repository.
  const plain = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'relay-plain-'));
  try {
    await projects.update(remote.id, { path: plain });
    assert.equal((await projects.gitOverview(remote.id)).repo, false, 'A plain server folder is not a repository');
    await assert.rejects(projects.uncommittedChanges(remote.id), /isn’t a Git repository/);
  } finally { fs.rmSync(plain, { recursive: true, force: true }); }
  // Remote Git over the fake SSH: branches, ahead/behind against main, uncommitted files, recent commits and origin.
  const repo = path.join(dir, "remote repo's folder");
  const run = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Remote Dev', '-c', 'user.email=dev@example.test', ...args], { encoding: 'utf8' });
  fs.mkdirSync(repo); run('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); run('add', '.'); run('commit', '-qm', 'First on main');
  run('checkout', '-qb', 'feature/x'); fs.writeFileSync(path.join(repo, 'b.txt'), 'b'); run('add', '.'); run('commit', '-qm', 'Feature work');
  run('checkout', '-q', 'main'); fs.writeFileSync(path.join(repo, 'c.txt'), 'c'); run('add', '.'); run('commit', '-qm', '@@relay:origin');
  run('checkout', '-q', 'feature/x'); run('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed'); fs.writeFileSync(path.join(repo, 'new file.txt'), 'n');
  await projects.update(remote.id, { path: repo });
  count = globalThis.__sshSpawns.length;
  const overview = await projects.gitOverview(remote.id);
  assert.equal(globalThis.__sshSpawns.length, count + 1, 'The Git overview is one SSH call');
  assert.equal(overview.error, undefined);
  assert.equal(overview.repo, true); assert.equal(overview.current, 'feature/x'); assert.equal(overview.base, 'main');
  assert.equal(overview.uncommitted, 2); assert.equal(overview.branchCount, 2);
  assert.deepEqual(overview.remote, { url: 'https://github.com/acme/widgets', label: 'acme/widgets', github: true });
  const feature = overview.branches.find(b => b.name === 'feature/x');
  assert.equal(feature.current, true); assert.equal(feature.ahead, 1); assert.equal(feature.behind, 1); assert.equal(feature.last.subject, 'Feature work');
  assert.equal(overview.branches.find(b => b.name === 'main').ahead, undefined);
  assert.deepEqual(overview.recent.map(c => c.subject), ['Feature work', 'First on main']);
  assert.equal(overview.recent[0].author, 'Remote Dev'); assert.ok(overview.recent[0].at > 0);
  assert.deepEqual((await projects.branchCommits(remote.id, 'feature/x')).map(c => c.subject), ['Feature work']);
  assert.deepEqual((await projects.branchCommits(remote.id, 'main')).map(c => c.subject), ['@@relay:origin', 'First on main']);
  await assert.rejects(projects.branchCommits(remote.id, 'gone'), /no branch gone any more/);
  const changes = await projects.uncommittedChanges(remote.id);
  assert.equal(changes.total, 2);
  assert.deepEqual(changes.changes.map(c => [c.path, c.kind]).sort(), [['a.txt', 'modified'], ['new file.txt', 'untracked']]);
  assert.equal(fs.existsSync(path.join(repo, '.git', 'index.lock')), false);
  fs.writeFileSync(path.join(repo, 'README.md'), 'intro\n\n# Example app\n');
  fs.mkdirSync(path.join(repo, 'docs', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'deep', 'plan.md'), 'no heading');
  fs.mkdirSync(path.join(repo, 'docs', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'node_modules', 'skip.md'), '# skip');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'code-notes.md'), '# Code notes');
  fs.mkdirSync(path.join(repo, '.github'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.github', 'guide.md'), '# Guide');
  const remoteDocs = await projects.docs(remote.id);
  assert.deepEqual(remoteDocs.map(d => d.path).sort(), ['.github/guide.md', 'README.md', 'docs/deep/plan.md']);
  assert.equal(remoteDocs.find(d => d.path === 'README.md').title, 'Example app');
  assert.deepEqual((await projects.docFolders(remote.id)).map(f => f.path).sort(), ['.', '.github', 'docs/deep', 'src']);
  await projects.update(remote.id, { modules: [{ kind: 'docs', folders: ['src'] }] });
  assert.deepEqual((await projects.docs(remote.id)).map(d => d.path), ['src/code-notes.md']);
  const copy = await projects.openDoc(remote.id, 'src/code-notes.md');
  assert.equal(fs.readFileSync(copy, 'utf8'), '# Code notes');
  assert.notEqual(path.resolve(copy), path.resolve(path.join(repo, 'src', 'code-notes.md')));
  const outside = path.join(dir, 'outside-docs');
  fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.md'), '# secret');
  fs.symlinkSync(outside, path.join(repo, 'linked-docs'), 'junction');
  await projects.update(remote.id, { modules: [{ kind: 'docs', folders: ['linked-docs'] }] });
  assert.deepEqual(await projects.docs(remote.id), [], 'a remote folder linking out of the project is skipped');
  await assert.rejects(projects.openDoc(remote.id, 'linked-docs/secret.md'), /isn't in this project/);
  fs.rmSync(path.join(repo, 'linked-docs'), { force: true });
  await projects.update(remote.id, { path: cwd });
  service.setAccess(bot.id, remote.location.connectionId, true);
  const app = service.listApps(bot.id).find(a => a.id === remote.location.connectionId);
  assert.equal(app.name, 'Remote renamed'); assert.equal(app.project.path, cwd);
  assert.match(service.instructions(bot.id), /not on the local computer/);
  const defaultFolder = await service.callTool(bot.id, remote.location.connectionId, 'ssh_exec', { command: 'pwd' });
  assert.equal(JSON.parse(defaultFolder.content[0].text).stdout.trim(), cwd);
  assert.match(approvalDetail, /cwd/);
  await service.test(remote.location.connectionId);
  assert.ok(globalThis.__sshSpawns.at(-1).args.at(-1).includes('cd --'), 'Project connection test checks its remote folder');
  await projects.update(remote.id, { path: path.join(cwd, 'missing-folder') });
  await assert.rejects(service.test(remote.location.connectionId), /project folder .*missing-folder doesn't exist on the server/);
  await projects.update(remote.id, { path: cwd });
  await removeProjectWithConnection(projects, service, remote.id);
  assert.equal(state.projects.length, 0);
  assert.equal(state.mcpConnections.length, connectionCount - 1);
  assert.equal(bot.mcpConnectionIds.includes(remote.location.connectionId), false);
  const active = service.callTool(bot.id, c.id, 'ssh_exec', { command: 'FIXTURE_WAIT' });
  // Allow approval and spawn to complete before trying to mutate the connection.
  await new Promise(resolve => setTimeout(resolve, 50));
  await assert.rejects(service.remove(c.id), /Wait for the connection/);
  await assert.rejects(service.save({ name: 'Changed', transport: 'ssh', ssh: server, enabled: true }, c.id), /Wait for the connection/);
  await service.close(); await assert.rejects(active, /cancelled/);
  // First-connection host keys: strongest key first, OpenSSH fingerprints, known_hosts names, and changed keys never offered.
  const blob = Buffer.from('fixture-ed25519-key').toString('base64');
  const keys = parseKeyscan(`# 10.0.0.5:22 SSH-2.0\n10.0.0.5 ssh-rsa ${Buffer.from('rsa').toString('base64')}\n10.0.0.5 ssh-ed25519 ${blob}\nnot a key line`);
  assert.deepEqual(keys.map(k => k.label), ['ED25519', 'RSA']);
  assert.equal(keys[0].fingerprint, 'SHA256:' + (await import('node:crypto')).createHash('sha256').update('fixture-ed25519-key').digest('base64').replace(/=+$/, ''));
  assert.equal(knownHostsLine({ hostname: '10.0.0.5', port: 22, hash: false }, keys[0]), `10.0.0.5 ssh-ed25519 ${blob}`);
  assert.equal(knownHostsLine({ hostname: '10.0.0.5', port: 2222, hash: false }, keys[0]), `[10.0.0.5]:2222 ssh-ed25519 ${blob}`);
  assert.equal(knownHostsLine({ hostname: '10.0.0.5', port: 2222, alias: 'box', hash: false }, keys[0]), `box ssh-ed25519 ${blob}`);
  assert.match(knownHostsLine({ hostname: '10.0.0.5', port: 22, hash: true }, keys[0]), /^\|1\|[A-Za-z0-9+/]+=*\|[A-Za-z0-9+/]+=* ssh-ed25519 /);
  assert.equal(isUnknownHostKey('No ED25519 host key is known for 10.0.0.5 and you have requested strict checking.\nHost key verification failed.'), true);
  assert.equal(isUnknownHostKey('WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.'), false);
  // Setup check: absolute and ~/ folders resolve on the "server", and a missing /X that exists as ~/X is suggested.
  const home = fs.mkdtempSync(path.join(dir, 'home-')); fs.mkdirSync(path.join(home, 'Projects', 'app'), { recursive: true });
  const appFolder = fs.realpathSync(path.join(home, 'Projects', 'app'));
  const oldHome = process.env.HOME; process.env.HOME = home;
  try {
    assert.deepEqual(await checkSshProject(server, '~/Projects/app'), { path: appFolder });
    assert.deepEqual(await checkSshProject(server, appFolder + '/'), { path: appFolder });
    await assert.rejects(checkSshProject(server, '/Projects/app'), /doesn't exist on the server\. Did you mean ~\/Projects\/app\?/);
    await assert.rejects(checkSshProject(server, '~/projects/APP'), /Did you mean ~\/Projects\/app\?/);
    await assert.rejects(checkSshProject(server, '/no/such/folder'), err => !/Did you mean/.test(err.message));
    await assert.rejects(checkSshProject(server, 'Projects/app'), /Enter a remote folder/);
  } finally { process.env.HOME = oldHome; }
  const named = applySshConnection([], { displayName: ' Dev box ', hostname: 'josh@example.test', port: 2222 });
  assert.equal(named.saved.displayName, 'Dev box');
  assert.equal(named.saved.username, 'josh');
  assert.equal(named.saved.host, 'example.test');
  assert.equal(named.saved.port, 2222);
  assert.equal(named.saved.identityFile, undefined);
  const withKey = applySshConnection(named.connections, { displayName: 'Dev box', hostname: 'josh@example.test', identityFile: '~/keys/id' }, named.saved.id);
  assert.equal(withKey.connections.length, 1);
  assert.equal(withKey.saved.id, named.saved.id);
  assert.equal(withKey.saved.identityFile, '~/keys/id');
  assert.throws(() => applySshConnection([], { displayName: ' ', hostname: 'example.test' }), /display name/);
  assert.throws(() => applySshConnection([], { displayName: 'Box', hostname: 'user@' }), /user@host/);
  assert.throws(() => applySshConnection([], { displayName: 'Box', hostname: 'bad host' }), /hostname/);
  assert.deepEqual(normalizeSshConnections([{ id: '1', displayName: 'Ok', host: 'example.test' }, { id: '', displayName: 'No', host: 'example.test' }, null]), [{ id: '1', displayName: 'Ok', host: 'example.test' }]);
  console.log('PASS: SSH execution, access/approval/cancel controls, remote project creation and rollback, remote Git overview/branches/changes, local-filesystem guards, remote folder defaults, connection test, host key trust helpers, setup folder check, rename preservation, cleanup, mutation guard, shutdown, and saved SSH connections with display names.');
} finally {
  await service?.close(); fs.rmSync(dir, { recursive: true, force: true });
  delete globalThis.__sshProfile; delete globalThis.__sshSpawns; delete globalThis.__sshFixture; delete process.env.RELAY_SSH_TEST_SECRET;
}
