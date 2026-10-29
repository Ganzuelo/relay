import fs from 'node:fs';
import path from 'node:path';

/**
 * Windows can reach a network folder two ways: through a mapped drive (T:\work) or its share (\\server\share\work).
 * Node's native realpath answers with the share, while folder pickers and agents usually use the drive letter,
 * so paths are compared in share form and stored in drive form.
 */

const DRIVE_TTL_MS = 30_000;
const drives = new Map<string, { root: string; at: number }>();

/** What a drive letter points at: `\\server\share` for a mapped network drive, else the drive itself. Re-read now and then in case it's remapped. */
function driveRoot(letter: string): string {
  const drive = `${letter.toUpperCase()}:\\`;
  const cached = drives.get(drive);
  if (cached && Date.now() - cached.at < DRIVE_TTL_MS) return cached.root;
  let root = drive;
  try { root = fs.realpathSync.native(drive); } catch { /* Disconnected: compare it as written. */ }
  drives.set(drive, { root, at: Date.now() });
  return root;
}

const isShare = (p: string) => p.startsWith('\\\\');
const withSep = (p: string) => p.endsWith('\\') ? p : p + '\\';

/** `p` in share form if it's on a mapped network drive. */
function shareForm(p: string): string {
  const drive = /^([a-z]):(\\|$)/i.exec(p);
  if (!drive) return p;
  const root = driveRoot(drive[1]);
  return isShare(root) ? withSep(root) + p.slice(drive[0].length) : p;
}

/** One spelling per place, for comparing paths: mapped drives in share form, and case ignored on Windows. */
export function comparablePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? shareForm(resolved).toLowerCase() : resolved;
}

/** The real folder behind `input`, like `fs.realpathSync.native`, but kept on the mapped drive the user knows it by. */
export function realFolderPath(input: string): string {
  const real = fs.realpathSync.native(input);
  if (process.platform !== 'win32' || !isShare(real)) return real;
  const typed = /^([a-z]):/i.exec(path.resolve(input))?.[1].toUpperCase();
  if (typed) driveRoot(typed);
  // The drive the user typed comes first; otherwise any mapped drive already seen that holds this share.
  const candidates = [...drives.entries()].sort(([a], [b]) => Number(b[0] === typed) - Number(a[0] === typed));
  const lower = real.toLowerCase();
  for (const [drive, { root }] of candidates) {
    if (!isShare(root)) continue;
    if (lower === root.toLowerCase() || lower === withSep(root).toLowerCase()) return drive;
    if (lower.startsWith(withSep(root).toLowerCase())) return drive + real.slice(withSep(root).length);
  }
  return real;
}

/** Resolve the final target, or nearest existing parent; dangling links fail closed. */
export function canonicalAuthorityPath(input: string): string {
  if (!path.isAbsolute(input) || /[\x00-\x1f]/.test(input)) throw new Error('An absolute path is required.');
  if (input.split(/[\\/]/).includes('..')) throw new Error('Parent traversal requires explicit approval.');
  let current = path.resolve(input);
  const missing: string[] = [];
  for (;;) {
    try {
      fs.lstatSync(current);
      return path.join(fs.realpathSync.native(current), ...missing);
    } catch (error) {
      // A dangling symlink exists but cannot resolve: do not walk above it.
      try { fs.lstatSync(current); throw new Error('Unresolvable link.'); }
      catch (probe) { if ((probe as NodeJS.ErrnoException).code !== 'ENOENT') throw probe; }
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current)); current = parent;
    }
  }
}
