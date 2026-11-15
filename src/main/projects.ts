import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AppState, GitBranch, GitChange, GitCommit, Project, ProjectDoc, ProjectGit, ProjectInfo, ProjectInput, ProjectPatch, ProjectWorkspace, TaskWorkspaceChanges } from '../shared/types';
import { isAvatarColor, LEGACY_PROJECT_TINTS } from '../shared/types';
import { parseRepository, validateRepository } from '../shared/repository';
import { validateDeploymentLinks } from '../shared/deployments';
import { cleanDocFolder, projectModule, validateModules } from '../shared/projectModules';
import { comparablePath, realFolderPath } from './paths';
import { validProjectFolderTrust, type ProjectFolderTrust } from './projectTrust';
import { quote, runSsh } from './ssh';
import { isUnknownHostKey } from './sshHostKeys';

/** A local folder that is a Git checkout, or a subfolder of one. A missing folder is not. */
export function localRepositoryMarker(folder: string): boolean {
  if (!folder || !path.isAbsolute(folder)) return false;
  let current = path.resolve(folder);
  try { if (!fs.existsSync(current)) return false; } catch { return false; }
  for (let i = 0; i < 40; i++) {
    try { if (fs.existsSync(path.join(current, '.git'))) return true; } catch { return false; }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return false;
}

/** Coding tasks in this project each get a branch and worktree. Off for remote folders and when the user turned it off. */
export function isolatesAgentTasks(project: { location?: unknown; path?: string; isolateAgentTasks?: boolean }): boolean {
  if (project.location || project.isolateAgentTasks === false) return false;
  if (project.isolateAgentTasks === true) return true;
  return !!project.path && localRepositoryMarker(project.path);
}

/** A merge or check that must stop. The worktree is unchanged; `message` is the one thing to do next. */
export class IntegrationBlocked extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrationBlocked';
  }
}

/** Fills sidebar fields that projects saved before them don't have. */
export function withProjectDefaults(project: Project): Project {
  if (typeof project.icon !== 'string') project.icon = 'folder';
  if (!isAvatarColor(project.color)) {
    const legacy = project as Project & { tint?: unknown };
    project.color = LEGACY_PROJECT_TINTS[legacy.tint as number] ?? 'black';
    delete legacy.tint;
  }
  if (typeof project.pinned !== 'boolean') project.pinned = false;
  if (typeof project.lastActivityAt !== 'number') project.lastActivityAt = project.createdAt ?? Date.now();
  if (project.isolateAgentTasks === undefined && !project.location) {
    try { if (fs.existsSync(project.path)) project.isolateAgentTasks = localRepositoryMarker(project.path); } catch { /* leave unset */ }
  }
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

async function git(cwd: string, args: string[], maxBuffer = 2 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG)/i.test(key)) delete env[key];
    // Preparing a workspace must not execute repository/global checkout hooks.
    execFile('git', ['-c', `core.hooksPath=${os.devNull}`, '-C', cwd, ...args], { env, windowsHide: true, timeout: 30000, maxBuffer, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (/detected dubious ownership/i.test(stderr)) { reject(new Error(UNTRUSTED_REPOSITORY)); return; }
      if (error) { reject(Object.assign(new Error(stderr.trim() || error.message), { code: error.code })); return; }
      resolve(stdout.trim());
    });
  });
}

/** Git refuses repositories another account owns, which includes most on network drives, until the user trusts them. */
/** The longest diff a worktree review shows; the file list stays complete. */
const MAX_REVIEW_DIFF = 400_000;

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

const MAX_BRANCHES = 12;
const SEP = '\x1f';
const MAX_DOCS = 60;
const MAX_CHANGES = 1000;
/** Folders searched for Markdown besides the project root. */
const DOC_FOLDERS = ['docs', 'doc', 'documentation', 'research', 'notes', 'design', '.github'];

/** `origin` as a browsable https link; credentials are dropped and anything that isn't a host/owner/repo URL is ignored. */
export function remoteLink(remote: string): ProjectGit['remote'] {
  try {
    const parsed = parseRepository(remote.trim());
    if (!parsed.label.includes('/')) return undefined;
    return { url: parsed.url, label: parsed.label, github: parsed.provider === 'github' };
  } catch { return undefined; }
}

/** Remote and missing folders never trigger local Git reads. */
export async function suggestRepository(folder?: string, remote = false) {
  if (remote || !folder || typeof folder !== 'string' || !path.isAbsolute(folder)) return undefined;
  try {
    if (!isFolder(folder)) return undefined;
    const parsed = parseRepository((await git(folder, ['remote', 'get-url', 'origin'])).trim());
    return { url: parsed.url, provider: parsed.provider };
  } catch { return undefined; }
}

/** A clone URL from what the user typed: owner/repo (GitHub), an https URL or an SSH address. */
export function cloneSource(input: string): { url: string; name: string } {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text || text.startsWith('-') || /\s/.test(text)) throw new Error('Enter a repository like owner/repo or its GitHub URL.');
  const short = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(text);
  const url = short ? `https://github.com/${short[1]}/${short[2]}.git`
    : /^https:\/\/[^/\s]+\/.+/i.test(text) || /^(ssh:\/\/)?[\w.-]+@[\w.-]+[:/].+/i.test(text) ? text
    : /^github\.com\//i.test(text) ? `https://${text}` : '';
  if (!url) throw new Error('Enter a repository like owner/repo or its GitHub URL.');
  const name = url.replace(/\/+$/, '').split(/[/:]/).pop()!.replace(/\.git$/i, '');
  if (!name || name === '.' || name === '..') throw new Error('That address doesn’t name a repository.');
  return { url, name };
}

/** Clones `source` into a new folder named after the repository inside `parent`, and returns that folder. */
export async function cloneRepository(source: string, parent: string): Promise<string> {
  const { url, name } = cloneSource(source);
  if (!isFolder(parent)) throw new Error('Choose the folder to clone into.');
  const target = path.join(canonicalFolder(parent), name);
  if (fs.existsSync(target)) throw new Error(`${target} already exists. Choose another folder, or add that folder as a local project.`);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG)/i.test(key)) delete env[key];
  await new Promise<void>((resolve, reject) =>
    // Hooks off, as elsewhere; the credential helper can still sign in to a private repository.
    execFile('git', ['-c', `core.hooksPath=${os.devNull}`, 'clone', '--', url, target], { env, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, _stdout, stderr) => {
      if (!error) { resolve(); return; }
      const reason = stderr.split('\n').map(l => l.trim()).filter(l => /^(fatal|error|remote):/i.test(l)).join(' ') || error.message;
      reject(new Error(/could not read Username|Authentication failed|Repository not found|terminal prompts disabled/i.test(reason)
        ? `Couldn’t clone ${url}. Check the address, and that you’re signed in to Git with access to it.` : `Couldn’t clone ${url}: ${reason.replace(/^fatal:\s*/i, '')}`));
    }));
  return target;
}

/** Markdown files in the project root and docs-like folders (or the chosen `folders`), newest first. */
function findDocs(root: string, folders?: string[]): ProjectDoc[] {
  const found: ProjectDoc[] = [];
  const visit = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth > 0 && depth < 4 && !e.name.startsWith('.') && e.name !== 'node_modules') visit(full, depth + 1); continue; }
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      try {
        const stat = fs.statSync(full);
        const head = fs.readFileSync(full, 'utf8').slice(0, 4000);
        const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(head)?.[1];
        found.push({ path: path.relative(root, full).split(path.sep).join('/'), title: heading ?? e.name.replace(/\.md$/i, ''), modifiedAt: stat.mtimeMs });
      } catch { /* unreadable; skip */ }
    }
  };
  if (folders) {
    // `.` lists the root's own files; any other folder is searched three levels deep. Links that leave the project are skipped.
    for (const folder of folders) {
      const dir = path.resolve(root, folder);
      let real: string;
      try { real = fs.realpathSync(dir); } catch { continue; }
      if (folderContains(root, real)) visit(dir, folder === '.' ? 0 : 1);
    }
  } else {
    visit(root, 0);
    for (const name of DOC_FOLDERS) visit(path.join(root, name), 1);
  }
  const unique = new Map(found.map(doc => [doc.path, doc]));
  return [...unique.values()].sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_DOCS);
}

const DOC_WALK_LIMIT = 4000;
const REMOTE_DOC_BYTES = 200_000;

/** A project-relative Markdown path. Rejects anything that could leave the folder. */
function cleanDocFile(input: string): string {
  if (typeof input !== 'string' || !/\.md$/i.test(input)) throw new Error('Only Markdown files can be opened.');
  const rel = input.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rel || rel.length > 300 || /[\x00-\x1f]/.test(rel) || rel.startsWith('/') || /^[a-z]:/i.test(rel)
    || rel.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`${input} isn't in this project any more.`);
  return rel;
}

const byDocFolder = (a: { path: string }, b: { path: string }) => a.path === '.' ? -1 : b.path === '.' ? 1 : a.path.localeCompare(b.path);

/** One read-only SSH script. `docs` prints path, mtime and title; `folders` prints each Markdown path. Links that leave the project are skipped. */
function remoteMarkdownScript(folder: string, mode: 'docs' | 'folders', folders?: string[]): string {
  const chosen = folders?.map(name => quote(name)).join(' ');
  const usual = DOC_FOLDERS.map(name => quote(name)).join(' ');
  const emit = mode === 'docs' ? 'emit "$f"' : 'print_path "$f"';
  const scan = mode === 'folders'
    ? "find -P . -mindepth 1 -maxdepth 5 \\( -type d \\( -name node_modules -o \\( -name '.*' ! -name .github \\) \\) \\) -prune -o -type f -iname '*.md' -print"
    : chosen !== undefined
      ? `for name in ${chosen}; do if [ "$name" = . ]; then walk . 0; elif [ -d "$name" ]; then walk "$name" 1; fi; done`
      : `walk . 0; for name in ${usual}; do [ -d "$name" ] || continue; walk "$name" 1; done`;
  return [
    `cd -- ${quote(folder)} 2>/dev/null || exit 3`,
    'root=$(pwd -P)',
    'inside() { real=$(cd -- "$1" 2>/dev/null && pwd -P) || return 1; [ "$real" = "$root" ] && return 0; prefix="$root/"; [ "${real#"$prefix"}" != "$real" ]; }',
    'md() { case "$1" in *.[Mm][Dd]) return 0;; *) return 1;; esac; }',
    'print_path() { [ -f "$1" ] && [ ! -L "$1" ] || return 0; base=$(basename -- "$1"); md "$base" || return 0; dir=$(dirname -- "$1"); inside "$dir" || return 0; rel=${1#./}; printf \'%s\\n\' "$rel"; }',
    'emit() {',
    '  [ -f "$1" ] && [ ! -L "$1" ] || return 0',
    '  base=$(basename -- "$1")',
    '  md "$base" || return 0',
    '  dir=$(dirname -- "$1")',
    '  inside "$dir" || return 0',
    '  rel=${1#./}',
    '  if mtime=$(stat -c %Y "$1" 2>/dev/null); then :; elif mtime=$(stat -f %m "$1" 2>/dev/null); then :; else mtime=0; fi',
    '  case "$mtime" in ""|*[!0-9]*) mtime=0;; esac',
    '  title=$(head -c 4000 < "$1" 2>/dev/null | awk \'/^#[[:space:]]+/ { sub(/^#[[:space:]]+/, ""); sub(/[[:space:]]*#*[[:space:]]*$/, ""); gsub(/[[:cntrl:]]/, " "); print; exit }\')',
    '  [ -n "$title" ] || title=$(printf \'%s\' "$base" | sed \'s/\\.[Mm][Dd]$//\')',
    `  printf '%s${SEP}%s${SEP}%s\\n' "$rel" "$mtime" "$title"`,
    '}',
    'walk() {',
    '  dir=$1; depth=$2',
    '  inside "$dir" || return 0',
    '  if [ "$depth" -eq 0 ]; then max=1; else max=4; fi',
    "  find -P \"$dir\" -mindepth 1 -maxdepth \"$max\" \\( -type d \\( -name node_modules -o \\( -name '.*' ! -name .github \\) \\) \\) -prune -o -type f -iname '*.md' -print",
    '}',
    `scan() { ${scan}; }`,
    `scan | head -n ${DOC_WALK_LIMIT} | while IFS= read -r f || [ -n "$f" ]; do ${emit}; done`,
  ].join('\n');
}

/** Reads one Markdown file, refusing links and paths that resolve outside the project. */
function remoteDocReadScript(folder: string, rel: string): string {
  return [
    `cd -- ${quote(folder)} 2>/dev/null || exit 3`,
    'root=$(pwd -P)',
    `rel=${quote(rel)}`,
    'set -f; old=$IFS; IFS=/',
    'for part in $rel; do [ -n "$part" ] && [ "$part" != . ] && [ "$part" != .. ] || exit 6; done',
    'IFS=$old; set +f',
    '[ -f "$rel" ] && [ ! -L "$rel" ] || exit 7',
    'dir=$(dirname -- "$rel")',
    'real=$(cd -- "$dir" 2>/dev/null && pwd -P) || exit 7',
    '[ "$real" = "$root" ] || { prefix="$root/"; [ "${real#"$prefix"}" != "$real" ] || exit 7; }',
    'bytes=$(wc -c < "$rel" | tr -d \'[:space:]\')',
    `[ "$bytes" -le ${REMOTE_DOC_BYTES} ] || exit 8`,
    'cat < "$rel"',
  ].join('\n');
}

function parseRemoteDocs(out: string): ProjectDoc[] {
  const found: ProjectDoc[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const first = line.indexOf(SEP);
    const second = first < 0 ? -1 : line.indexOf(SEP, first + 1);
    if (first <= 0 || second < 0) continue;
    let docPath: string;
    try { docPath = cleanDocFile(line.slice(0, first)); } catch { continue; }
    const mtime = Number(line.slice(first + 1, second));
    const title = line.slice(second + 1).trim();
    found.push({ path: docPath, title: title || path.posix.basename(docPath).replace(/\.md$/i, ''), modifiedAt: Number.isFinite(mtime) ? mtime * 1000 : 0 });
  }
  return findDocsSort(found);
}

function findDocsSort(found: ProjectDoc[]): ProjectDoc[] {
  const unique = new Map(found.map(doc => [doc.path, doc]));
  return [...unique.values()].sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_DOCS);
}

function parseRemoteDocFolders(out: string): { path: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const line of out.split('\n')) {
    if (!line) continue;
    let rel: string;
    try { rel = cleanDocFile(line.trim()); } catch { continue; }
    const slash = rel.lastIndexOf('/');
    let dir: string;
    try { dir = cleanDocFolder(slash === -1 ? '.' : rel.slice(0, slash)); } catch { continue; }
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  return [...counts].map(([p, count]) => ({ path: p, count })).sort(byDocFolder).slice(0, 200);
}

const parseCommits = (out: string): GitCommit[] =>
  out.split('\n').filter(Boolean).map(line => { const [hash, subject, author, at] = line.split(SEP); return { hash, subject, author, at: Number(at) * 1000 }; });

async function commits(folder: string, range: string[]): Promise<GitCommit[]> {
  return parseCommits(await git(folder, ['log', `--format=%h${SEP}%s${SEP}%an${SEP}%ct`, ...range, '--']));
}

/** `git status --porcelain=v2 -z` output as changes (paths are repository-relative). */
function parseStatus(out: string): GitChange[] {
  const parts = out.split('\0');
  const changes: GitChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.startsWith('? ')) { changes.push({ path: entry.slice(2), kind: 'untracked', staged: false }); continue; }
    const fields = entry.split(' ');
    const xy = fields[1] ?? '';
    const staged = xy[0] !== '.';
    if (entry.startsWith('1 ')) {
      changes.push({ path: fields.slice(8).join(' '), kind: xy.includes('D') ? 'deleted' : xy.includes('A') ? 'added' : 'modified', staged });
    } else if (entry.startsWith('2 ')) {
      changes.push({ path: fields.slice(9).join(' '), from: parts[++i], kind: 'renamed', staged });
    } else if (entry.startsWith('u ')) {
      changes.push({ path: fields.slice(10).join(' '), kind: 'conflict', staged: false });
    }
  }
  return changes;
}

// Remote projects run the same read-only Git commands over SSH. Each SSH call is a new connection, so every
// action is one shell script whose output is split into sections by marker lines.
const MARK = '@@relay:';
const REMOTE_LOG_FORMAT = '%h%x1f%s%x1f%an%x1f%ct';
const REMOTE_EXIT: Record<number, string> = {
  4: 'Git isn’t installed on the server.',
  5: 'Git on the server doesn’t trust this repository folder because another account owns it. Add it with git config --global --add safe.directory on the server.',
};

/** Enters the remote folder and defines `g` (git without hooks), `cur` (current branch) and `base` (as `baseBranch`). */
const remotePrelude = (folder: string) => [
  `cd -- ${quote(folder)} 2>/dev/null || exit 3`,
  'command -v git >/dev/null 2>&1 || exit 4',
  'unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS',
  'g() { git -c core.hooksPath=/dev/null "$@"; }',
  'if ! inside=$(g rev-parse --is-inside-work-tree 2>&1); then case $inside in *"dubious ownership"*) exit 5;; esac; inside=false; fi',
  `[ "$inside" = true ] || { echo ${MARK}norepo; exit 0; }`,
  'cur=$(g rev-parse --abbrev-ref HEAD 2>/dev/null)',
  'oh=$(g symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null); oh=${oh#origin/}',
  'base=; for c in "$oh" main master "$cur"; do if [ -n "$c" ] && g show-ref --verify --quiet "refs/heads/$c"; then base=$c; break; fi; done',
].join('\n');

const REMOTE_OVERVIEW = [
  `echo ${MARK}current; printf '%s\\n' "$cur"`,
  `echo ${MARK}base; printf '%s\\n' "$base"`,
  `echo ${MARK}count; g for-each-ref --format=x refs/heads | wc -l`,
  `echo ${MARK}refs; g for-each-ref --sort=-committerdate --count=${MAX_BRANCHES} --format='%(refname:short)%1f%(objectname:short)%1f%(subject)%1f%(authorname)%1f%(committerdate:unix)' refs/heads`,
  `echo ${MARK}counts; if [ -n "$base" ]; then for b in $(g for-each-ref --sort=-committerdate --count=${MAX_BRANCHES} --format='%(refname:short)' refs/heads); do`,
  `  [ "$b" = "$base" ] || printf '%s\\037%s\\n' "$b" "$(g rev-list --left-right --count "refs/heads/$base...refs/heads/$b" 2>/dev/null)"; done; fi`,
  `echo ${MARK}uncommitted; g status --porcelain=v1 --untracked-files=normal -- . | wc -l`,
  `echo ${MARK}recent; g log -n 10 --format='${REMOTE_LOG_FORMAT}' HEAD -- 2>/dev/null`,
  `echo ${MARK}origin; g remote get-url origin 2>/dev/null`,
].join('\n');

/** Splits marker-delimited output; refs and log lines always contain SEP, so they never look like a marker. */
function remoteSections(out: string): Record<string, string[]> {
  const sections: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const line of out.split('\n')) {
    if (line.startsWith(MARK)) sections[line.slice(MARK.length)] = current = [];
    else current?.push(line);
  }
  return sections;
}

/** The branch others are compared with: the remote's default branch when known, else main/master, else the current one. */
async function baseBranch(folder: string, names: Set<string>, current?: string): Promise<string | undefined> {
  const remote = (await git(folder, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).replace(/^origin\//, '');
  return [remote, 'main', 'master', current].find(n => n && names.has(n));
}

/** Origin's default, else main, else master. Never the branch that happens to be checked out. */
async function resolveIntegrationBranch(root: string): Promise<string | undefined> {
  const names = new Set((await git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean));
  const remote = (await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).replace(/^origin\//, '');
  return [remote, 'main', 'master'].find(name => !!name && names.has(name));
}

function safeBranchName(name: string): string {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(name) || name.includes('..') || name.endsWith('/') || name.endsWith('.lock') || name.includes('@{')) {
    throw new Error('Enter a branch name such as main.');
  }
  return name;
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
  constructor(private host: { state: AppState; workspaceRoot: string; changed(): void; locationChanged?(id: string): void }) {}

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
    const repository = validateRepository(input.repository);
    const deploymentLinks = input.deploymentLinks === undefined ? undefined : validateDeploymentLinks(input.deploymentLinks);
    const modules = validateModules(input.modules);
    const name = this.validateName(input.name, id);
    if (typeof input.instructions !== 'string' || input.instructions.length > 8000) throw new Error('Project instructions must be 8,000 characters or fewer.');
    if (!['allow', 'ask', 'never'].includes(input.instructionFilePolicy)) throw new Error('Invalid instruction-file policy.');
    if (input.icon !== undefined && (typeof input.icon !== 'string' || !/^[a-z0-9-]{1,40}$/.test(input.icon))) throw new Error('Invalid project icon.');
    if (input.color !== undefined && !isAvatarColor(input.color)) throw new Error('Invalid project color.');
    let remote: Project['location'];
    if (input.location !== undefined) {
      if (input.location?.type !== 'ssh' || typeof input.location.connectionId !== 'string') throw new Error('Invalid project location.');
      const connection = this.host.state.mcpConnections.find(c => c.id === input.location!.connectionId && c.transport === 'ssh');
      if (!connection) throw new Error('The SSH server for this project is unavailable.');
      if (typeof input.path !== 'string' || !input.path.startsWith('/') || /[\x00-\x1f]/.test(input.path) || input.path.length > 2048) throw new Error('Enter an absolute remote folder, such as /srv/app.');
      remote = { type: 'ssh', connectionId: connection.id };
    }
    const existing = id ? this.host.state.projects.find(p => p.id === id) : undefined;
    if (id && !existing) throw new Error('Project not found.');
    const reservation = id ?? name.toLowerCase();
    if (this.creatingProjects.has(reservation)) throw new Error('This project is already being saved.');
    this.creatingProjects.add(reservation);
    try {
      // An unchanged folder was validated when it was added; skipping discovery lets a project whose folder
      // went missing still be renamed or restyled.
      const location = remote ? { folder: path.posix.normalize(input.path) } : existing && !existing.location && input.path === existing.path ? { folder: existing.path } : await projectLocation(input.path);
      // Revalidate after async repository discovery, so concurrent saves/renames cannot race.
      this.validateName(name, id);
      const key = this.folderKey(location.folder, remote);
      if (this.host.state.projects.some(p => p.id !== id && this.folderKey(p.path, p.location) === key)) throw new Error('This project folder has already been added.');
      if (existing && this.folderKey(existing.path, existing.location) !== key && this.host.state.bots.some(b => (b.status === 'working' || b.status === 'waiting') && (b.sessions?.some(s => s.projectId === id) || (existing.location && b.mcpConnectionIds?.includes(existing.location.connectionId))))) throw new Error('Stop agents working in this project before changing its location.');
      const now = Date.now();
      const savedRepository = repository === undefined ? existing?.repository : repository;
      const savedLinks = deploymentLinks ?? existing?.deploymentLinks;
      if (deploymentLinks?.some(link => link.connectionId && !existing?.deploymentConnections?.some(c => c.id === link.connectionId && c.provider === link.provider))) throw new Error('Deployment link connection must belong to this project and provider.');
      // New projects start with only a Repository module when there's a repository to show. Adding a repository
      // link later brings the module in, so linking a repo makes it appear.
      let savedModules = modules ?? existing?.modules ?? (existing ? undefined : ('repositoryRoot' in location && location.repositoryRoot) || savedRepository ? [{ kind: 'repository' as const }] : []);
      if (savedModules && repository && !existing?.repository && !savedModules.some(m => m.kind === 'repository')) savedModules = [{ kind: 'repository' }, ...savedModules];
      const gitRoot = !remote && 'repositoryRoot' in location ? location.repositoryRoot : undefined;
      const moved = !!existing && this.folderKey(existing.path, existing.location) !== key;
      let integrationBranch = moved ? undefined : existing?.integrationBranch;
      if (!existing && gitRoot) integrationBranch = await resolveIntegrationBranch(gitRoot);
      const project: Project = { ...(savedModules ? { modules: savedModules } : {}),
        ...(savedRepository !== undefined ? { repository: savedRepository } : {}),
        ...(savedLinks !== undefined ? { deploymentLinks: savedLinks } : {}),
        ...(existing?.deploymentConnections ? { deploymentConnections: existing.deploymentConnections } : {}),
        id: id ?? randomUUID(), name, path: location.folder, ...(remote ? { location: remote } : {}), instructions: input.instructions.trim(), instructionFilePolicy: input.instructionFilePolicy,
        icon: input.icon ?? existing?.icon ?? 'folder', color: input.color ?? existing?.color ?? 'black', pinned: existing?.pinned ?? false,
        lastActivityAt: existing?.lastActivityAt ?? now, createdAt: existing?.createdAt ?? now, ...(existing?.ticketPrefix ? { ticketPrefix: existing.ticketPrefix } : {}),
        ...(!existing ? { isolateAgentTasks: !!gitRoot } : existing?.isolateAgentTasks !== undefined ? { isolateAgentTasks: existing.isolateAgentTasks } : {}),
        ...(integrationBranch ? { integrationBranch } : {}) };
      // Consent is application-owned, never copied from ProjectInput/agent payloads.
      const revision = existing?.folderTrustRevision;
      project.folderTrustRevision = existing && this.folderKey(existing.path, existing.location) === key ? revision : randomUUID();
      if (existing && this.folderKey(existing.path, existing.location) !== key) this.host.locationChanged?.(existing.id);
      const priorTrust = (existing as (Project & { folderTrust?: ProjectFolderTrust }) | undefined)?.folderTrust;
      if (priorTrust && validProjectFolderTrust(project, priorTrust)) Object.assign(project, { folderTrust: priorTrust });
      if (existing) {
        delete (existing as Project & { folderTrust?: ProjectFolderTrust }).folderTrust;
        if (moved) delete existing.integrationBranch;
        Object.assign(existing, project);
      } else this.host.state.projects.push(project);
      if (existing && !remote) delete existing.location;
      this.host.changed();
      return existing ?? project;
    } finally { this.creatingProjects.delete(reservation); }
  }

  notifyChanged() { this.host.changed(); }

  get(id: string): Project {
    const project = this.host.state.projects.find(p => p.id === id);
    if (!project) throw new Error('Project not found.');
    return project;
  }

  private folderKey(folder: string, remote?: Project['location']) {
    if (!remote) return 'local:' + identity(folder);
    const server = this.host.state.mcpConnections.find(c => c.id === remote.connectionId)?.ssh;
    return JSON.stringify(['ssh', server?.host.toLowerCase() ?? remote.connectionId, server?.username ?? '', server?.port ?? 22, path.posix.normalize(folder)]);
  }

  /** The writer-lease identity of a project: its local repository, or server + remote folder for SSH projects. */
  resourceKey(project: Project): string {
    return this.folderKey(project.path, project.location);
  }

  localPath(id: string): string {
    const project = this.get(id);
    if (project.location) throw new Error('This project is on an SSH server. Use its remote command connection.');
    return project.path;
  }

  list(): ProjectInfo[] {
    return this.host.state.projects.map(p => ({ ...p, folderMissing: !p.location && !isFolder(p.path), folderTrustValid: validProjectFolderTrust(p, p.folderTrust) }));
  }

  /** Pinning applies directly; other fields go through save's validation. */
  async update(id: string, patch: ProjectPatch): Promise<Project> {
    const existing = this.get(id);
    const { pinned, isolateAgentTasks, integrationBranch, ...fields } = patch ?? {};
    if (pinned !== undefined && typeof pinned !== 'boolean') throw new Error('Invalid pinned value.');
    const project = Object.keys(fields).length ? await this.save({ name: existing.name, path: existing.path, instructions: existing.instructions,
      instructionFilePolicy: existing.instructionFilePolicy, icon: existing.icon, color: existing.color, location: existing.location, ...fields }, id) : existing;
    if (pinned !== undefined && project.pinned !== pinned) { project.pinned = pinned; this.host.changed(); }
    if (integrationBranch !== undefined) await this.setIntegrationBranch(project, integrationBranch);
    if (isolateAgentTasks !== undefined) await this.applyIsolation(project, isolateAgentTasks);
    return project;
  }

  /** Records the local branch task work merges into. Refuses a name that is not already a branch. */
  private async setIntegrationBranch(project: Project, name: string): Promise<void> {
    if (project.location) throw new Error('Remote projects do not record a local integration branch.');
    const branch = safeBranchName(name.trim());
    const location = await projectLocation(project.path);
    if (!location.repositoryRoot) throw new Error(`${project.name} isn't a Git repository.`);
    await git(location.repositoryRoot, ['check-ref-format', '--branch', branch]).catch(() => { throw new Error('Enter a branch name such as main.'); });
    const exists = await git(location.repositoryRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
    if (!exists) throw new Error(`Branch ${branch} does not exist in ${project.name}. Relay will not use whichever branch is checked out.`);
    if (project.integrationBranch === branch) return;
    project.integrationBranch = branch;
    this.host.changed();
  }

  /** Turns worktree isolation on or off. Turning it on records the integration branch when one can be named without looking at the checkout. */
  private async applyIsolation(project: Project, on: boolean): Promise<void> {
    if (!on) {
      if (project.isolateAgentTasks === false) return;
      project.isolateAgentTasks = false;
      this.host.changed();
      return;
    }
    if (project.location) throw new Error('Remote projects keep their folder on the server. Worktrees are only for local Git projects.');
    const location = await projectLocation(project.path);
    if (!location.repositoryRoot) throw new Error(`${project.name} isn't a Git repository, so coding tasks can't get their own worktrees.`);
    let branch = project.integrationBranch;
    if (!branch) {
      branch = await resolveIntegrationBranch(location.repositoryRoot);
      if (!branch) throw new Error(`Set the integration branch to an existing local branch, such as main. Relay will not use whichever branch is checked out.`);
    } else await this.setIntegrationBranch(project, branch);
    project.isolateAgentTasks = true;
    project.integrationBranch = branch;
    this.host.changed();
  }

  /**
   * The branch this project integrates into. Recorded on the project the first time it is needed.
   * Origin's default, then main, then master — never the branch that happens to be checked out.
   */
  async ensureIntegrationBranch(projectId: string): Promise<string> {
    const project = this.get(projectId);
    if (project.location) throw new IntegrationBlocked('Remote projects do not merge local worktrees.');
    if (project.integrationBranch) {
      try { await this.setIntegrationBranch(project, project.integrationBranch); }
      catch (error) { throw new IntegrationBlocked(`${(error as Error).message} The worktree was kept.`); }
      return project.integrationBranch;
    }
    const location = await projectLocation(project.path);
    if (!location.repositoryRoot) throw new IntegrationBlocked(`${project.name} isn't a Git repository, so it has no integration branch.`);
    const branch = await resolveIntegrationBranch(location.repositoryRoot);
    if (!branch) throw new IntegrationBlocked(`Set the integration branch for ${project.name} to an existing local branch, such as main. Relay will not use whichever branch is checked out.`);
    project.integrationBranch = branch;
    this.host.changed();
    return branch;
  }

  /** Forgets the project in Relay. Its folder, branches and task worktrees are never touched. */
  assertRemovable(id: string) {
    this.get(id);
    if (this.host.state.bots.some(b => (b.status === 'working' || b.status === 'waiting') && b.sessions?.find(s => s.id === b.activeSessionId)?.projectId === id))
      throw new Error('An agent is working in this project. Stop it before removing the project.');
  }
  remove(id: string) {
    this.assertRemovable(id);
    this.host.locationChanged?.(id);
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

  // ---- Git overview for the project page (read-only) ----

  async gitOverview(projectId: string): Promise<ProjectGit> {
    const empty: ProjectGit = { repo: false, uncommitted: 0, branches: [], branchCount: 0, recent: [] };
    if (this.get(projectId).location) return this.remoteGitOverview(projectId).catch(e => ({ ...empty, repo: true, error: (e as Error).message }));
    const folder = this.get(projectId).path;
    if (!isFolder(folder)) return { ...empty, error: 'The project folder wasn’t found.' };
    try {
      const location = await projectLocation(folder);
      if (!location.repositoryRoot) return empty;
      const current = await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined);
      const refs = (await git(folder, ['for-each-ref', '--sort=-committerdate', 'refs/heads',
        `--format=%(refname:short)${SEP}%(objectname:short)${SEP}%(subject)${SEP}%(authorname)${SEP}%(committerdate:unix)`])).split('\n').filter(Boolean)
        .map(line => { const [name, hash, subject, author, at] = line.split(SEP); return { name, last: { hash, subject, author, at: Number(at) * 1000 } }; });
      const names = new Set(refs.map(r => r.name));
      const base = await baseBranch(folder, names, current);
      const shown = refs.slice(0, MAX_BRANCHES);
      const branches: GitBranch[] = await Promise.all(shown.map(async r => {
        const branch: GitBranch = { ...r, current: r.name === current, relayTask: r.name.startsWith('relay/task/') };
        if (base && r.name !== base) {
          const counts = await git(folder, ['rev-list', '--left-right', '--count', `${base}...${r.name}`]).catch(() => '');
          const [behind, ahead] = counts.split(/\s+/).map(Number);
          if (Number.isFinite(ahead)) Object.assign(branch, { ahead, behind });
        }
        return branch;
      }));
      const [status, recent, origin] = await Promise.all([
        git(folder, ['status', '--porcelain=v1', '--untracked-files=normal', '--', '.']),
        refs.length ? commits(folder, ['-n', '10', 'HEAD']).catch(() => []) : Promise.resolve([]),
        git(folder, ['remote', 'get-url', 'origin']).catch(() => ''),
      ]);
      const remote = origin ? remoteLink(origin) : undefined;
      return { repo: true, current, base, uncommitted: status ? status.split('\n').length : 0, branches, branchCount: refs.length, recent, ...(remote ? { remote } : {}) };
    } catch (e) {
      return { ...empty, repo: true, error: (e as Error).message };
    }
  }

  async branchCommits(projectId: string, branch: string): Promise<GitCommit[]> {
    if (typeof branch !== 'string' || !branch || branch.startsWith('-')) throw new Error('Invalid branch name.');
    if (this.get(projectId).location) {
      const b = quote(branch);
      return parseCommits(await this.remoteGit(projectId, [
        `g show-ref --verify --quiet refs/heads/${b} || exit 6`,
        `if [ -n "$base" ] && [ "$base" != ${b} ]; then g log -n 20 --format='${REMOTE_LOG_FORMAT}' "refs/heads/$base..refs/heads/"${b} --`,
        `else g log -n 10 --format='${REMOTE_LOG_FORMAT}' refs/heads/${b} --; fi`,
      ].join('\n'), { 6: `There's no branch ${branch} any more.` }));
    }
    const folder = this.localPath(projectId);
    const names = new Set((await git(folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean));
    if (!names.has(branch)) throw new Error(`There's no branch ${branch} any more.`);
    const base = await baseBranch(folder, names, await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined));
    return base && base !== branch ? commits(folder, ['-n', '20', `refs/heads/${base}..refs/heads/${branch}`]) : commits(folder, ['-n', '10', `refs/heads/${branch}`]);
  }

  /** The files `gitOverview` counts as uncommitted, read with `git status --porcelain=v2 -z` (paths are repository-relative). */
  async uncommittedChanges(projectId: string): Promise<{ changes: GitChange[]; total: number }> {
    if (this.get(projectId).location) {
      // The count comes first so a very long status, cut off by the SSH output limit, still reports its real total.
      const out = await this.remoteGit(projectId, `g status --porcelain=v1 --untracked-files=normal -- . | wc -l\ng status --porcelain=v2 -z --untracked-files=normal -- .`);
      const newline = out.indexOf('\n');
      const total = Number(out.slice(0, newline).trim()) || 0;
      const changes = parseStatus(out.slice(newline + 1));
      return { changes: changes.slice(0, Math.min(MAX_CHANGES, total)), total };
    }
    const folder = this.localPath(projectId);
    const changes = parseStatus(await git(folder, ['status', '--porcelain=v2', '-z', '--untracked-files=normal', '--', '.']));
    return { changes: changes.slice(0, MAX_CHANGES), total: changes.length };
  }

  /** One SSH command in the remote project's folder. Exit 3 means the folder is missing. */
  private async remoteRun(projectId: string, script: string, exits: Record<number, string>, fallback: string) {
    const project = this.get(projectId);
    const server = this.host.state.mcpConnections.find(c => c.id === project.location?.connectionId)?.ssh;
    if (!server) throw new Error('The SSH connection for this project is unavailable.');
    const result = await runSsh(server, { command: script, timeoutMs: 25000 }, AbortSignal.timeout(30000));
    if (result.exitCode === 0) return result;
    if (result.exitCode === 3) throw new Error(`The folder ${project.path} wasn’t found on the server.`);
    const known = result.exitCode === null ? undefined : exits[result.exitCode];
    if (known) throw new Error(known);
    if (isUnknownHostKey(result.stderr)) throw new Error('Relay hasn’t confirmed this server’s fingerprint yet. Use Test connection in Project settings.');
    throw new Error(result.stderr.trim().slice(0, 400) || fallback);
  }

  /** Runs `script` after `remotePrelude` in the remote project's folder; only the overview gets "not a repository" back as output. */
  private async remoteGit(projectId: string, script: string, exits: Record<number, string> = {}): Promise<string> {
    const result = await this.remoteRun(projectId, `${remotePrelude(this.get(projectId).path)}\n${script}`, { ...REMOTE_EXIT, ...exits }, 'Could not read Git on the SSH server.');
    if (script !== REMOTE_OVERVIEW && result.stdout.startsWith(`${MARK}norepo`)) throw new Error('This server folder isn’t a Git repository.');
    return result.stdout;
  }

  private async remoteGitOverview(projectId: string): Promise<ProjectGit> {
    const s = remoteSections(await this.remoteGit(projectId, REMOTE_OVERVIEW));
    if (s.norepo) return { repo: false, uncommitted: 0, branches: [], branchCount: 0, recent: [] };
    const value = (name: string) => s[name]?.[0]?.trim() || undefined;
    const current = value('current'), base = value('base');
    const counts = new Map((s.counts ?? []).filter(Boolean).map(line => line.split(SEP) as [string, string]));
    const branches: GitBranch[] = (s.refs ?? []).filter(Boolean).map(line => {
      const [name, hash, subject, author, at] = line.split(SEP);
      const branch: GitBranch = { name, last: { hash, subject, author, at: Number(at) * 1000 }, current: name === current, relayTask: name.startsWith('relay/task/') };
      const [behind, ahead] = (counts.get(name) ?? '').split(/\s+/).map(Number);
      if (Number.isFinite(ahead) && Number.isFinite(behind)) Object.assign(branch, { ahead, behind });
      return branch;
    });
    const origin = value('origin');
    const remote = origin ? remoteLink(origin) : undefined;
    return { repo: true, current, base, uncommitted: Number(value('uncommitted')) || 0, branches, branchCount: Number(value('count')) || 0,
      recent: parseCommits((s.recent ?? []).join('\n')), ...(remote ? { remote } : {}) };
  }

  /** Markdown in the chosen folders, or the usual docs folders. A remote project is read with one SSH command. */
  async docs(projectId: string): Promise<ProjectDoc[]> {
    const project = this.get(projectId);
    const folders = projectModule(project, 'docs')?.folders?.map(cleanDocFolder);
    if (project.location) {
      const result = await this.remoteRun(projectId, remoteMarkdownScript(project.path, 'docs', folders), {}, 'Could not read docs on the SSH server.');
      if (result.truncated) throw new Error('The server sent more docs than Relay can show at once.');
      return parseRemoteDocs(result.stdout);
    }
    return isFolder(project.path) ? findDocs(project.path, folders) : [];
  }

  /** Folders that hold Markdown, for choosing the Docs module's folders: project-relative, with how many files each holds directly. */
  async docFolders(projectId: string): Promise<{ path: string; count: number }[]> {
    const project = this.get(projectId);
    if (project.location) {
      const result = await this.remoteRun(projectId, remoteMarkdownScript(project.path, 'folders'), {}, 'Could not read docs on the SSH server.');
      if (result.truncated) throw new Error('The server sent more docs than Relay can show at once.');
      return parseRemoteDocFolders(result.stdout);
    }
    const root = this.localPath(projectId);
    const counts = new Map<string, number>();
    let budget = 4000;
    const visit = (dir: string, depth: number) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (--budget < 0) return;
        if (e.isDirectory()) { if (depth < 4 && (!e.name.startsWith('.') || e.name === '.github') && e.name !== 'node_modules') visit(path.join(dir, e.name), depth + 1); continue; }
        if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
        const rel = path.relative(root, dir).split(path.sep).join('/') || '.';
        counts.set(rel, (counts.get(rel) ?? 0) + 1);
      }
    };
    visit(root, 0);
    return [...counts].map(([p, count]) => ({ path: p, count })).sort(byDocFolder).slice(0, 200);
  }

  /** A local path the default app can open. Remote docs are copied here; the server path is never opened. */
  async openDoc(projectId: string, rel: string): Promise<string> {
    if (!this.get(projectId).location) return this.docPath(projectId, rel);
    const safe = cleanDocFile(rel);
    const result = await this.remoteRun(projectId, remoteDocReadScript(this.get(projectId).path, safe), {
      6: `${rel} isn't in this project any more.`,
      7: `${rel} isn't in this project any more.`,
      8: 'This doc is too large to open from the server.',
    }, 'Could not read that doc on the SSH server.');
    if (result.truncated) throw new Error('This doc is too large to open from the server.');
    const dir = path.join(os.tmpdir(), 'relay-remote-docs');
    fs.mkdirSync(dir, { recursive: true });
    const base = path.posix.basename(safe).replace(/[^\w.-]+/g, '_').slice(0, 80);
    const file = path.join(dir, `${createHash('sha256').update(`${projectId}\0${safe}`).digest('hex').slice(0, 20)}-${base}`);
    fs.writeFileSync(file, result.stdout);
    return file;
  }

  /** The absolute path of one of the project's Markdown files; refuses anything outside the folder. */
  docPath(projectId: string, rel: string): string {
    const folder = this.localPath(projectId);
    if (typeof rel !== 'string' || !/\.md$/i.test(rel)) throw new Error('Only Markdown files can be opened.');
    const full = path.resolve(folder, rel);
    if (!folderContains(folder, full) || !fs.existsSync(full)) throw new Error(`${rel} isn't in this project any more.`);
    return full;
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
    this.localPath(projectId);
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
    const integration = await this.ensureIntegrationBranch(projectId);
    const root = futureFolder(this.host.workspaceRoot);
    // Prevent a configured worktree store from aliasing the checkout or nesting in it.
    if (foldersOverlap(root, location.repositoryRoot)) throw new Error('Task workspaces must be stored outside the project repository.');
    fs.mkdirSync(root, { recursive: true });
    workspace.repositoryRoot = location.repositoryRoot;
    workspace.baseCommit = await git(location.repositoryRoot, ['rev-parse', '--verify', `${integration}^{commit}`]);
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

  /** A recorded task worktree, re-validated against the project before any review, merge or removal touches it. */
  private async checkedWorktree(workspace: ProjectWorkspace): Promise<Required<Pick<ProjectWorkspace, 'worktreePath' | 'branch' | 'baseCommit' | 'repositoryRoot'>>> {
    if (workspace.mode !== 'git-worktree') throw new Error('This task has no worktree.');
    const checked = await this.prepare(workspace.projectId, `check:${workspace.id}`, false, workspace);
    return { worktreePath: checked.worktreePath!, branch: checked.branch!, baseCommit: checked.baseCommit!, repositoryRoot: checked.repositoryRoot! };
  }

  /** What the task changed since its base commit: committed and uncommitted tracked changes, plus new files. */
  async worktreeChanges(workspace: ProjectWorkspace): Promise<TaskWorkspaceChanges> {
    const { worktreePath, branch, baseCommit } = await this.checkedWorktree(workspace);
    const commits = Number(await git(worktreePath, ['rev-list', '--count', `${baseCommit}..HEAD`]));
    const files = (await git(worktreePath, ['diff', '--name-status', '--no-renames', baseCommit])).split('\n').filter(Boolean)
      .map(line => { const [status, ...rest] = line.split('\t'); return { status, path: rest.join('\t') }; });
    const untracked = (await git(worktreePath, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean);
    const dirty = (await git(worktreePath, ['status', '--porcelain=v1', '--untracked-files=normal'])).length > 0;
    const full = await git(worktreePath, ['diff', '--no-color', '--no-renames', baseCommit], 32 * 1024 * 1024);
    const project = this.get(workspace.projectId);
    return { branch, baseCommit, worktreePath, commits, files, untracked, dirty, integrationBranch: project.integrationBranch ?? '', diff: full.slice(0, MAX_REVIEW_DIFF), diffTruncated: full.length > MAX_REVIEW_DIFF };
  }

  /**
   * Merges the task branch into the recorded integration branch, verifies that result, then removes the worktree.
   * The agent commits on the task branch first. A dirty worktree, a checkout that is not the integration branch,
   * or a conflict keeps the worktree and raises one IntegrationBlocked request. This never pushes.
   */
  async mergeWorktree(workspace: ProjectWorkspace, title: string, integrationBranch: string): Promise<{ commits: number; target: string }> {
    const target = safeBranchName(integrationBranch);
    const { worktreePath, branch, baseCommit, repositoryRoot } = await this.checkedWorktree(workspace);
    if (await git(worktreePath, ['status', '--porcelain=v1', '--untracked-files=normal'])) {
      throw new IntegrationBlocked(`Commit the remaining changes on ${branch}, then merge into ${target} again. The worktree was kept.`);
    }
    const commits = Number(await git(worktreePath, ['rev-list', '--count', `${baseCommit}..HEAD`]));
    let landed = 0;
    if (commits > 0) {
      const current = await git(repositoryRoot, ['symbolic-ref', '--short', 'HEAD'])
        .catch(() => { throw new IntegrationBlocked(`The project folder is not on ${target}. Check out ${target}, then merge again. The worktree was kept.`); });
      if (current !== target) throw new IntegrationBlocked(`This project integrates into ${target}, and the project folder is on ${current}. Check out ${target}, then merge again. The worktree was kept.`);
      const ahead = Number(await git(repositoryRoot, ['rev-list', '--count', `HEAD..${branch}`]));
      if (ahead > 0) {
        landed = ahead;
        try {
          await git(repositoryRoot, ['merge', '--no-ff', '-m', `Merge ${branch}: ${title.trim().slice(0, 150) || 'task changes'}`, branch]);
        } catch (error) {
          const conflicted = await git(repositoryRoot, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(() => true, () => false);
          if (conflicted) {
            await git(repositoryRoot, ['merge', '--abort']);
            throw new IntegrationBlocked(`Merging ${branch} into ${target} conflicts, so nothing was merged. Update the task branch with ${target}, then merge again. The worktree was kept.`);
          }
          throw new IntegrationBlocked(`Couldn't merge ${branch} into ${target}: ${(error as Error).message} The worktree was kept.`);
        }
      }
      const still = await git(repositoryRoot, ['symbolic-ref', '--short', 'HEAD']).catch(() => '');
      if (still !== target) throw new IntegrationBlocked(`The merge did not leave the project folder on ${target}, so the worktree was kept.`);
      try { await git(repositoryRoot, ['merge-base', '--is-ancestor', branch, 'HEAD']); }
      catch { throw new IntegrationBlocked(`The merge into ${target} did not verify, so the worktree was kept.`); }
      if (await git(repositoryRoot, ['status', '--porcelain=v1'])) throw new IntegrationBlocked(`The merge into ${target} left the project folder dirty, so the worktree was kept.`);
    }
    await this.removeWorktree(workspace);
    return { commits: landed, target };
  }

  /** Deletes a task's worktree folder and branch. Only ever touches Relay's own workspace store. */
  async removeWorktree(workspace: ProjectWorkspace): Promise<void> {
    if (workspace.mode !== 'git-worktree' || !workspace.repositoryRoot || !workspace.worktreePath || !/^[a-f0-9]{32}$/.test(workspace.id)
      || workspace.branch !== `relay/task/${workspace.id}`) throw new Error('The saved worktree identity is invalid.');
    const store = futureFolder(this.host.workspaceRoot);
    if (identity(path.dirname(path.resolve(workspace.worktreePath))) !== identity(store) || path.basename(workspace.worktreePath) !== workspace.id) {
      throw new Error('The saved worktree is outside Relay’s workspace folder; remove it yourself.');
    }
    if (fs.existsSync(workspace.worktreePath)) await git(workspace.repositoryRoot, ['worktree', 'remove', '--force', workspace.worktreePath]);
    else await git(workspace.repositoryRoot, ['worktree', 'prune']);
    if (await git(workspace.repositoryRoot, ['rev-parse', '-q', '--verify', `refs/heads/${workspace.branch}`]).then(() => true, () => false)) {
      await git(workspace.repositoryRoot, ['branch', '-D', workspace.branch]);
    }
  }
}
