// Slash commands in the composer. "/" counts only at the start of the draft, so a path
// such as /bin/bash inside a message stays ordinary text.
import type { SkillInfo } from './types';

export const TICKET_USAGE = 'Write the ticket after /ticket, like "/ticket Fix the sidebar".';
export const TASK_USAGE = 'Type /task on its own to start a new task.';
export const ATTACH_USAGE = 'Type /attach on its own to choose files.';
/** Keeps a local-command notice from being folded into an agent run that is already on screen. */
export const LOCAL_COMMAND_RUN = 'local-command';

const QUERY_LIMIT = 64;

export type LocalSlashCommand = {
  name: 'ticket' | 'task' | 'handoff' | 'attach';
  description: string;
  kind: 'local';
};

export type SkillSlashCommand = {
  name: string;
  description: string;
  kind: 'skill';
  skillId?: string;
};

export type SlashCommand = LocalSlashCommand | SkillSlashCommand;

export const BUILTIN_SLASH_COMMANDS: LocalSlashCommand[] = [
  { name: 'ticket', description: 'File a ticket in the Inbox', kind: 'local' },
  { name: 'task', description: 'Start a new task', kind: 'local' },
  { name: 'handoff', description: 'Hand this task to another agent', kind: 'local' },
  { name: 'attach', description: 'Attach files', kind: 'local' },
];

const RESERVED = new Set<string>(BUILTIN_SLASH_COMMANDS.map(command => command.name));

/** Built-in commands, then this agent's enabled skills. A skill cannot take over a built-in name. */
export function commandsFor(skills: Pick<SkillInfo, 'id' | 'name' | 'description'>[]): SlashCommand[] {
  const seen = new Set<string>();
  const skillCommands: SkillSlashCommand[] = [];
  for (const skill of skills) {
    const name = skill.name.trim();
    const key = name.toLowerCase();
    if (!name || RESERVED.has(key) || seen.has(key)) continue;
    seen.add(key);
    skillCommands.push({ name, description: skill.description, kind: 'skill', skillId: skill.id });
  }
  return [...BUILTIN_SLASH_COMMANDS, ...skillCommands];
}

/** The `/query` being typed at the caret. The slash must be the first non-space character of the draft. */
export function slashQuery(text: string, caret: number): { start: number; query: string } | null {
  const end = Math.max(0, Math.min(caret, text.length));
  const slash = text.slice(0, end).lastIndexOf('/');
  if (slash < 0 || !/^\s*$/.test(text.slice(0, slash))) return null;
  const query = text.slice(slash + 1, end);
  if (query.length > QUERY_LIMIT || /[\s/]/.test(query)) return null;
  return { start: slash, query };
}

/** Name prefix, then name substring, then a description match of at least two characters. */
export function rankCommands<T extends { name: string; description: string }>(commands: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  const score = (command: T) => {
    const name = command.name.toLowerCase();
    if (name.startsWith(q)) return 3;
    if (name.includes(q)) return 2;
    if (q.length >= 2 && command.description.toLowerCase().includes(q)) return 1;
    return 0;
  };
  return commands.map((command, index) => ({ command, index, score: score(command) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(item => item.command);
}

/** A whole draft that is one known command. Unknown names, and `/bin/bash`, return null so they send as text. */
export function parseSlashCommand(text: string, commands: SlashCommand[]): { command: SlashCommand; arg: string } | null {
  const match = /^\s*\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  const command = commands.find(item => item.name.toLowerCase() === match[1].toLowerCase());
  if (!command) return null;
  return { command, arg: (match[2] ?? '').trim() };
}

/** The leading `/name` when it is exactly a known command, so the backdrop can color that token. */
export function leadingCommandToken(text: string, commands: SlashCommand[]): { start: number; end: number } | null {
  const match = /^(\s*)\/([^\s/]+)/.exec(text);
  if (!match || !commands.some(command => command.name.toLowerCase() === match[2].toLowerCase())) return null;
  const start = match[1].length;
  return { start, end: start + 1 + match[2].length };
}

export function skillInvocationNote(name: string): string {
  return `[Relay: the user invoked the skill \`${name}\`. Call load_skill with that name before answering, then follow it for the rest of this message.]`;
}
