import type { Message } from './types';

/** Preserve the existing visibility of tools represented by richer cards or exchange lines. */
export function visibleTool(m: Message): boolean {
  if (m.role !== 'tool' || !m.tool || m.tool.name === 'ToolSearch') return false;
  const relay = m.tool.name.match(/^(?:mcp__relay__|relay · )(\w+)$/)?.[1];
  // The agent-message row shows what send_message did; only a failed call needs a tool card.
  if (relay === 'send_message') return m.tool.status === 'error';
  if ((relay === 'render_ui' || relay === 'render_agent_ui') && m.tool.status === 'done') return false;
  // The card itself (question, table, form, setup) shows what the call did; only failures need a tool card.
  return !(['remember', 'update_memory', 'forget_memory', 'ask_user', 'show_table', 'show_form', 'propose_setup'].includes(relay ?? '') && m.tool.status !== 'error');
}

export type ToolStackEntry = { kind: 'message'; message: Message } | { kind: 'stack'; messages: Message[] };

/** Group adjacent live/completed activity. Failures, approvals and written messages remain exposed. */
export function toolStacks(messages: Message[], peerAnchors: Set<string>): ToolStackEntry[] {
  const entries: ToolStackEntry[] = [];
  for (const message of messages) {
    // Older chats persisted redundant connector permission notices as ordinary events.
    // Keep storage intact; only omit the exact legacy format from the transcript.
    if (!peerAnchors.has(message.id) && message.role === 'event' && !message.workIndicator
      && /^Used [^\r\n]+: [A-Za-z0-9_.-]+ \(always allowed\)$/.test(message.text)) continue;
    if (!peerAnchors.has(message.id) && message.role === 'tool' && !visibleTool(message)) continue;
    if (!peerAnchors.has(message.id) && visibleTool(message) && (message.tool?.status === 'done' || message.tool?.status === 'running')) {
      const last = entries.at(-1);
      const previous = last?.kind === 'stack' ? last.messages.at(-1) : undefined;
      if (last?.kind === 'stack' && previous && previous.runId === message.runId && previous.sessionId === message.sessionId
        && message.createdAt - previous.createdAt < 60 * 60 * 1000) last.messages.push(message);
      else entries.push({ kind: 'stack', messages: [message] });
    } else entries.push({ kind: 'message', message });
  }
  return entries;
}
