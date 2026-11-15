import { agentPhase } from '../../shared/agentPhase';
import type { Bot, Message } from '../../shared/types';

export type AgentActivity = 'idle' | 'listening' | 'working' | 'responding';
export type AgentIndicator = AgentActivity | 'attention' | 'error';
export interface AgentPresence { activity: AgentActivity; indicator: AgentIndicator; label: string }

/** One lifecycle projection for both face and badge. Listening has no runtime signal yet.
 * Approval/error win over stale streams. Peer waits are attentive, never active work.
 * Only the latest message in the current task can make the bot respond: a later tool,
 * user turn or event must not revive an old streaming flag. Terminal bot status wins.
 */
export function agentPresence(bot: Bot, bots: Bot[], messages: Message[] = []): AgentPresence {
  const latest = messages.findLast(m => !m.sessionId || m.sessionId === bot.activeSessionId);
  const streaming = latest?.role === 'assistant' && latest.streaming === true
    && !(latest.runId && latest.runId === bot.lastRun?.id);
  const phase = agentPhase(bot, bots, streaming);
  if (phase.kind === 'approval') return { activity: 'idle', indicator: 'attention', label: 'Needs you' };
  if (phase.kind === 'error') return { activity: 'idle', indicator: 'error', label: 'Stopped' };
  if (phase.kind === 'checking') return { activity: 'idle', indicator: phase.peersNeedingApproval.length ? 'attention' : 'idle', label: phase.label };
  if (phase.kind === 'streaming') return { activity: 'responding', indicator: 'responding', label: 'Responding' };
  if (phase.kind === 'working') return { activity: 'working', indicator: 'working', label: 'Working' };
  return { activity: 'idle', indicator: 'idle', label: 'Idle' };
}
