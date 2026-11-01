// Shadow-git checkpoints: pre-turn snapshots in a hidden repo (the real .git is never
// touched), whole/folder and per-file restore, a safety snapshot before rollback, caps.
// Real CheckpointService + real Git; coordinator wiring with stubbed runtimes.
import { build } from 'esbuild';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve('scratch');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'checkpoints-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-checkpoints-'));
globalThis.__rolesProfile = dir;
globalThis.__captured = [];
const stub = `const adapter={run:async ctx=>{globalThis.__captured.push(ctx);}};
export const codexAdapter=adapter,codexChatAdapter=adapter,claudeCodeAdapter=adapter,claudeChatAdapter=adapter,anthropicAdapter=adapter,openaiAdapter=adapter,xaiAdapter=adapter,museAdapter=adapter;
export const detectCodex=async()=>({available:true}),detectClaudeCode=detectCodex;
export const readOpenAIAccount=async()=>({signedIn:false}),readClaudeAccount=readOpenAIAccount,signInOpenAI=readOpenAIAccount,signOutOpenAI=readOpenAIAccount,addOpenAIAccount=readOpenAIAccount,selectOpenAIAccount=readOpenAIAccount,cancelOpenAISignIn=()=>{};`;
await build({
  stdin: { contents: "export {Coordinator} from './src/main/coordinator'; export {CheckpointService} from './src/main/checkpoints';", resolveDir: process.cwd() },
  outfile: path.join(dir, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'error',
  plugins: [{ name: 'offline', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'offline' }));
    b.onResolve({ filter: /^\.\/adapters\/(codex|claude-code|anthropic|openai-compatible)$/ }, a => a.importer.endsWith('coordinator.ts') ? { path: 'adapters', namespace: 'offline' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'offline' }, a => ({ loader: 'js', contents: a.path === 'electron'
      ? 'export const app={getPath:()=>globalThis.__rolesProfile}; export const protocol={}; export const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};'
      : stub }));
  } }],
});
const { Coordinator, CheckpointService } = createRequire(import.meta.url)(path.join(dir, 'test.cjs'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

try {
  // A real Git project: shadow snapshots never touch its history or status.
  const repo = path.join(outside, 'repo'); fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Relay Test'); git(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'b.txt'), 'bee\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'initial');
  const commitsBefore = git(repo, 'rev-list', '--count', 'HEAD');

  const svc = new CheckpointService(path.join(dir, 'shadow-store'));
  const first = await svc.snapshot(repo, 'Before turn 1');
  assert.ok(first?.id, 'the first snapshot is taken');
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD'), commitsBefore, 'the real history is untouched');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'the real working tree is untouched');
  assert.equal(await svc.snapshot(repo, 'Nothing changed'), null, 'no change, no new snapshot');

  fs.writeFileSync(path.join(repo, 'a.txt'), 'edited by the agent\n');
  fs.rmSync(path.join(repo, 'src', 'b.txt'));
  fs.writeFileSync(path.join(repo, 'new.txt'), 'created by the agent\n');
  const second = await svc.snapshot(repo, 'Before turn 2');
  assert.ok(second?.id && second.id !== first.id);
  const list = await svc.list(repo);
  assert.deepEqual(list.map(s => s.id), [second.id, first.id], 'snapshots list newest first');
  assert.equal(list[1].label, 'Before turn 1');

  // Whole-folder rollback: edits revert, deletions return, created files go, and a safety
  // snapshot of the pre-rollback state is taken first so the rollback itself is undoable.
  await svc.restore(repo, first.id);
  assert.equal(read(repo, 'a.txt'), 'one\n');
  assert.equal(read(repo, 'src', 'b.txt'), 'bee\n');
  assert.equal(fs.existsSync(path.join(repo, 'new.txt')), false, 'files created after the snapshot are removed');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'rollback leaves the real repository clean when it matches HEAD');
  assert.ok((await svc.list(repo)).length >= 3, 'snapshots accumulate');
  await svc.restore(repo, second.id);
  assert.equal(read(repo, 'a.txt'), 'edited by the agent\n', 'restoring the later snapshot undoes the rollback');
  // With unsaved changes present, rollback snapshots them first so they are not lost.
  fs.writeFileSync(path.join(repo, 'a.txt'), 'unsaved hand edit\n');
  await svc.restore(repo, first.id);
  const safety = (await svc.list(repo)).find(s => /Before rollback/.test(s.label));
  assert.ok(safety, 'a safety snapshot of unsaved changes precedes the rollback');
  await svc.restore(repo, safety.id);
  assert.equal(read(repo, 'a.txt'), 'unsaved hand edit\n', 'the safety snapshot brings unsaved changes back');
  await svc.restore(repo, second.id);

  // Per-file restore only touches that file; a folder path restores the folder.
  await svc.restoreFile(repo, first.id, 'a.txt');
  assert.equal(read(repo, 'a.txt'), 'one\n');
  assert.equal(fs.existsSync(path.join(repo, 'new.txt')), true, 'other files are left alone');
  await svc.restoreFile(repo, first.id, 'src');
  assert.equal(read(repo, 'src', 'b.txt'), 'bee\n', 'a directory restores from a checkpoint');

  // Escapes and unknown ids are refused.
  await assert.rejects(svc.restoreFile(repo, first.id, '../outside.txt'), /inside the folder/);
  await assert.rejects(svc.restore(repo, 'deadbeef'), /No checkpoint/);
  await assert.rejects(svc.restore(repo, '--help'), /No checkpoint/);

  // Count cap: the oldest snapshots are dropped, the newest kept, and kept ones still restore.
  const capped = path.join(outside, 'capped'); fs.mkdirSync(capped);
  for (let i = 0; i < 24; i++) { fs.writeFileSync(path.join(capped, 'f.txt'), `v${i}\n`); await svc.snapshot(capped, `turn ${i}`); }
  const kept = await svc.list(capped, 100);
  assert.equal(kept.length, 20, 'the snapshot count is capped at 20');
  assert.equal(kept[0].label, 'turn 23', 'the newest snapshot is kept');
  assert.equal(kept[19].label, 'turn 4', 'only the oldest snapshots are dropped');
  await svc.restore(capped, kept[19].id);
  assert.equal(read(capped, 'f.txt'), 'v4\n', 'the oldest kept snapshot still restores after pruning');

  // Size cap: over the byte budget, older snapshots are dropped until it fits (at least one is kept).
  const big = path.join(outside, 'big'); fs.mkdirSync(big);
  const small = new CheckpointService(path.join(dir, 'small-store'), { count: 20, bytes: 96 * 1024 });
  for (let i = 0; i < 4; i++) { fs.writeFileSync(path.join(big, 'blob.bin'), crypto.randomBytes(40 * 1024)); await small.snapshot(big, `big ${i}`); }
  const bigList = await small.list(big);
  assert.ok(bigList.length >= 1 && bigList.length < 4, 'the size cap drops older snapshots');
  assert.equal(bigList[0].label, 'big 3');

  // Concurrent snapshots of one folder are serialized instead of colliding on Git's index lock.
  const shared = path.join(outside, 'shared'); fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'x.txt'), 'x\n');
  const results = await Promise.all([0, 1, 2, 3].map(i => svc.snapshot(shared, `parallel ${i}`)));
  assert.equal(results.filter(Boolean).length, 1, 'one parallel snapshot records the change; the rest see no change');

  // The user's global Git config does not leak in: required signing would otherwise fail every commit.
  const signed = path.join(outside, 'signed'); fs.mkdirSync(signed);
  fs.writeFileSync(path.join(signed, 'y.txt'), 'y\n');
  const prevConfig = process.env.GIT_CONFIG_GLOBAL;
  const globalConfig = path.join(outside, 'gitconfig');
  fs.writeFileSync(globalConfig, '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = relay-no-such-gpg\n');
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  try { assert.ok(await svc.snapshot(signed, 'signed'), 'snapshots work with commit.gpgsign=true globally'); }
  finally { if (prevConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = prevConfig; }

  // Coordinator wiring: a project task snapshots before its turn and can roll back.
  const c = new Coordinator(async () => ({ response: 1 }));
  c.state.skillSources = [];
  const project = await c.projects.save({ name: 'Repo', path: repo, instructions: '', instructionFilePolicy: 'ask' });
  await c.projectTrust.confirm(project.id);
  const { id } = c.createBot({ name: 'Builder', runtime: 'claude-code' });
  const bot = c.state.bots.find(b => b.id === id); bot.permissions = 'auto';
  await c.startProjectTask(project.id, bot.id);
  const before = globalThis.__captured.length;
  await c.execute(bot.id, 'work', { initiation: 'user' });
  assert.ok(globalThis.__captured[before], 'the task ran');
  const checkpoints = await c.listTaskCheckpoints(bot.id);
  assert.ok(checkpoints.length >= 1, 'the turn took a checkpoint of the task folder');
  const folder = checkpoints[0].folder;
  const original = read(folder, 'a.txt');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'mangled by the agent\n');
  fs.writeFileSync(path.join(folder, 'stray.txt'), 'created by the agent\n');
  await c.restoreTaskCheckpoint(bot.id, checkpoints[0].id);
  assert.equal(read(folder, 'a.txt'), original, 'rollback restored the task file');
  assert.equal(fs.existsSync(path.join(folder, 'stray.txt')), false, 'rollback removed the file the turn created');
  assert.ok(c.state.messages[bot.id].some(m => /Rolled back/.test(m.text)), 'the rollback is recorded in the chat');
  c.closeMemory?.();

  console.log('checkpoints: all checks passed');
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* locked temp files */ }
  try { fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* locked temp files */ }
}
