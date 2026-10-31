// "Auto" permissions: agents act on their own, but risky actions still ask. This decides what counts as risky.
// The check is a deliberately broad pattern list over the whole command line (chained commands included), so it
// errs toward asking. It is a guard against mistakes, not a sandbox: an agent determined to hide a command can.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalAuthorityPath } from './paths';

const RISKY: [RegExp, string][] = [
  [/\brm\s+(-\w*\s+)*-\w*[rf]/i, 'deletes files recursively or forcibly'],
  [/\b(rmdir|rd)\s+.*\/s\b/i, 'deletes a folder tree'],
  [/\bdel\s+.*\/[sq]\b/i, 'deletes files in bulk'],
  [/\bRemove-Item\b.*-(Recurse|Force)\b/i, 'deletes files recursively or forcibly'],
  [/\bgit\s+push\b/i, 'pushes to a remote'],
  [/\bgit\s+reset\s+--hard\b/i, 'discards local changes'],
  [/\bgit\s+clean\s+-\w*f/i, 'deletes untracked files'],
  [/\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, 'discards local changes'],
  [/\bgit\s+branch\s+-D\b/, 'force-deletes a branch'],
  [/\bgit\s+(rebase|filter-branch|filter-repo)\b/i, 'rewrites history'],
  [/\bgit\s+stash\s+(drop|clear)\b/i, 'deletes stashed work'],
  [/\b(sudo|runas|doas)\b/i, 'runs with elevated privileges'],
  [/\b(shutdown|reboot|restart-computer|stop-computer)\b/i, 'shuts down or restarts the computer'],
  [/(^|[\s;&|])format\s+[a-z]:|\b(mkfs\S*|diskpart|fdisk|Format-Volume|Clear-Disk)\b/i, 'formats or partitions a disk'],
  [/\bdd\s+if=/i, 'writes raw disk data'],
  [/\b(chmod|chown)\s+(-\w*R|--recursive)/i, 'changes permissions recursively'],
  [/\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b.*\|\s*(sh|bash|zsh|pwsh|powershell|iex|python\d?|node)\b/i, 'runs a script downloaded from the internet'],
  [/\b(iex|Invoke-Expression)\b/i, 'runs dynamically built code'],
  [/\b(npm|pnpm|yarn)\s+publish\b|\b(cargo|gem)\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b/i, 'publishes a package'],
  [/\bgh\s+(release|repo\s+delete|pr\s+merge)\b/i, 'changes a GitHub repository'],
  [/\b(reg\s+(add|delete)|Set-ItemProperty\s+.*HK(LM|CU)|Remove-ItemProperty)\b/i, 'edits the Windows registry'],
  [/\b(Set-ExecutionPolicy|netsh|bcdedit|schtasks|sc(\.exe)?\s+(delete|config|create))\b/i, 'changes system settings'],
  [/\b(kill\s+-9|killall|pkill|taskkill\b.*\/f|Stop-Process\b.*-Force)/i, 'force-stops processes'],
  [/\b(drop\s+(table|database|schema)|truncate\s+table)\b/i, 'deletes database data'],
  [/\bdocker\s+(system\s+prune|volume\s+(rm|prune))\b|\bkubectl\s+delete\b|\bterraform\s+(apply|destroy)\b/i, 'changes or deletes infrastructure'],
  [/(^|[\s;&|])>\s*\/dev\/(sd|nvme|disk)/i, 'writes to a disk device'],
];

/** Why a shell command needs approval in Auto mode, or undefined when it can run on its own. */
export function riskyCommand(command: string): string | undefined {
  return RISKY.find(([pattern]) => pattern.test(command))?.[1];
}

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export const OUTSIDE_FOLDER = 'changes a file outside the working folder';

/** The file a Claude Code write tool would change, if any. */
export function writeTarget(toolName: string, input: Record<string, unknown>): string | undefined {
  return WRITE_TOOLS.has(toolName) ? [input.file_path, input.notebook_path].find((v): v is string => typeof v === 'string') : undefined;
}

const INSTRUCTION_FILES = new Set(['agents.md', 'claude.md']);

/** Whether a path names an instruction file (AGENTS.md / CLAUDE.md, at any depth). */
export function isInstructionFile(target: string): boolean {
  return INSTRUCTION_FILES.has(path.basename(target.replace(/[\\/]+$/, '')).toLowerCase());
}

/**
 * The instruction file this call would edit, if any: write tools on an instruction file,
 * or a shell command that writes to one (redirect, in-place edit, move/copy onto, delete).
 * Reads (`cat`, grep) do not count.
 */
export function instructionWriteTarget(toolName: string, input: Record<string, unknown>): string | undefined {
  const file = writeTarget(toolName, input);
  if (file && isInstructionFile(file)) return file;
  if (typeof input.command !== 'string') return undefined;
  const command = input.command;
  const name = /(^|[\s"'`])((?:[\w@.~-]+[\\/])*AGENTS\.md|(?:[\w@.~-]+[\\/])*CLAUDE\.md)\b/i.exec(command)?.[2];
  if (!name) return undefined;
  const writes = />\s*\S|>>|\bsed\s+(-\w*\s+)*-\w*i|\btee\b|\brm\b|\bmv\b|\bcp\b|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item/i.test(command);
  return writes ? name : undefined;
}

/**
 * What a project's instruction-file policy (Allow / Ask first / Never for AGENTS.md and
 * CLAUDE.md edits) does to this call: 'deny' refuses outright, 'ask' always prompts even
 * in Auto, and undefined lets the call follow the usual permission rules.
 */
export function instructionEditDecision(policy: 'allow' | 'ask' | 'never' | undefined, toolName: string, input: Record<string, unknown>): 'deny' | 'ask' | undefined {
  if (!policy || policy === 'allow') return undefined;
  if (!instructionWriteTarget(toolName, input)) return undefined;
  return policy === 'never' ? 'deny' : 'ask';
}
/** Why a Claude Code tool call needs approval in Auto mode, or undefined when it can go ahead. */
export function autoApprovalReason(toolName: string, input: Record<string, unknown>, folders: (string | undefined)[]): string | undefined {
  if (typeof input.command === 'string') return riskyCommand(input.command);
  const file = writeTarget(toolName, input);
  if (file && !folders.some(f => insideFolder(f, file))) return OUTSIDE_FOLDER;
  return undefined;
}

/** The folder to offer for a task when an agent works on `target`: its Git repository root, else its own folder. */
export function suggestedFolder(target: string): string {
  let dir = path.resolve(target);
  try { if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir); } catch { dir = path.dirname(dir); }
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return dir;
  }
}

/** Folders too broad to let an agent change freely: drive roots, the home folder and its parents, and system folders. */
export function tooBroad(folder: string): boolean {
  const f = path.resolve(folder);
  if (path.parse(f).root === f || insideFolder(f, os.homedir())) return true;
  return [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, '/etc', '/usr', '/bin', '/System', '/Library']
    .some(sys => sys && insideFolder(sys, f));
}

/** Whether `file` (absolute or relative to `folder`) is inside the agent's working folder. */
export function insideFolder(folder: string | undefined, file: string): boolean {
  if (!folder || [folder, file].some(value => value.split(/[\\/]/).includes('..'))) return false;
  try {
    const root = canonicalAuthorityPath(path.resolve(folder));
    const target = canonicalAuthorityPath(path.resolve(folder, file));
    // Exact canonical components avoid case-sensitive Windows subtree confusion.
    return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  } catch { return false; }
}
