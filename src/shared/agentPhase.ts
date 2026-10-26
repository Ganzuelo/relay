// What an agent is doing right now, derived once and shown the same way everywhere: the sidebar preview,
// the chat header, the typing indicator, the "Messaged X" rows and the avatar's motion.
import type { AgentExchange, AgentRef, Bot, Message } from './types';

export type AgentPhaseKind = 'idle' | 'working' | 'streaming' | 'checking' | 'approval' | 'error';
export interface AgentPhase {
  kind: AgentPhaseKind;
  /** Agents this one messaged and is waiting to hear back from (checking). */
  peers: AgentRef[];
  /** Waited-on agents that are paused for the user's approval. */
  peersNeedingApproval: AgentRef[];
  /** Short status text, e.g. "Checking with Bingo"; empty when idle. */
  label: string;
}

/** "Bingo", "Bingo and Muffin", "Bingo, Muffin and 2 more". */
export function listNames(agents: AgentRef[]): string {
  const names = agents.map(a => a.name);
  if (names.length <= 2) return names.join(' and ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/**
 * `streaming`: the agent's latest message is still receiving text. Messages to other agents are one-way, so an agent
 * is only checking while it's idle and waiting to hear back; its own work and approval prompts come first.
 */
export function agentPhase(bot: Pick<Bot, 'status' | 'waitingOn'>, bots: Pick<Bot, 'id' | 'name' | 'status'>[], streaming = false): AgentPhase {
  const none = { peers: [], peersNeedingApproval: [] };
  if (bot.status === 'waiting') return { kind: 'approval', ...none, label: 'Waiting for your approval' };
  if (bot.status === 'error') return { kind: 'error', ...none, label: '' };
  if (bot.status === 'working') return { kind: streaming ? 'streaming' : 'working', ...none, label: 'Working…' };
  // Current names, in case a messaged agent was renamed since.
  const peers = (bot.waitingOn ?? []).flatMap(a => { const b = bots.find(b => b.id === a.id); return b ? [{ id: a.id, name: b.name }] : []; });
  if (!peers.length) return { kind: 'idle', ...none, label: '' };
  const peersNeedingApproval = peers.filter(a => bots.find(b => b.id === a.id)?.status === 'waiting');
  const label = peersNeedingApproval.length
    ? `${listNames(peersNeedingApproval)} ${peersNeedingApproval.length === 1 ? 'needs' : 'need'} your approval`
    : `Waiting for ${listNames(peers)}`;
  return { kind: 'checking', peers, peersNeedingApproval, label };
}

/**
 * Consecutive agent messages in one chat, shown as one row (Grok Bot's agent-comm-group): a single message, one
 * message sent to several agents, or a back-and-forth thread.
 */
export type AgentCommSummary =
  | { kind: 'single'; direction: 'out' | 'in'; peer: AgentRef }
  | { kind: 'fanout'; peers: AgentRef[] }
  | { kind: 'thread'; messageCount: number; peers: AgentRef[] };

export function agentCommSummary(messages: Message[]): AgentCommSummary | null {
  const peerMessages = messages.filter(m => m.role === 'peer' && m.peer);
  if (!peerMessages.length) return null;
  const peers = [...new Map(peerMessages.map(m => [m.peer!.agent.id, m.peer!.agent] as const)).values()];
  if (peerMessages.length === 1) return { kind: 'single', direction: peerMessages[0].peer!.direction, peer: peerMessages[0].peer!.agent };
  if (peerMessages.every(m => m.peer!.direction === 'out') && peers.length === peerMessages.length) return { kind: 'fanout', peers };
  return { kind: 'thread', messageCount: peerMessages.length, peers };
}

/** "Message from Jim", "Messaged Jim", "Messaged 3 agents", "4 messages with Jim and Pam". */
export function agentCommLabel(summary: AgentCommSummary, nameOf: (a: AgentRef) => string = a => a.name): string {
  switch (summary.kind) {
    case 'single': return `${summary.direction === 'in' ? 'Message from' : 'Messaged'} ${nameOf(summary.peer)}`;
    case 'fanout': return `Messaged ${summary.peers.length} agents`;
    case 'thread': return `${summary.messageCount} messages with ${listNames(summary.peers.map(p => ({ ...p, name: nameOf(p) })))}`;
  }
}

/** The title and cue of a "Checking with…" card, worded like the asking agent's sidebar row and header. */
export function exchangeView(x: Pick<AgentExchange, 'agent' | 'status' | 'handoff'>, peer: Pick<Bot, 'name' | 'status'> | undefined) {
  const name = peer?.name ?? x.agent.name;
  const queued = x.status === 'running' && !!x.handoff?.queued;
  // A handed-over task can outlive the asking run: while the other agent is idle, its report is still owed.
  const working = x.status === 'running' && (queued || peer?.status === 'working' || peer?.status === 'waiting');
  const needsYou = x.status === 'running' && peer?.status === 'waiting';
  const title = x.status === 'done' ? `${name} replied`
    : x.status === 'error' ? `Couldn't get an answer from ${name}`
    : !peer ? `${name} is no longer on the team`
    : needsYou ? `${name} needs your approval`
    : queued ? `Queued for ${name}`
    : working ? `Checking with ${name}` : `Waiting for ${name}'s report`;
  return { name, title, working, needsYou };
}

/**
 * The status after "Messaged X" on the asking agent's exchange line (Grok Bot's bot-to-bot divider), worded like
 * the asking agent's sidebar row and header. `done`: X replied, shown as a second "Message from X" line.
 */
export function exchangeLine(x: Pick<AgentExchange, 'agent' | 'status' | 'handoff'>, peer: Pick<Bot, 'name' | 'status'> | undefined) {
  const { name, working, needsYou } = exchangeView(x, peer);
  const queued = x.status === 'running' && !!x.handoff?.queued;
  const status = x.status === 'done' ? ''
    : x.status === 'error' ? 'no answer'
    : !peer ? 'no longer on the team'
    : needsYou ? 'needs your approval'
    : queued ? 'queued…'
    : working ? 'working…' : 'waiting for the report';
  return { name, status, working: working && !needsYou, needsYou, done: x.status === 'done', failed: x.status === 'error' };
}

/** One message in the conversation between two agents, as the pair view shows it. */
export interface PairMessage {
  /** An agent message's shared id, or for older exchanges `<exchange message id>:request` / `:reply`. */
  key: string;
  exchangeId: string;
  from: AgentRef;
  text: string;
  at: number;
  /** A request still waiting for its reply (only on requests). */
  pending?: boolean;
  /** Why a request got no reply (only on requests). */
  error?: string;
}

export interface PeerRun {
  anchor: Message;
  peer: NonNullable<Message['peerRunOf']>;
  messages: Message[];
  outgoing: boolean;
}

/** An incoming report whose text is already shown as the reply on this chat's exchange line with that agent. */
export function reportOnExchange(m: Message, messages: Message[]): boolean {
  return !!m.fromAgent && m.role === 'user' && messages.some(x => x.exchange?.agent.id === m.fromAgent!.id && x.exchange.reply === m.text && x.createdAt <= m.createdAt);
}

/** Group explicit peer output, or old transcripts from a fromAgent request to the next user/task boundary. */
export function peerRuns(messages: Message[]): PeerRun[] {
  const groups: PeerRun[] = [];
  const byRun = new Map<string, PeerRun>();
  const isReport = (m: Message) => m.peerReport || (!m.peerRunOf && !m.runId && !!m.fromAgent && messages.some(x =>
    x.exchange?.agent.id === m.fromAgent!.id && x.exchange.reply === m.text && x.createdAt <= m.createdAt));
  const reportRuns = new Map<string, AgentRef>();
  let requester: AgentRef | undefined, sessionId: string | undefined;
  for (const m of messages) {
    if (m.sessionId !== sessionId || m.role === 'peer') requester = undefined;
    sessionId = m.sessionId;
    if (m.fromAgent && !isReport(m) && !m.peerHandoff) requester = m.fromAgent;
    if (requester && m.runId && /(?:^mcp__relay__|^relay · )send_report$/.test(m.tool?.name ?? '')) reportRuns.set(m.runId, requester);
  }
  let legacy: PeerRun | undefined;
  for (const m of messages) {
    // A newer agent message ends an old run, like a user message or a task boundary.
    if (legacy && (m.sessionId !== legacy.anchor.sessionId || m.role === 'peer')) legacy = undefined;
    if (m.role === 'peer') continue;
    if (m.role === 'user') {
      legacy = undefined;
      // A handed-off task belongs to the receiving agent and the user, so its turns aren't hidden behind the line.
      if (m.fromAgent && !isReport(m) && !m.peerHandoff) {
        const group: PeerRun = { anchor: m, peer: m.peerRunOf ?? m.fromAgent, messages: [m], outgoing: false };
        groups.push(group);
        if (m.runId) byRun.set(m.runId, group);
        else legacy = group;
      }
      continue;
    }
    let group = m.runId ? byRun.get(m.runId) : undefined;
    const peer = m.peerRunOf ?? (m.runId ? reportRuns.get(m.runId) : undefined);
    if (!group && peer) {
      group = { anchor: m, peer, messages: [], outgoing: true };
      groups.push(group);
      if (m.runId) byRun.set(m.runId, group);
    }
    // Old incoming requests had no runId, but their assistant/tool messages often did.
    if (!group && !m.peerRunOf) group = legacy;
    if (group) group.messages.push(m);
  }
  return groups;
}

/**
 * Everything two agents said to each other, oldest first: each request followed by its reply. Built only from the
 * asking agents' exchange records, so opening it from either agent's chat shows the same conversation.
 */
export function pairHistory(messages: Record<string, Message[] | undefined>, a: AgentRef, b: AgentRef): PairMessage[] {
  const out: PairMessage[] = [];
  // Agent messages: each is stored in both chats, so read only the sender's copy.
  for (const [sender, recipient] of [[a, b], [b, a]] as const) {
    for (const m of messages[sender.id] ?? []) {
      if (m.role !== 'peer' || m.peer?.direction !== 'out' || m.peer.agent.id !== recipient.id) continue;
      out.push({ key: m.peer.messageId, exchangeId: m.peer.messageId, from: sender, text: m.text, at: m.createdAt, ...(m.peer.error ? { error: m.peer.error } : {}) });
    }
  }
  for (const [asker, asked] of [[a, b], [b, a]] as const) {
    for (const m of messages[asker.id] ?? []) {
      const x = m.exchange;
      if (m.role !== 'agent' || !x || x.agent.id !== asked.id) continue;
      out.push({ key: m.id + ':request', exchangeId: m.id, from: asker, text: x.request, at: m.createdAt,
        ...(x.status === 'running' ? { pending: true } : {}), ...(x.status === 'error' ? { error: x.error || `${asked.name} didn't answer.` } : {}) });
      if (x.reply) out.push({ key: m.id + ':reply', exchangeId: m.id, from: asked, text: x.reply, at: m.createdAt });
    }
  }
  // Saved transcripts may have lost the asking-side record. Recover missing text from the answering run,
  // using the same grouping as the chat. Canonical exchange replies still win (including send_report).
  for (const [asked, asker] of [[a, b], [b, a]] as const) {
    for (const group of peerRuns(messages[asked.id] ?? [])) {
      if (group.peer.id !== asker.id || group.outgoing) continue;
      const m = group.anchor;
      const candidates = (messages[asker.id] ?? []).filter(x => x.exchange?.agent.id === asked.id);
      const canonical = candidates.find(x => x.id === group.peer.exchangeId)
        ?? candidates.filter(x => x.createdAt <= m.createdAt && (x.exchange!.request === m.text || !x.exchange!.request)).at(-1);
      const id = canonical?.id ?? m.id;
      let request = out.find(p => p.key === id + ':request');
      if (!request) {
        request = { key: id + ':request', exchangeId: id, from: asker, text: m.text, at: m.createdAt };
        out.push(request);
      } else if (!request.text) request.text = m.text;
      const reply = group.messages.filter(x => x.role === 'assistant').map(x => x.text).join('\n\n');
      if (reply && !out.some(p => p.key === id + ':reply')) {
        out.push({ key: id + ':reply', exchangeId: id, from: asked, text: reply, at: request.at });
      }
      if (!canonical && group.messages.some(x => x.streaming)) request.pending = true;
    }
  }
  // Stable: a reply keeps its place right after its request.
  return out.sort((x, y) => x.at - y.at);
}

/**
 * Which pair message a "Message from X" line in another agent's chat refers to: X's latest message to that agent
 * sent at or before the line (a request X made, or X's reply or report to a request), else the latest overall.
 */
export function pairFocus(history: PairMessage[], from: string, at: number): string | undefined {
  const fromX = history.filter(p => p.from.id === from && p.at <= at);
  return (fromX[fromX.length - 1] ?? history[history.length - 1])?.key;
}
