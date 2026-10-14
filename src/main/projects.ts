import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AppState, Project, ProjectInfo, ProjectInput, ProjectPatch, ProjectWorkspace } from '../shared/types';
import { PROJECT_TINT_COUNT } from '../shared/types';
import { comparablePath, realFolderPath } from './paths';

/** Fills sidebar fields that projects saved before them don't have. */
export function withProjectDefaults(project: Project): Project {
  if (typeof project.icon !== 'string') project.icon = 'folder';
  if (!(Number.isInteger(project.tint) && project.tint >= 0 && project.tint < PROJECT_TINT_COUNT)) project.tint = 0;
  if (typeof project.pinned !== 'boolean') project.pinned = false;
  if (typeof project.lastActivityAt !== 'number') project.lastActivityAt = project.createdAt ?? Date.now();
  return project;
}

const isFolder = (folder: string) => { try { return fs.statSync(folder).isDirectory(); } catch { return false; } };

export function canonicalFolder(input: string): string {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Choose an absolute project folder.');
  const real = realFolderPath(input);
  if (!fs.statSync(real).isDirectory()) throw new Error('Choose a project folder, not a file.');
  return path.normalize(real);
}

/** Resolve existing ancestors before creating a directory, including junction aliases. */
function futureFolder(input: string): string {
  let ancestor = path.resolve(input);
  const missing: string[] = [];
  while (!fs.existsSync(ancestor)) {
    missing.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('The workspace storage root is unavailable.');
    ancestor = parent;
  }
  return path.join(canonicalFolder(ancestor), ...missing);
}

const identity = comparablePath;
function folderContains(root: string, child: string): boolean {
  const rel = path.relative(identity(root), identity(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
export function foldersOverlap(a: string, b: string): boolean {
  return folderContains(a, b) || folderContains(b, a);
}

async function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG)/i.test(key)) delete env[key];
    // Preparing a workspace must not execute repository/global checkout hooks.
    execFile('git', ['-c', `core.hooksPath=${os.devNull}`, '-C', cwd, ...args], { env, windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (/detected dubious ownership/i.test(stderr)) { reject(new Error(UNTRUSTED_REPOSITORY)); return; }
      if (error) { reject(Object.assign(new Error(stderr.trim() || error.message), { code: error.code })); return; }
      resolve(stdout.trim());
    });
  });
}

/** Git refuses repositories another account owns, which includes most on network drives, until the user trusts them. */
export const UNTRUSTED_REPOSITORY = 'Git doesn’t trust this repository folder because another account owns it, which is usual on a network drive.';

/** Adds the repository at `folder` to the user's global safe.directory list, using the exact entry Git asks for. */
export async function trustRepository(folder: string): Promise<void> {
  const stderr = await new Promise<string>(resolve =>
    execFile('git', ['-C', canonicalFolder(folder), 'rev-parse', '--show-toplevel'], { windowsHide: true, timeout: 30000, encoding: 'utf8' }, (_error, _stdout, err) => resolve(err)));
  if (!/detected dubious ownership/i.test(stderr)) return;
  const entry = /safe\.directory '([^']+)'/.exec(stderr)?.[1];
  if (!entry) throw new Error('Git didn’t say which folder to trust. Run the git config command it suggests yourself.');
  await new Promise<void>((resolve, reject) =>
    execFile('git', ['config', '--global', '--add', 'safe.directory', entry], { windowsHide: true, timeout: 30000, encoding: 'utf8' }, (error, _stdout, err) =>
      error ? reject(new Error(err.trim() || error.message)) : resolve()));
}

export interface ProjectLocation { folder: string; repositoryRoot?: string; resourceKey: string }
export async function projectLocation(input: string): Promise<ProjectLocation> {
  const folder = canonicalFolder(input);
  if (fs.existsSync(path.join(folder, 'HEAD')) && fs.existsSync(path.join(folder, 'objects')) &&
      await git(folder, ['rev-parse', '--is-bare-repository']) === 'true') throw new Error('Choose a repository working tree, not a bare Git repository.');
  // Check filesystem metadata first so "not a repository" doesn't mask a missing Git executable,
  // permissions error, unsafe-directory refusal or broken repository.
  let current = folder, found = false;
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) { found = true; break; }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (!found) return { folder, resourceKey: identity(folder) };
  const repositoryRoot = canonicalFolder(await git(folder, ['rev-parse', '--show-toplevel']));
  const common = await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return { folder, repositoryRoot, resourceKey: identity(canonicalFolder(common)) };
}

/** Project metadata and task workspaces. This layer never launches an agent or merges/deletes work. */
export class ProjectService {
  private preparations = new Map<string, { readOnly: boolean; existingId?: string; operation: Promise<ProjectWorkspace> }>();
  private creatingProjects = new Set<string>();
  constructor(private host: { state: AppState; workspaceRoot: string; changed(): void }) {}

  private validateName(name: string, id?: string) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40 || /[\n\r@]/.test(name)) throw new Error('Project names must be 1–40 characters without @ or line breaks.');
    const clean = name.trim();
    const key = clean.toLowerCase();
    if (this.host.state.bots.some(b => b.name.trim().toLowerCase() === key)) throw new Error('A project cannot have the same name as an agent.');
    if (this.host.state.projects.some(p => p.id !== id && p.name.toLowerCase() === key)) throw new Error('A project with this name already exists.');
    return clean;
  }

  assertAgentName(name: string) {
    if (this.host.state.projects.some(p => p.name.toLowerCase() === name.trim().toLowerCase())) throw new Error('An agent cannot have the same name as a project.');
  }

  async save(input: ProjectInput, id?: string): Promise<Project> {
    const name = this.validateName(input.name, id);
    if (typeof input.instructions !== 'string' || input.instructions.length > 8000) throw new Error('Project instructions must be 8,000 characters or fewer.');
    if (!['allow', 'ask', 'never'].includes(input.instructionFilePolicy)) throw new Error('Invalid instruction-file policy.');
    if (input.icon !== undefined && (typeof input.icon !== 'string' || !/^[a-z0-9-]{1,40}$/.test(input.icon))) throw new Error('Invalid project icon.');
    if (input.tint !== undefined && !(Number.isInteger(input.tint) && input.tint >= 0 && input.tint < PROJECT_TINT_COUNT)) throw new Error('Invalid project tint.');
    const existing = id ? this.host.state.projects.find(p => p.id === id) : undefined;
    if (id && !existing) throw new Error('Project not found.');
    const reservation = id ?? name.toLowerCase();
    if (this.creatingProjects.has(reservation)) throw new Error('This project is already being saved.');
    this.creatingProjects.add(reservation);
    try {
      // An unchanged folder was validated when it was added; skipping discovery lets a project whose folder
      // went missing still be renamed or restyled.
      const location = existing && input.path === existing.path ? { folder: existing.path } : await projectLocation(input.path);
      // Revalidate after async repository discovery, so concurrent saves/renames cannot race.
      this.validateName(name, id);
      if (this.host.state.projects.some(p => p.id !== id && identity(p.path) === identity(location.folder))) throw new Error('This project folder has already been added.');
      if (existing && identity(existing.path) !== identity(location.folder) && this.host.state.bots.some(b => b.sessions?.some(s => s.projectId === id))) throw new Error('This project has tasks. Add the new folder as a separate project.');
      const now = Date.now();
      const project: Project = { id: id ?? randomUUID(), name, path: location.folder, instructions: input.instructions.trim(), instructionFilePolicy: input.instructionFilePolicy,
        icon: input.icon ?? existing?.icon ?? 'folder', tint: input.tint ?? existing?.tint ?? 0, pinned: existing?.pinned ?? false,
        lastActivityAt: existing?.lastActivityAt ?? now, createdAt: existing?.createdAt ?? now };
      if (existing) Object.assign(existing, project); else this.host.state.projects.push(project);
      this.host.changed();
      return existing ?? project;
    } finally { this.creatingProjects.delete(reservation); }
  }

  get(id: string): Project {
    const project = this.host.state.projects.find(p => p.id === id);
    if (!project) throw new Error('Project not found.');
    return project;
  }

  list(): ProjectInfo[] {
    return this.host.state.projects.map(p => ({ ...p, folderMissing: !isFolder(p.path) }));
  }

  /** Pinning applies directly; other fields go through save's validation. */
  async update(id: string, patch: ProjectPatch): Promise<Project> {
    const existing = this.get(id);
    const { pinned, ...fields } = patch ?? {};
    if (pinned !== undefined && typeof pinned !== 'boolean') throw new Error('Invalid pinned value.');
    const project = Object.keys(fields).length ? await this.save({ name: existing.name, path: existing.path, instructions: existing.instructions,
      instructionFilePolicy: existing.instructionFilePolicy, icon: existing.icon, tint: existing.tint, ...fields }, id) : existing;
    if (pinned !== undefined && project.pinned !== pinned) { project.pinned = pinned; this.host.changed(); }
    return project;
  }

  /** Forgets the project in Relay. Its folder, branches and task worktrees are never touched. */
  remove(id: string) {
    this.get(id);
    if (this.host.state.bots.some(b => (b.status === 'working' || b.status === 'waiting') && b.sessions?.find(s => s.id === b.activeSessionId)?.projectId === id))
      throw new Error('An agent is working in this project. Stop it before removing the project.');
    this.host.state.projects = this.host.state.projects.filter(p => p.id !== id);
    this.host.changed();
  }

  /** Records that a task in the project changed state. */
  touch(id: string) {
    const project = this.host.state.projects.find(p => p.id === id);
    if (!project) return;
    project.lastActivityAt = Date.now();
    this.host.changed();
  }

  /** Idempotent per task; concurrent preparation cannot create two branches/worktrees. */
  prepare(projectId: string, taskId: string, readOnly: boolean, existing?: ProjectWorkspace): Promise<ProjectWorkspace> {
    const key = `${projectId}:${taskId}`;
    const pending = this.preparations.get(key);
    if (pending) {
      if (pending.readOnly !== readOnly || pending.existingId !== existing?.id) return Promise.reject(new Error('This task is already preparing a different workspace.'));
      return pending.operation;
    }
    const operation = this.prepareWorkspace(projectId, taskId, readOnly, existing);
    const tracked = operation.finally(() => { if (this.preparations.get(key)?.operation === tracked) this.preparations.delete(key); });
    this.preparations.set(key, { readOnly, existingId: existing?.id, operation: tracked });
    return tracked;
  }

  private async prepareWorkspace(projectId: string, taskId: string, readOnly: boolean, existing?: ProjectWorkspace): Promise<ProjectWorkspace> {
    if (typeof taskId !== 'string' || !taskId) throw new Error('A task ID is required.');
    const project = this.get(projectId);
    const selectedPath = project.path;
    const location = await projectLocation(selectedPath);
    if (this.get(projectId).path !== selectedPath) throw new Error('The project folder changed during workspace preparation.');
    if (existing) {
      if (existing.projectId !== projectId || identity(existing.projectPath) !== identity(location.folder) || existing.resourceKey !== location.resourceKey) throw new Error('The saved workspace no longer matches this project.');
      const mode = readOnly ? 'read-only' : location.repositoryRoot ? 'git-worktree' : 'shared-serialized';
      // A read-only run may use its task's existing isolated worktree, but cannot silently
      // upgrade a read-only/shared assignment into an isolated writing workspace.
      if (!readOnly && existing.mode !== mode) throw new Error('Start a new task after changing workspace permissions.');
      if (existing.mode === 'git-worktree') {
        if (!/^[a-f0-9]{32}$/.test(existing.id) || existing.branch !== `relay/task/${existing.id}`) throw new Error('The saved workspace identity is invalid.');
        const expected = path.join(canonicalFolder(this.host.workspaceRoot), existing.id);
        if (!existing.worktreePath || identity(canonicalFolder(existing.worktreePath)) !== identity(expected)) throw new Error('The saved worktree path is invalid.');
        const expectedExecution = path.join(expected, path.relative(location.repositoryRoot!, location.folder));
        if (!folderContains(canonicalFolder(existing.worktreePath), canonicalFolder(existing.executionPath)) || identity(canonicalFolder(existing.executionPath)) !== identity(path.resolve(expectedExecution))) throw new Error('The task folder escaped or changed within its worktree.');
        const branch = await git(existing.worktreePath, ['symbolic-ref', '--short', 'HEAD']);
        if (branch !== existing.branch) throw new Error('The task worktree branch changed. Restore it before resuming.');
        const actual = await projectLocation(existing.executionPath);
        if (actual.resourceKey !== existing.resourceKey || identity(actual.repositoryRoot!) !== identity(existing.worktreePath)) throw new Error('The saved worktree belongs to a different repository.');
      } else if (identity(canonicalFolder(existing.executionPath)) !== identity(location.folder)) throw new Error('The task folder no longer matches the project.');
      return existing;
    }
    const workspace: ProjectWorkspace = { id: createHash('sha256').update(`${projectId}\0${taskId}`).digest('hex').slice(0, 32), projectId, projectPath: location.folder,
      executionPath: location.folder, resourceKey: location.resourceKey, mode: readOnly ? 'read-only' : 'shared-serialized', createdAt: Date.now() };
    if (readOnly || !location.repositoryRoot) return workspace;
    const root = futureFolder(this.host.workspaceRoot);
    // Prevent a configured worktree store from aliasing the checkout or nesting in it.
    if (foldersOverlap(root, location.repositoryRoot)) throw new Error('Task workspaces must be stored outside the project repository.');
    fs.mkdirSync(root, { recursive: true });
    workspace.repositoryRoot = location.repositoryRoot;
    workspace.baseCommit = await git(location.folder, ['rev-parse', '--verify', 'HEAD^{commit}']);
    workspace.sourceDirty = (await git(location.folder, ['status', '--porcelain=v1', '--untracked-files=normal'])).length > 0;
    workspace.branch = `relay/task/${workspace.id}`;
    workspace.worktreePath = path.join(root, workspace.id);
    // If a previous crash left an unrecorded worktree, fail closed; never adopt/delete it.
    if (fs.existsSync(workspace.worktreePath)) throw new Error('A task workspace already exists but is not recorded. Recover it before retrying.');
    await git(location.repositoryRoot, ['worktree', 'add', '-b', workspace.branch, workspace.worktreePath, workspace.baseCommit]);
    workspace.mode = 'git-worktree';
    workspace.executionPath = path.join(workspace.worktreePath, path.relative(location.repositoryRoot, location.folder));
    try { canonicalFolder(workspace.executionPath); }
    catch { throw new Error(`The selected project subfolder is absent from the committed snapshot. Workspace retained at ${workspace.worktreePath}.`); }
    return workspace;
  }
}
