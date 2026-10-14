// "Auto" permissions: agents act on their own, but risky actions still ask. This decides what counts as risky.
// The check is a deliberately broad pattern list over the whole command line (chained commands included), so it
// errs toward asking. It is a guard against mistakes, not a sandbox: an agent determined to hide a command can.
import path from 'node:path';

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

/** Why a Claude Code tool call needs approval in Auto mode, or undefined when it can go ahead. */
export function autoApprovalReason(toolName: string, input: Record<string, unknown>, folder: string | undefined): string | undefined {
  if (typeof input.command === 'string') return riskyCommand(input.command);
  const file = [input.file_path, input.notebook_path].find((v): v is string => typeof v === 'string');
  if (WRITE_TOOLS.has(toolName) && file && !insideFolder(folder, file)) return 'changes a file outside the working folder';
  return undefined;
}

/** Whether `file` (absolute or relative to `folder`) is inside the agent's working folder. */
export function insideFolder(folder: string | undefined, file: string): boolean {
  if (!folder) return false;
  const root = path.resolve(folder), target = path.resolve(root, file);
  const rel = path.relative(process.platform === 'win32' ? root.toLowerCase() : root, process.platform === 'win32' ? target.toLowerCase() : target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
