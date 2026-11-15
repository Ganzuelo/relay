// Turns a task's messages into the rows of its log: day and "Worked for" separators, grouped tool runs,
// agent-to-agent lines, and messages. Pure, so the view only draws.
import { peerRuns, type PeerRun } from '../../../shared/agentPhase';
import { toolStacks } from '../../../shared/toolStacks';
import type { MemoryNote, Message, ToolInfo } from '../../../shared/types';
import { dayLabel, duration } from '../../lib/time';

export type Entry =
  | { kind: 'separator'; key: string; label: string }
  | { kind: 'message'; key: string; message: Message; /** First agent reply of a turn: shows the agent's avatar. */ lead?: boolean }
  | { kind: 'tools'; key: string; messages: Message[] }
  | { kind: 'peer-run'; key: string; run: PeerRun }
  | { kind: 'peer-group'; key: string; messages: Message[] };

/** As in the old renderer: a gap this long between messages earns a fresh day/time separator. */
const GAP_FOR_SEPARATOR = 60 * 60 * 1000;

const isUserTurn = (m: Message) => m.role === 'user' && !m.fromAgent;

/**
 * `finished`: the agent is not working on this task now, so the last turn is complete and may get its
 * "Worked for" line. A turn's length runs from the user's message to the last message the agent added in it.
 */
export function buildLog(messages: Message[], finished: boolean): { entries: Entry[]; activeRun?: PeerRun } {
  const runs = peerRuns(messages);
  const hidden = new Set(runs.flatMap(r => r.messages.map(m => m.id)));
  const anchors = new Map(runs.map(r => [r.anchor.id, r]));
  const last = messages.at(-1);
  const activeRun = runs.find(r => r.messages.some(m => m.id === last?.id));
  const stacks = toolStacks(messages.filter(m => !hidden.has(m.id) || anchors.has(m.id)), new Set(anchors.keys()));

  const entries: Entry[] = [];
  let previousAt = 0;
  let turn: { start: number; end: number; worked: boolean } | null = null;
  let leadDone = false;
  const closeTurn = (key: string) => {
    if (turn?.worked && turn.end - turn.start >= 1000) entries.push({ kind: 'separator', key: `worked:${key}`, label: `Worked for ${duration(turn.end - turn.start)}` });
    turn = null;
  };

  for (let i = 0; i < stacks.length; i++) {
    const stack = stacks[i];
    const first = stack.kind === 'stack' ? stack.messages[0] : stack.message;
    const lastAt = stack.kind === 'stack' ? stack.messages.at(-1)!.createdAt : first.createdAt;
    if (isUserTurn(first)) closeTurn(first.id);
    const day = new Date(first.createdAt).toDateString() !== new Date(previousAt).toDateString();
    if (day || first.createdAt - previousAt > GAP_FOR_SEPARATOR) { entries.push({ kind: 'separator', key: `day:${first.id}`, label: dayLabel(first.createdAt) }); leadDone = false; }
    previousAt = lastAt;

    if (isUserTurn(first)) { turn = { start: first.createdAt, end: first.createdAt, worked: false }; leadDone = false; }
    else if (turn) { turn.end = Math.max(turn.end, lastAt); if (stack.kind === 'stack' || first.role === 'tool') turn.worked = true; }

    const run = anchors.get(first.id);
    if (run) { entries.push({ kind: 'peer-run', key: first.id, run }); continue; }
    if (stack.kind === 'stack') { entries.push({ kind: 'tools', key: first.id, messages: stack.messages }); continue; }
    // Consecutive agent-to-agent messages are one line. A handoff keeps its own line.
    if (first.role === 'peer') {
      const group = [first];
      for (let next = stacks[i + 1]; !first.peer?.handoff && next?.kind === 'message' && next.message.role === 'peer' && !next.message.peer?.handoff; next = stacks[i + 1]) { group.push(next.message); i++; }
      previousAt = group.at(-1)!.createdAt;
      entries.push({ kind: 'peer-group', key: first.id, messages: group });
      continue;
    }
    const lead = first.role === 'assistant' && !leadDone;
    if (lead) leadDone = true;
    entries.push({ kind: 'message', key: first.id, message: first, lead });
  }
  if (finished) closeTurn('end');
  return { entries, activeRun };
}

// ---- Tools ----

/** Friendly names for Relay's own tools, which arrive as mcp__relay__x (Claude Code) or "relay · x" (Codex). Same wording as the old renderer. */
const RELAY_TOOL_LABELS: Record<string, string> = {
  list_agents: 'Checked your team', notify_user: 'Sent you a notification', list_apps: 'Checked extensions', list_app_tools: 'Discovered extension tools', call_app_tool: 'Used an extension',
  generate_image: 'Generating image', list_skills: 'Checked skills', load_skill: 'Used skill', read_skill_file: 'Read skill file', propose_skill: 'Drafted a skill', update_skill: 'Proposed a skill update',
  list_skill_catalog: 'Browsed skills', handoff_task: 'Handed off task', send_message: "Couldn't message an agent", send_report: 'Sent a report',
};

/** The verb a tool's one-line marker leads with, for the runtimes' built-in tools. Anything else shows its own name. */
const VERBS: Record<string, [running: string, done: string]> = {
  Bash: ['Running', 'Ran'], 'Ran command': ['Running', 'Ran'],
  Edit: ['Editing', 'Edited'], MultiEdit: ['Editing', 'Edited'], Write: ['Writing', 'Wrote'], 'Edited files': ['Editing', 'Edited'], NotebookEdit: ['Editing', 'Edited'],
  Read: ['Reading', 'Read'], Grep: ['Searching', 'Searched'], Glob: ['Finding', 'Found'], WebFetch: ['Fetching', 'Fetched'],
  WebSearch: ['Searching the web for', 'Searched the web for'], 'Searched the web': ['Searching the web for', 'Searched the web for'],
};

export interface ToolLine { verb: string; subject: string; output?: string; status: ToolInfo['status']; icon?: 'memory' }

export function memoryLabel(note: MemoryNote): string {
  return note.undone
    ? { saved: 'Memory removed', updated: 'Memory change undone', forgot: 'Memory restored' }[note.action]
    : { saved: 'Memory saved', updated: 'Memory updated', forgot: 'Memory forgotten' }[note.action];
}

const MEMORY_TOOL_LABELS: Record<string, [running: string, done: string, error: string]> = {
  remember: ['Saving memory…', 'Memory saved', "Couldn't save memory"],
  update_memory: ['Updating memory…', 'Memory updated', "Couldn't update memory"],
  forget_memory: ['Forgetting memory…', 'Memory forgotten', "Couldn't forget memory"],
  recall: ['Checking memory…', 'Checked memory', "Couldn't check memory"],
  rate_memory: ['Rating memory…', 'Rated memory', "Couldn't rate memory"],
};

/** What a tool marker says: "Ran `npm test`", "Edited `src/a.ts`", "Checked memory". */
export function toolLine(t: ToolInfo): ToolLine {
  const relay = t.name.match(/^(?:mcp__relay__|relay · )(\w+)$/)?.[1];
  if (relay) {
    const memory = MEMORY_TOOL_LABELS[relay];
    if (memory) return { verb: memory[t.status === 'running' ? 0 : t.status === 'error' ? 2 : 1], subject: '', status: t.status, output: t.output, icon: 'memory' };
    // render_ui / show_table / show_form arguments are the view's source; never dump them into the log.
    if (relay === 'render_ui' || relay === 'render_agent_ui') return { verb: t.status === 'error' ? 'Couldn’t build the view' : 'Building an interactive view…', subject: '', status: t.status, output: t.status === 'error' ? t.output : undefined };
    if (relay === 'show_table' || relay === 'show_form') {
      const what = relay === 'show_table' ? 'table' : 'form';
      return { verb: t.status === 'error' ? `Couldn’t show the ${what}` : `Preparing a ${what}…`, subject: '', status: t.status, output: t.status === 'error' ? t.output : undefined };
    }
    let subject = t.detail;
    try { const a = JSON.parse(t.detail); subject = [a.tool ?? a.name, a.file].filter(Boolean).join(' · '); } catch { /* Not JSON: keep it as it is. */ }
    return { verb: RELAY_TOOL_LABELS[relay] ?? relay, subject, status: t.status, output: t.output };
  }
  const verbs = VERBS[t.name];
  const mcp = t.name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  const verb = verbs ? verbs[t.status === 'running' ? 0 : 1] : mcp ? `${mcp[2]} (${mcp[1]})` : t.name;
  return { verb, subject: t.detail.replace(/\s+/g, ' ').trim(), status: t.status, output: t.output };
}
