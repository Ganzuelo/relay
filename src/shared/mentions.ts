// @mentions of other agents, shared by the composer, the transcript and the coordinator.
// Mentions are plain `@Name` text (agent names may contain spaces), resolved against known agents.
import type { AgentRef } from './types';

export const MAX_MENTIONS = 5;
const QUERY_LIMIT = 40;

/** The `@query` being typed at the caret: `@` at the start or after whitespace, no line break since. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  if (query.length > QUERY_LIMIT || /[\n@]/.test(query) || /^\s/.test(query)) return null;
  return { start: at, query };
}

/**
 * Agents matching a query: name prefix first, then word prefix, then role or substring matches. A trailing
 * space counts, so "@Ops " (a finished mention) matches nothing while "@New " still matches "New Agent".
 */
export function rankMentions<T extends AgentRef & { label?: string }>(agents: T[], query: string): T[] {
  const q = query.trimStart().toLowerCase();
  if (!q) return agents;
  const score = (a: T) => {
    const name = a.name.toLowerCase(), label = (a.label ?? '').toLowerCase();
    if (name.startsWith(q)) return 4;
    if (name.split(/\s+/).some(w => w.startsWith(q))) return 3;
    if (label.startsWith(q)) return 2;
    return name.includes(q) || label.includes(q) ? 1 : 0;
  };
  return agents.map((a, i) => ({ a, i, s: score(a) })).filter(x => x.s > 0).sort((x, y) => y.s - x.s || x.i - y.i).map(x => x.a);
}

export type MentionSegment = { text: string; agent?: AgentRef };

/** Splits text into plain runs and `@Name` mentions of the given agents (longest name wins). */
export function mentionSegments(text: string, agents: AgentRef[]): MentionSegment[] {
  const sorted = [...agents].filter(a => a.name.trim()).sort((a, b) => b.name.length - a.name.length);
  const out: MentionSegment[] = [];
  let plain = '';
  for (let i = 0; i < text.length;) {
    const boundaryBefore = i === 0 || /\s/.test(text[i - 1]);
    const agent = text[i] === '@' && boundaryBefore ? sorted.find(a => {
      const end = i + 1 + a.name.length;
      return text.slice(i + 1, end).toLowerCase() === a.name.toLowerCase() && (end === text.length || !/[\p{L}\p{N}_]/u.test(text[end]));
    }) : undefined;
    if (!agent) { plain += text[i++]; continue; }
    if (plain) { out.push({ text: plain }); plain = ''; }
    out.push({ text: text.slice(i, i + 1 + agent.name.length), agent });
    i += 1 + agent.name.length;
  }
  if (plain) out.push({ text: plain });
  return out;
}

/** Distinct agents mentioned in text, in order of first mention. */
export function mentionedAgents(text: string, agents: AgentRef[]): AgentRef[] {
  const seen = new Map<string, AgentRef>();
  for (const s of mentionSegments(text, agents)) if (s.agent && !seen.has(s.agent.id)) seen.set(s.agent.id, s.agent);
  return [...seen.values()];
}

export type ProjectSegment = { text: string; project?: AgentRef };

/**
 * Splits text into plain runs and `@Name` project mentions. Project and agent names share
 * one namespace in Relay (neither may reuse the other's name), so the same resolution
 * rules apply; run this on text with agent mentions already resolved.
 */
export function projectMentionSegments(text: string, projects: AgentRef[]): ProjectSegment[] {
  return mentionSegments(text, projects).map(s => s.agent ? { text: s.text, project: s.agent } : { text: s.text });
}

/** Distinct projects mentioned in text, in order of first mention. */
export function mentionedProjects(text: string, projects: AgentRef[]): AgentRef[] {
  const seen = new Map<string, AgentRef>();
  for (const s of projectMentionSegments(text, projects)) if (s.project && !seen.has(s.project.id)) seen.set(s.project.id, s.project);
  return [...seen.values()];
}