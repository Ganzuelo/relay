// Shadow-git checkpoints: pre-turn snapshots of a task's folder in a hidden Git repository.
// The shadow repo lives in Relay's own store; the folder's real .git (if any) is never touched —
// no commits, branches or index changes appear in the user's history. A snapshot is taken before
// an agent's turn so a bad turn can be rolled back. Rollback first takes a safety snapshot of the
// current state, so a rollback is itself undoable. See docs/checkpoints.md.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointInfo } from '../shared/types';

export const MAX_CHECKPOINTS = 20;
export const MAX_CHECKPOINT_BYTES = 500 * 1024 * 1024;
const EXCLUDES = ['node_modules/', '.venv/', '__pycache__/'];
const BRANCH = 'refs/heads/checkpoints';
// The user's global Git config must not leak in: signing would prompt or fail, hooks and fsmonitor would run.
const ISOLATION = ['-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true',
  '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null')];

function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env: opts.env, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => err ? reject(new Error(((err as Error).message || 'git failed').slice(0, 500))) : resolve(String(stdout)));
  });
}

function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extra };
  delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE; delete env.GIT_OBJECT_DIRECTORY;
  return env;
}

function dirBytes(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else try { total += fs.statSync(p).size; } catch { /* gone */ }
    }
  };
  try { walk(dir); } catch { /* no store yet */ }
  return total;
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export class CheckpointService {
  /** Per-folder queue: Git's index lock allows one writer, and shared tasks can snapshot the same folder at once. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly store: string, private readonly limits = { count: MAX_CHECKPOINTS, bytes: MAX_CHECKPOINT_BYTES }) {}

  private key(folder: string): string {
    const resolved = path.resolve(folder);
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  }

  private shadowDir(folder: string): string {
    return path.join(this.store, `${crypto.createHash('sha1').update(this.key(folder)).digest('hex')}.git`);
  }

  private exclusive<T>(folder: string, work: () => Promise<T>): Promise<T> {
    const key = this.key(folder);
    const next = (this.locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    const settled = next.catch(() => undefined);
    this.locks.set(key, settled);
    void settled.then(() => { if (this.locks.get(key) === settled) this.locks.delete(key); });
    return next;
  }

  private git(folder: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
    return run('git', ['--git-dir', this.shadowDir(folder), '--work-tree', path.resolve(folder), ...ISOLATION, ...args], { env: cleanEnv(env) });
  }

  private async ensure(folder: string): Promise<void> {
    const dir = this.shadowDir(folder);
    if (fs.existsSync(path.join(dir, 'HEAD'))) return;
    fs.mkdirSync(dir, { recursive: true });
    const env = cleanEnv();
    await run('git', ['--git-dir', dir, 'init', '-q', '--bare'], { env });
    await run('git', ['--git-dir', dir, 'symbolic-ref', 'HEAD', BRANCH], { env });
    await run('git', ['--git-dir', dir, 'config', 'core.bare', 'false'], { env });
    await run('git', ['--git-dir', dir, 'config', 'user.name', 'Relay checkpoints'], { env });
    await run('git', ['--git-dir', dir, 'config', 'user.email', 'checkpoints@relay.invalid'], { env });
    await run('git', ['--git-dir', dir, 'config', 'gc.auto', '0'], { env });
    fs.mkdirSync(path.join(dir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'info', 'exclude'), EXCLUDES.join('\n') + '\n');
  }

  private async head(folder: string): Promise<string | undefined> {
    try { return (await this.git(folder, ['rev-parse', '--verify', '-q', 'HEAD'])).trim() || undefined; } catch { return undefined; }
  }

  private async treeFiles(folder: string, commit: string): Promise<Set<string>> {
    const out = await this.git(folder, ['ls-tree', '-r', '--name-only', '-z', commit]);
    return new Set(out.split('\0').filter(Boolean));
  }

  /** Snapshots the folder's current state. Returns null when nothing changed since the last snapshot. */
  snapshot(folder: string, label: string): Promise<CheckpointInfo | null> {
    return this.exclusive(folder, () => this.snapshotNow(folder, label));
  }

  /** `caps: false` defers pruning, so a commit about to be restored can't be dropped mid-rollback. */
  private async snapshotNow(folder: string, label: string, caps = true): Promise<CheckpointInfo | null> {
    if (!fs.statSync(folder).isDirectory()) throw new Error('Checkpoints cover folders only.');
    await this.ensure(folder);
    const head = await this.head(folder);
    if (head && !(await this.git(folder, ['status', '--porcelain', '-z', '--untracked-files=all'])).trim()) return null;
    await this.git(folder, ['add', '-A']);
    await this.git(folder, ['commit', '-q', '--allow-empty', '--no-verify', '-m', label.slice(0, 200) || 'Checkpoint']);
    if (caps) await this.enforceCaps(folder);
    const [record] = await this.listNow(folder, 1);
    return record ?? null;
  }

  list(folder: string, limit = this.limits.count): Promise<CheckpointInfo[]> {
    return this.exclusive(folder, () => this.listNow(folder, limit));
  }

  private async listNow(folder: string, limit: number): Promise<CheckpointInfo[]> {
    if (!fs.existsSync(path.join(this.shadowDir(folder), 'HEAD')) || !(await this.head(folder))) return [];
    const out = await this.git(folder, ['log', '--format=%H%x1f%ct%x1f%s', '-n', String(limit)]);
    return out.split('\n').filter(Boolean).map(line => {
      const [id, at, ...label] = line.split('\x1f');
      return { id, folder: path.resolve(folder), label: label.join('\x1f'), createdAt: Number(at) * 1000 };
    });
  }

  private async require(folder: string, id: string): Promise<string> {
    if (!/^[0-9a-f]{4,40}$/i.test(id)) throw new Error(`No checkpoint ${id} for this folder.`);
    const found = (await this.listNow(folder, this.limits.count * 2)).find(c => c.id.startsWith(id.toLowerCase()));
    if (!found) throw new Error(`No checkpoint ${id} for this folder.`);
    return found.id;
  }

  /** Restores the whole folder to a checkpoint. A safety snapshot of the current state is taken first. */
  restore(folder: string, id: string): Promise<void> {
    return this.exclusive(folder, async () => {
      const commit = await this.require(folder, id);
      await this.snapshotNow(folder, `Before rollback to ${commit.slice(0, 7)}`, false);
      const current = (await this.head(folder))!;
      const targetFiles = await this.treeFiles(folder, commit);
      const currentFiles = await this.treeFiles(folder, current);
      await this.git(folder, ['restore', '--source', commit, '--staged', '--worktree', '--', '.']);
      // Files created after the checkpoint (in the safety snapshot, absent from the target) go.
      const root = path.resolve(folder);
      for (const rel of currentFiles) {
        if (targetFiles.has(rel)) continue;
        const abs = path.resolve(root, rel);
        if (inside(root, abs)) fs.rmSync(abs, { force: true });
      }
      await this.snapshotNow(folder, `Restored checkpoint ${commit.slice(0, 7)}`);
    });
  }

  /** Restores one file (or folder) from a checkpoint, leaving everything else alone. */
  restoreFile(folder: string, id: string, rel: string): Promise<void> {
    return this.exclusive(folder, async () => {
      const commit = await this.require(folder, id);
      const root = path.resolve(folder);
      const clean = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const abs = path.resolve(root, clean);
      if (!clean || !inside(root, abs)) throw new Error('That path is not inside the folder.');
      const targetFiles = await this.treeFiles(folder, commit);
      if (targetFiles.has(clean) || [...targetFiles].some(f => f.startsWith(clean + '/'))) {
        await this.git(folder, ['restore', '--source', commit, '--worktree', '--', clean]);
      } else {
        fs.rmSync(abs, { force: true, recursive: true });
      }
    });
  }

  /**
   * Keeps the newest snapshots within the count and size caps. Older ones are dropped by rebuilding the kept chain
   * on a fresh root (same trees, labels and times), then pruning unreachable objects. Kept snapshots get new ids.
   */
  private async enforceCaps(folder: string): Promise<void> {
    const dir = this.shadowDir(folder);
    let all = await this.listNow(folder, this.limits.count + 50);
    if (all.length <= this.limits.count && dirBytes(dir) <= this.limits.bytes) return;
    let keep = Math.min(all.length, this.limits.count);
    while (keep >= 1) {
      await this.rebuild(folder, all.slice(0, keep));
      if (dirBytes(dir) <= this.limits.bytes || keep === 1) return;
      all = await this.listNow(folder, keep);
      keep = Math.max(1, Math.floor(keep / 2));
    }
  }

  private async rebuild(folder: string, newestFirst: CheckpointInfo[]): Promise<void> {
    let parent: string | undefined;
    for (const c of [...newestFirst].reverse()) {
      const date = `${Math.floor(c.createdAt / 1000)} +0000`;
      const tree = (await this.git(folder, ['rev-parse', `${c.id}^{tree}`])).trim();
      parent = (await this.git(folder, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', c.label || 'Checkpoint'],
        { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })).trim();
    }
    if (!parent) return;
    await this.git(folder, ['update-ref', BRANCH, parent]);
    await this.git(folder, ['reflog', 'expire', '--expire=now', '--all']);
    try { await this.git(folder, ['gc', '-q', '--prune=now']); } catch { /* old objects linger; retried next time */ }
  }
}
