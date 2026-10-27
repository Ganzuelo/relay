// Real disposable Git repositories and worktrees; no app launch or vendor calls.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const scratch = path.resolve('scratch');
fs.mkdirSync(scratch, { recursive: true });
const fixture = fs.mkdtempSync(path.join(scratch, 'projects-unit-'));
const repo = path.join(fixture, 'repository');
const storage = path.join(fixture, 'workspaces');
fs.mkdirSync(repo);
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim();
git(repo, 'init', '--initial-branch=main');
git(repo, 'config', 'core.autocrlf', 'false');
fs.mkdirSync(path.join(repo, 'src'));
fs.writeFileSync(path.join(repo, 'src', 'app.txt'), 'committed\n');
git(repo, 'add', '--', 'src/app.txt');
git(repo, '-c', 'user.name=Relay Test', '-c', 'user.email=test@relay.invalid', 'commit', '-m', 'fixture');
fs.writeFileSync(path.join(repo, 'src', 'app.txt'), 'user dirty content\n');
fs.writeFileSync(path.join(repo, 'private.txt'), 'untracked user content\n');
const before = git(repo, 'status', '--porcelain=v1');
const marker = path.join(fixture, 'hook-ran.txt').replaceAll('\\', '/');
fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 });

await build({ stdin: { contents: "export * from './src/main/projects'; export * from './src/main/sessions'; export {defaultState,loadState,saveState} from './src/main/store'; export * from './src/shared/projectActivity'; export * from './src/shared/projectModules';", resolveDir: process.cwd() },
  outfile: path.join(fixture, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', plugins: [{ name: 'profile', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const app={getPath:()=>globalThis.__projectsProfile}; export const safeStorage={};', loader: 'js' }));
  } }] });
globalThis.__projectsProfile = fixture;
const require = createRequire(import.meta.url);
const { ProjectService, canonicalFolder, foldersOverlap, projectLocation, defaultState, loadState, saveState, configuration, initializeSessions,
  projectActivity, projectTasks, sortProjects, agentProject, remoteLink, cloneSource, cloneRepository,
  projectModules, validateModules, ticketsShared, withTicketsModule } = require(path.join(fixture, 'test.cjs'));
const state = defaultState();
let changes = 0;
const service = new ProjectService({ state, workspaceRoot: storage, changed: () => changes++ });
const input = { name: 'Example', path: repo, instructions: 'Run the tests.', instructionFilePolicy: 'allow' };
const project = await service.save(input);
assert.equal(project.path, canonicalFolder(repo));
assert.equal(changes, 1);
await assert.rejects(() => service.save({ ...input, name: 'Duplicate' }), /already been added/);
await assert.rejects(() => service.save({ ...input, name: '@bad' }), /Project names/);
await assert.rejects(() => service.save({ ...input, name: 'Other', instructionFilePolicy: 'invalid' }), /policy/);
assert.throws(() => service.assertAgentName('EXAMPLE'), /same name/);
state.bots.push({ id: 'agent', name: 'Agent', label: '', runtime: 'codex', avatar: { shape: 'circle', color: 'blue' }, status: 'idle', unread: false, createdAt: Date.now(), lastActivityAt: Date.now() });
await assert.rejects(() => service.save({ ...input, name: 'agent' }), /same name/);
const alias = path.join(fixture, 'alias');
fs.symlinkSync(repo, alias, process.platform === 'win32' ? 'junction' : 'dir');
await assert.rejects(() => service.save({ ...input, name: 'Alias', path: alias }), /already been added/);
assert.equal((await projectLocation(alias)).resourceKey, (await projectLocation(repo)).resourceKey);
assert.equal(foldersOverlap(repo, path.join(repo, 'src')), true);
assert.equal(foldersOverlap(repo, repo + '-other'), false);

const [first, same] = await Promise.all([service.prepare(project.id, 'task-a', false), service.prepare(project.id, 'task-a', false)]);
assert.equal(first.id, same.id);
assert.equal(first.mode, 'git-worktree');
assert.equal(first.sourceDirty, true);
assert.equal(fs.readFileSync(path.join(first.executionPath, 'src', 'app.txt'), 'utf8'), 'committed\n');
assert.equal(fs.existsSync(path.join(first.executionPath, 'private.txt')), false);
assert.equal(fs.existsSync(marker), false, 'Workspace creation must not run checkout hooks');
const second = await service.prepare(project.id, 'task-b', false);
const competing = await Promise.allSettled([service.prepare(project.id, 'mixed-mode', false), service.prepare(project.id, 'mixed-mode', true)]);
assert.equal(competing[0].status, 'fulfilled');
assert.equal(competing[1].status, 'rejected', 'One task cannot concurrently prepare conflicting workspace modes');
fs.writeFileSync(path.join(first.executionPath, 'src', 'app.txt'), 'agent A change\n');
fs.writeFileSync(path.join(second.executionPath, 'src', 'app.txt'), 'agent B change\n');
assert.equal(fs.readFileSync(path.join(first.executionPath, 'src', 'app.txt'), 'utf8'), 'agent A change\n');
assert.equal(fs.readFileSync(path.join(repo, 'src', 'app.txt'), 'utf8'), 'user dirty content\n');
assert.equal(fs.readFileSync(path.join(repo, 'private.txt'), 'utf8'), 'untracked user content\n');
assert.equal(git(repo, 'status', '--porcelain=v1'), before);
assert.notEqual(first.branch, second.branch);
assert.equal(first.resourceKey, second.resourceKey, 'Worktrees share a repository integration resource');
assert.equal(await service.prepare(project.id, 'task-a', false, first), first);
await assert.rejects(() => service.prepare(project.id, 'task-a', false), /not recorded/);
await assert.rejects(() => service.prepare(project.id, 'task-a', false, { ...first, executionPath: repo }), /escaped/);
git(first.worktreePath, 'checkout', '--detach');
await assert.rejects(() => service.prepare(project.id, 'task-a', false, first));
git(first.worktreePath, 'checkout', first.branch);

const sub = await service.save({ ...input, name: 'Subfolder', path: path.join(repo, 'src') });
const nested = await service.prepare(sub.id, 'nested', false);
assert.equal(nested.executionPath, path.join(nested.worktreePath, 'src'));
assert.equal(nested.resourceKey, first.resourceKey);
const readOnly = await service.prepare(project.id, 'reader', true);
assert.equal(readOnly.mode, 'read-only');
assert.equal(readOnly.executionPath, canonicalFolder(repo));
await assert.rejects(() => service.prepare(project.id, 'reader', false, readOnly), /new task/);
// scratch is itself inside Relay's Git repository; use an external temp folder
// for a genuinely non-Git project rather than accidentally selecting the parent repo.
const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-notes-'));
const notes = await service.save({ ...input, name: 'Notes', path: nonGit });
assert.equal((await service.prepare(notes.id, 'notes-task', false)).mode, 'shared-serialized');
const unsafeStorage = new ProjectService({ state, workspaceRoot: path.join(repo, 'nested-workspaces'), changed() {} });
await assert.rejects(() => unsafeStorage.prepare(project.id, 'unsafe', false), /outside/);
assert.equal(fs.existsSync(path.join(repo, 'nested-workspaces')), false, 'Rejected storage must not create a folder in the source');
const unborn = path.join(fixture, 'unborn');
fs.mkdirSync(unborn); git(unborn, 'init');
const empty = await service.save({ ...input, name: 'Unborn', path: unborn });
await assert.rejects(() => service.prepare(empty.id, 'unborn-task', false));
const bare = path.join(fixture, 'bare.git');
fs.mkdirSync(bare); git(bare, 'init', '--bare');
await assert.rejects(() => service.save({ ...input, name: 'Bare', path: bare }), /working tree/);

initializeSessions(state);
const bot = state.bots[0], task = bot.sessions[0];
const original = configuration(bot, state);
task.projectId = project.id; task.workspace = first;
assert.notEqual(configuration(bot, state), original);
const attached = configuration(bot, state);
project.instructions = 'Different instructions';
assert.notEqual(configuration(bot, state), attached);
const restart = new ProjectService({ state, workspaceRoot: storage, changed() {} });
assert.equal(await restart.prepare(project.id, 'task-a', false, first), first);
const moved = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-moved-'));
bot.status = 'working';
await assert.rejects(() => service.update(project.id, { path: moved }), /Stop agents/);
bot.status = 'idle';
await service.update(project.id, { path: moved });
assert.equal(project.path, canonicalFolder(moved));
assert.equal(task.workspace, first, 'Location editing preserves workspace records');
await service.update(project.id, { path: repo });
saveState(state, true);
const restored = loadState();
assert.deepEqual(restored.projects, state.projects);
assert.deepEqual(restored.bots[0].sessions[0].workspace, first);
const legacy = structuredClone(state); delete legacy.projects;
fs.writeFileSync(path.join(fixture, 'relay', 'state.json'), JSON.stringify(legacy));
assert.deepEqual(loadState().projects, []);

// Sidebar fields: defaults, migration of older saved projects, and the list/update/remove API.
assert.deepEqual([project.icon, project.color, project.pinned, typeof project.lastActivityAt], ['folder', 'black', false, 'number']);
const older = structuredClone(state);
for (const p of older.projects) { delete p.icon; delete p.color; delete p.pinned; delete p.lastActivityAt; }
// Projects saved with a tint index move to the matching agent color; an unknown index falls back to black.
older.projects[0].tint = 1;
older.projects[1].tint = 99;
fs.writeFileSync(path.join(fixture, 'relay', 'state.json'), JSON.stringify(older));
const migrated = loadState().projects;
assert.deepEqual(migrated.map(p => p.color), ['blue', 'black', ...migrated.slice(2).map(() => 'black')]);
for (const p of migrated) {
  assert.deepEqual([p.icon, 'tint' in p, p.pinned], ['folder', false, false]);
  assert.equal(p.lastActivityAt, p.createdAt, 'Older projects order by when they were added');
}
const styled = await service.save({ ...input, name: 'Styled', path: fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-styled-')), icon: 'rocket', color: 'green' });
assert.deepEqual([styled.icon, styled.color], ['rocket', 'green']);
assert.equal((await service.update(styled.id, { color: '#12ab34' })).color, '#12ab34');
await assert.rejects(() => service.update(styled.id, { color: 'teal' }), /color/);
await assert.rejects(() => service.update(styled.id, { color: 3 }), /color/);
await assert.rejects(() => service.update(styled.id, { icon: '<svg>' }), /icon/);
await assert.rejects(() => service.update(styled.id, { name: 'a@b' }), /Project names/);
await assert.rejects(() => service.update(styled.id, { name: 'example' }), /already exists/);
await assert.rejects(() => service.update(styled.id, { name: 'Agent' }), /same name as an agent/);
await assert.rejects(() => service.update(styled.id, { pinned: 'yes' }), /pinned/);
const pinnedAt = styled.lastActivityAt;
assert.equal((await service.update(styled.id, { pinned: true })).pinned, true);
assert.equal((await service.update(styled.id, { icon: 'bug', color: 'violet' })).pinned, true, 'Restyling keeps the pin');
assert.equal(styled.lastActivityAt, pinnedAt, 'Pinning and restyling are not task activity');
service.touch(styled.id);
assert.ok(styled.lastActivityAt >= pinnedAt);
assert.equal(service.list().find(p => p.id === styled.id).folderMissing, false);
fs.rmSync(styled.path, { recursive: true });
assert.equal(service.list().find(p => p.id === styled.id).folderMissing, true);
assert.equal((await service.update(styled.id, { name: 'Styled renamed' })).name, 'Styled renamed', 'A project with a missing folder can still be renamed');
await assert.rejects(() => service.save({ ...input, name: 'Gone', path: styled.path }), /ENOENT|no such file/i);
const relocated = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-project-relocated-'));
assert.equal((await service.update(styled.id, { path: relocated })).path, canonicalFolder(relocated), 'Locate folder works for a project without tasks');

// Removing forgets the project only, and refuses while an agent is working in it.
const notesFolder = notes.path, worktreeCount = git(repo, 'worktree', 'list').split('\n').length;
bot.status = 'working';
task.projectId = notes.id;
assert.throws(() => service.remove(notes.id), /working in this project/);
bot.status = 'idle';
service.remove(notes.id);
assert.equal(state.projects.some(p => p.id === notes.id), false);
assert.ok(fs.existsSync(notesFolder), 'Removing a project never touches its folder');
assert.equal(git(repo, 'worktree', 'list').split('\n').length, worktreeCount, 'Removing a project never touches worktrees');
assert.throws(() => service.remove(notes.id), /not found/);
task.projectId = project.id;

// Live activity from sample tasks (nothing creates project tasks until stages 1–2).
const sample = (id, name, status, sessions, extra = {}) => ({ id, name, label: '', runtime: 'codex', avatar: { shape: 'circle', color: 'blue' }, status, unread: false,
  createdAt: 1, lastActivityAt: 1, sessions, activeSessionId: sessions[0]?.id, ...extra });
const session = (id, projectId, createdAt, workspace) => ({ id, title: `Task ${id}`, createdAt, configuration: '', checkpoint: {}, carryover: '', projectId, workspace });
const relay = { id: 'p-relay', name: 'Relay', pinned: false, lastActivityAt: 10 };
const site = { id: 'p-site', name: 'Site', pinned: false, lastActivityAt: 50 };
const pinned = { id: 'p-pinned', name: 'Pinned', pinned: true, lastActivityAt: 1 };
const quiet = { bots: [sample('b0', 'Idle', 'idle', [session('s0', 'p-relay', 1)])] };
assert.deepEqual(projectActivity(quiet, relay), { live: [], dot: null, subtitle: 'No active tasks', label: 'Relay project', unread: false });
const bluey = sample('b1', 'Bluey', 'working', [session('s1', 'p-relay', 5)], { lastActivityAt: 100 });
const reviewed = sample('b2', 'Chilli', 'idle', [session('s2', 'p-site', 9), session('s3', 'p-relay', 3, { mode: 'git-worktree', branch: 'relay/task/x' })]);
const team = { bots: [bluey, reviewed], projects: [relay, site, pinned] };
let activity = projectActivity(team, relay);
assert.equal(activity.dot, 'working');
assert.equal(activity.subtitle, 'Bluey working · 1 to review');
assert.equal(activity.label, 'Relay project, 1 agent working, 1 to review');
assert.deepEqual(activity.live.map(t => [t.session.id, t.status]), [['s1', 'working'], ['s3', 'review']]);
assert.equal(projectActivity(team, site).subtitle, 'No active tasks', 'An idle task without a branch is finished');
const bandit = sample('b3', 'Bandit', 'waiting', [session('s4', 'p-relay', 7)], { unread: true });
team.bots.push(bandit);
activity = projectActivity(team, relay);
assert.equal(activity.dot, 'approval', 'Amber takes priority over green');
assert.equal(activity.subtitle, 'Bandit needs approval · Bluey working · 1 to review');
assert.equal(activity.label, 'Relay project, 1 agent working, 1 needs approval, 1 to review, Unread activity');
assert.equal(activity.live[0].bot.name, 'Bandit', 'Approvals come first');
assert.equal(activity.unread, true);
team.bots.push(sample('b4', 'Muffin', 'working', [session('s5', 'p-relay', 8)]), sample('b5', 'Bingo', 'waiting', [session('s6', 'p-relay', 2)]));
assert.equal(projectActivity(team, relay).subtitle, '2 need approval · 2 agents working · 1 to review');
assert.equal(projectActivity(team, relay).label, 'Relay project, 2 agents working, 2 need approval, 1 to review, Unread activity');
assert.deepEqual(projectTasks(team, 'p-site').map(t => [t.session.id, t.status]), [['s2', null]], 'Finished tasks appear on the project page');
assert.deepEqual(sortProjects(team, [relay, site, pinned]).map(p => p.id), ['p-pinned', 'p-relay', 'p-site'], 'Pinned first, then the latest agent activity');
assert.equal(agentProject(team, bluey)?.name, 'Relay');
assert.equal(agentProject(team, reviewed)?.name, 'Site');
assert.equal(agentProject({ projects: [] }, bluey), undefined);

// Editing a project keeps its ticket prefix (tickets themselves: npm run test:tickets).
{
  service.get(project.id).ticketPrefix = 'FIX';
  await service.update(project.id, { instructions: 'Changed.' });
  assert.equal(service.get(project.id).ticketPrefix, 'FIX', 'editing the project keeps its ticket prefix');
}

// Git overview: current/base branch, uncommitted count, task branches, ahead/behind and branch commits. Read-only.
{
  const head = git(repo, 'rev-parse', 'HEAD');
  const feature = git(repo, 'commit-tree', 'HEAD^{tree}', '-p', head, '-m', 'feature work');
  git(repo, 'update-ref', 'refs/heads/feature', feature);
  const statusBefore = git(repo, 'status', '--porcelain=v1');
  const g = await service.gitOverview(project.id);
  assert.equal(g.repo, true); assert.equal(g.error, undefined);
  assert.equal(g.current, 'main'); assert.equal(g.base, 'main');
  assert.equal(g.uncommitted, statusBefore.split(/\n/).length, 'dirty and untracked files are counted');
  const byName = Object.fromEntries(g.branches.map(b => [b.name, b]));
  assert.equal(byName.main.current, true); assert.equal(byName.main.ahead, undefined, 'the base has no ahead/behind');
  assert.deepEqual([byName.feature.ahead, byName.feature.behind], [1, 0]);
  assert.equal(g.branches.some(b => b.relayTask), true, 'task worktree branches are marked');
  assert.equal(g.recent[0].subject, 'fixture');
  assert.deepEqual((await service.branchCommits(project.id, 'feature')).map(c => c.subject), ['feature work'], 'only commits not on the base');
  assert.deepEqual((await service.branchCommits(project.id, 'main')).map(c => c.subject), ['fixture']);
  await assert.rejects(() => service.branchCommits(project.id, '--all'), /Invalid branch/);
  await assert.rejects(() => service.branchCommits(project.id, 'gone'), /no branch/);
  const listed = await service.uncommittedChanges(project.id);
  assert.equal(listed.total, g.uncommitted, 'the list matches the badge count');
  assert.deepEqual(listed.changes.find(c => c.path === 'src/app.txt'), { path: 'src/app.txt', kind: 'modified', staged: false });
  assert.equal(listed.changes.find(c => c.path === 'private.txt')?.kind, 'untracked');
  // A staged rename and a file name with spaces.
  fs.writeFileSync(path.join(repo, 'old name.txt'), 'rename me\n');
  git(repo, 'add', '--', 'old name.txt');
  git(repo, '-c', 'user.name=Relay Test', '-c', 'user.email=test@relay.invalid', 'commit', '-q', '-m', 'to rename', '--', 'old name.txt');
  git(repo, 'mv', 'old name.txt', 'new name.txt');
  const renamed = (await service.uncommittedChanges(project.id)).changes.find(c => c.kind === 'renamed');
  assert.deepEqual(renamed, { path: 'new name.txt', from: 'old name.txt', kind: 'renamed', staged: true });
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  fs.writeFileSync(path.join(repo, 'src', 'app.txt'), 'user dirty content\n');
  assert.equal(git(repo, 'status', '--porcelain=v1'), statusBefore, 'reading Git changes nothing');
  git(repo, 'update-ref', '-d', 'refs/heads/feature');
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-plain-')); // outside any repository
  const notRepo = await service.save({ ...input, name: 'Plain', path: plain });
  assert.equal((await service.gitOverview(notRepo.id)).repo, false);
  service.remove(notRepo.id);
}

// Repository link and project docs (header link and Docs section).
{
  assert.deepEqual(cloneSource('Ganzuelo/relay'), { url: 'https://github.com/Ganzuelo/relay.git', name: 'relay' });
  assert.deepEqual(cloneSource(' https://github.com/Ganzuelo/relay '), { url: 'https://github.com/Ganzuelo/relay', name: 'relay' });
  assert.deepEqual(cloneSource('git@github.com:Ganzuelo/relay.git'), { url: 'git@github.com:Ganzuelo/relay.git', name: 'relay' });
  assert.equal(cloneSource('github.com/a/b').url, 'https://github.com/a/b');
  for (const bad of ['', '--upload-pack=x', 'relay', 'file:///c/repo', 'C:/repos/relay', 'owner/repo extra']) assert.throws(() => cloneSource(bad), /owner\/repo/, bad);
  fs.mkdirSync(path.join(fixture, 'clone-parent', 'relay'), { recursive: true });
  await assert.rejects(() => cloneRepository('Ganzuelo/relay', path.join(fixture, 'clone-parent')), /already exists/, 'never clones over an existing folder');
  await assert.rejects(() => cloneRepository('Ganzuelo/relay', path.join(fixture, 'missing-parent')), /Choose the folder/);
  assert.deepEqual(remoteLink('git@github.com:Ganzuelo/relay.git'), { url: 'https://github.com/Ganzuelo/relay', label: 'Ganzuelo/relay', github: true });
  assert.deepEqual(remoteLink('https://user:secret@github.com/Ganzuelo/relay.git'), { url: 'https://github.com/Ganzuelo/relay', label: 'Ganzuelo/relay', github: true }, 'credentials are dropped');
  assert.equal(remoteLink('ssh://git@gitlab.example.com:2222/team/sub/app.git').url, 'https://gitlab.example.com/team/sub/app');
  assert.equal(remoteLink('C:/repos/local.git'), undefined);
  assert.equal(remoteLink('file:///srv/repo.git'), undefined);
  git(repo, 'remote', 'add', 'origin', 'git@github.com:Example/app.git');
  const project = service.list().find(p => p.path === canonicalFolder(repo)) ?? await service.save({ ...input, name: 'Docs', path: repo });
  assert.equal((await service.gitOverview(project.id)).remote?.label, 'Example/app');
  git(repo, 'remote', 'remove', 'origin');
  fs.writeFileSync(path.join(repo, 'README.md'), 'intro\n\n# Example app\n');
  fs.mkdirSync(path.join(repo, 'docs', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'deep', 'plan.md'), 'no heading');
  fs.mkdirSync(path.join(repo, 'docs', 'node_modules'));
  fs.writeFileSync(path.join(repo, 'docs', 'node_modules', 'skip.md'), '# skip');
  fs.writeFileSync(path.join(repo, 'src', 'code-notes.md'), '# not a docs folder');
  const docs = await service.docs(project.id);
  assert.deepEqual(docs.map(d => d.path).sort(), ['README.md', 'docs/deep/plan.md']);
  assert.equal(docs.find(d => d.path === 'README.md').title, 'Example app');
  assert.equal(docs.find(d => d.path === 'docs/deep/plan.md').title, 'plan');
  assert.equal(service.docPath(project.id, 'docs/deep/plan.md'), path.join(canonicalFolder(repo), 'docs', 'deep', 'plan.md'));
  assert.equal(await service.openDoc(project.id, 'docs/deep/plan.md'), path.join(canonicalFolder(repo), 'docs', 'deep', 'plan.md'));
  assert.throws(() => service.docPath(project.id, '../outside.md'), /isn't in this project/);
  assert.throws(() => service.docPath(project.id, 'src/app.txt'), /Only Markdown/);

  // Docs module folders: only the chosen folders are listed, `.` is the root's own files, links out of the project are skipped.
  assert.deepEqual(await service.docFolders(project.id), [{ path: '.', count: 1 }, { path: 'docs/deep', count: 1 }, { path: 'src', count: 1 }]);
  await service.update(project.id, { modules: [{ kind: 'docs', folders: ['src/'] }] });
  assert.deepEqual((await service.docs(project.id)).map(d => d.path), ['src/code-notes.md']);
  await service.update(project.id, { modules: [{ kind: 'docs', folders: ['.', 'docs'] }] });
  assert.deepEqual((await service.docs(project.id)).map(d => d.path).sort(), ['README.md', 'docs/deep/plan.md']);
  const outside = path.join(fixture, 'outside-docs');
  fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.md'), '# secret');
  fs.symlinkSync(outside, path.join(repo, 'linked-docs'), 'junction');
  await service.update(project.id, { modules: [{ kind: 'docs', folders: ['linked-docs'] }] });
  assert.deepEqual(await service.docs(project.id), [], 'a folder linking out of the project is skipped');
  fs.rmSync(path.join(repo, 'linked-docs'));
  for (const bad of ['../x', '/etc', 'C:/x', 'a/../b', 'a//b']) await assert.rejects(() => service.update(project.id, { modules: [{ kind: 'docs', folders: [bad] }] }), /inside the project/, bad);
  await service.update(project.id, { modules: [{ kind: 'docs' }] });
  for (const f of ['README.md', 'src/code-notes.md']) fs.rmSync(path.join(repo, f));
  fs.rmSync(path.join(repo, 'docs'), { recursive: true });
}
{
  // Modules: older projects show every module; new ones start with Repository only when there's a repository.
  assert.deepEqual(projectModules({}).map(m => m.kind), ['repository', 'docs', 'tickets', 'deployments']);
  assert.deepEqual(projectModules({ modules: [] }), []);
  assert.deepEqual(validateModules([{ kind: 'tickets', private: false }, { kind: 'docs', folders: ['./docs/', 'docs'] }]), [{ kind: 'tickets' }, { kind: 'docs', folders: ['docs'] }]);
  assert.throws(() => validateModules([{ kind: 'docs' }, { kind: 'docs' }]), /once/);
  assert.throws(() => validateModules([{ kind: 'vercel' }]), /Invalid project module/);
  assert.throws(() => validateModules([{ kind: 'tickets', private: 'yes' }]), /tickets setting/);
  assert.equal(ticketsShared({}), true);
  assert.equal(ticketsShared({ modules: [] }), true, 'a project without the module still takes tickets');
  assert.equal(ticketsShared({ modules: [{ kind: 'tickets', private: true }] }), false);
  assert.deepEqual(withTicketsModule({ modules: [{ kind: 'docs' }] }), [{ kind: 'docs' }, { kind: 'tickets' }]);
  assert.equal(withTicketsModule({}), undefined);

  fs.mkdirSync(path.join(repo, 'src', 'modules-sub'), { recursive: true });
  const gitProject = await service.save({ ...input, name: 'Modules git', path: path.join(repo, 'src', 'modules-sub') });
  assert.deepEqual(gitProject.modules, [{ kind: 'repository' }]);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-plain-modules-'));
  const plainProject = await service.save({ ...input, name: 'Modules plain', path: plain });
  assert.deepEqual(plainProject.modules, []);
  await service.update(plainProject.id, { modules: [{ kind: 'tickets' }] });
  await service.update(plainProject.id, { repository: { url: 'https://github.com/Example/plain' } });
  assert.deepEqual(service.get(plainProject.id).modules.map(m => m.kind), ['repository', 'tickets'], 'linking a repository brings its module in');
  await service.update(plainProject.id, { modules: [{ kind: 'tickets' }] });
  await service.update(plainProject.id, { name: 'Modules plain 2' });
  assert.deepEqual(service.get(plainProject.id).modules, [{ kind: 'tickets' }], 'other edits keep a removed Repository module removed');
  delete service.get(gitProject.id).modules;
  await service.update(gitProject.id, { name: 'Modules git 2', repository: { url: 'https://github.com/Example/git' } });
  assert.equal(service.get(gitProject.id).modules, undefined, 'older projects keep showing everything');
  for (const p of [gitProject, plainProject]) service.remove(p.id);
  fs.rmSync(plain, { recursive: true });
}
console.log('PASS: real worktree isolation, dirty/untracked preservation, hooks disabled, atomic setup, aliases, subfolders, branch/path guards, non-Git mode, recovery, configuration and persistence; sidebar fields, migration, list/update/remove and live activity from sample tasks; ticket prefixes kept on edit, the read-only Git overview, the repository link, clone addresses and project docs; project modules, docs folders and their path guards. No vendor calls.');
