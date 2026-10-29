import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tooBroad } from './risk';
import { canonicalAuthorityPath as canonicalTrustTarget } from './paths';

/** Application-owned consent. Never accept this record from agent/tool input. */
import type { ProjectFolderTrust } from '../shared/projectTrust';
export type { ProjectFolderTrust } from '../shared/projectTrust';

// Native canonical spellings are compared exactly. This conservatively asks again
// for aliases rather than authorizing a different case-sensitive Windows directory.
const samePath = (a: string, b: string) => a === b;
const contains = (root: string, target: string) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);


/** Only call following a trusted UI confirmation of this exact project/location. */
export function createProjectFolderTrust(project: { id: string; path: string; location?: unknown }): ProjectFolderTrust {
  if (project.location || !path.isAbsolute(project.path)) throw new Error('Choose a local project folder.');
  const root = fs.realpathSync.native(project.path);
  if (tooBroad(root)) throw new Error('Choose a specific project folder.');
  const stat = fs.statSync(root, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n || stat.birthtimeNs <= 0n) throw new Error('Folder identity is unavailable.');
  return { version: 1, generation: randomUUID(), projectId: project.id, selectedPath: project.path,
    root, device: String(stat.dev), inode: String(stat.ino), createdNs: String(stat.birthtimeNs), trustedAt: Date.now() };
}

/** Recheck real target AND object identity: remapping/replacing the root ends trust. */
export function validProjectFolderTrust(project: { id: string; path: string; location?: unknown }, value: unknown): value is ProjectFolderTrust {
  try {
    if (!value || typeof value !== 'object' || project.location) return false;
    const t = value as ProjectFolderTrust;
    if (t.version !== 1 || typeof t.generation !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t.generation) || t.projectId !== project.id
      || t.selectedPath !== project.path || typeof t.root !== 'string' || !path.isAbsolute(t.root)
      || !Number.isFinite(t.trustedAt) || t.trustedAt <= 0 || typeof t.device !== 'string' || !/^\d+$/.test(t.device)
      || typeof t.inode !== 'string' || !/^[1-9]\d*$/.test(t.inode) || typeof t.createdNs !== 'string' || !/^[1-9]\d*$/.test(t.createdNs)) return false;
    const root = fs.realpathSync.native(project.path);
    if (!samePath(root, t.root) || tooBroad(root)) return false;
    const stat = fs.statSync(root, { bigint: true });
    return stat.isDirectory() && stat.ino !== 0n && String(stat.dev) === t.device && String(stat.ino) === t.inode && String(stat.birthtimeNs) === t.createdNs;
  } catch { return false; }
}

/** Existing or future target, resolving the nearest existing ancestor; dangling links fail closed. */
export { canonicalAuthorityPath as canonicalTrustTarget } from './paths';

/** This is an authorization check, not an OS sandbox or a check/use race guarantee. */
export function projectTrustContains(project: { id: string; path: string; location?: unknown }, value: unknown, target: string): boolean {
  if (!validProjectFolderTrust(project, value)) return false;
  try { return contains(value.root, canonicalTrustTarget(target)); } catch { return false; }
}

/** A deliberately small glob language: literals, slash, * and ?. Everything
 * requiring brace/extglob/escape/vendor-specific parsing keeps user approval.
 */
function unambiguousGlob(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && /^[A-Za-z0-9_.*?/-]+$/.test(value) && !value.startsWith('-')
    && value.split('/').every(part => part.length > 0 && part !== '.' && !part.includes('..'));
}

/** Recursive SDK reads are only eligible when the complete search tree has no links.
 * This bounded preflight is conservative; it does not claim atomic check/use isolation.
 */
export function trustedReadInput(tool: string, input: Record<string, unknown>, cwd: string,
  allows: (target: string) => boolean): Record<string, unknown> | undefined {
  if (!['Read', 'Glob', 'Grep'].includes(tool)) return undefined;
  const field = tool === 'Read' ? 'file_path' : 'path';
  const raw = input[field] ?? (tool === 'Read' ? undefined : cwd);
  if (typeof raw !== 'string' || !raw || /[\x00-\x1f]/.test(raw)) return undefined;
  if (raw.split(/[\\/]/).includes('..')) return undefined;
  const target = path.resolve(cwd, raw);
  try {
    const real = fs.realpathSync.native(target);
    if (!allows(real)) return undefined;
    const stat = fs.lstatSync(real);
    if (tool === 'Read') {
      if (!stat.isFile()) return undefined;
    } else {
      // Do not forward patterns whose expansion could manufacture traversal or roots.
      if (tool === 'Glob' && !unambiguousGlob(input.pattern)) return undefined;
      if (tool === 'Grep' && input.glob !== undefined && !unambiguousGlob(input.glob)) return undefined;
      let remaining = 10000;
      const visit = (entry: string, depth: number): boolean => {
        if (--remaining < 0 || depth > 64 || !allows(entry)) return false;
        const info = fs.lstatSync(entry);
        if (info.isSymbolicLink()) return false;
        if (!info.isDirectory()) return info.isFile();
        return fs.readdirSync(entry).every(name => visit(path.join(entry, name), depth + 1));
      };
      if (!visit(real, 0)) return undefined;
    }
    return { ...input, [field]: real };
  } catch { return undefined; }
}
