// Offline SSH integration: real command runner + connection service, isolated profile and fake OpenSSH process.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
  stdin: { contents: "export * from './src/main/ssh'; export {ConnectionService} from './src/main/connections'; export {ProjectService} from './src/main/projects'; export * from './src/main/projectSsh';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'ssh-fixture', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    b.onResolve({ filter: /^node:child_process$/ }, a => a.importer.endsWith('/ssh.ts') ? ({ path: 'child_process', namespace: 'fixture' }) : undefined);
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__sshProfile}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : `import cp from 'child_process'; export const spawn=(exe,args,opts)=>{globalThis.__sshSpawns.push({exe,args,opts}); return cp.spawn(process.execPath,[globalThis.__sshFixture,...args],opts)};` }));
  } }],
});
const { sshArguments, runSsh, ConnectionService, ProjectService, createSshProject, removeProjectWithConnection } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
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
  assert.deepEqual(projects.docs(remote.id), []);
  assert.throws(() => projects.docPath(remote.id, 'README.md'), /SSH server/);
  assert.match((await projects.gitOverview(remote.id)).error, /Remote Git/);
  await assert.rejects(projects.branchCommits(remote.id, 'main'), /SSH server/);
  await assert.rejects(projects.uncommittedChanges(remote.id), /SSH server/);
  await assert.rejects(projects.prepare(remote.id, 'task', false), /SSH server/);
  const connectionCount = state.mcpConnections.length;
  await assert.rejects(createSshProject(projects, service, { ...projectInput, name: 'Duplicate folder' }, server), /already been added/);
  assert.equal(state.mcpConnections.length, connectionCount, 'Failed creation rolls back its SSH connection');
  await assert.rejects(createSshProject(projects, service, { ...projectInput, name: 'Invalid remote', path: 'relative/path' }, server), /absolute remote folder/);
  assert.equal(state.mcpConnections.length, connectionCount);
  // Use a local fake-remote directory to exercise the actual command runner's cwd default.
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
  console.log('PASS: SSH execution, access/approval/cancel controls, remote project creation and rollback, local-filesystem guards, remote folder defaults, connection test, rename preservation, cleanup, mutation guard and shutdown.');
} finally {
  await service?.close(); fs.rmSync(dir, { recursive: true, force: true });
  delete globalThis.__sshProfile; delete globalThis.__sshSpawns; delete globalThis.__sshFixture; delete process.env.RELAY_SSH_TEST_SECRET;
}
