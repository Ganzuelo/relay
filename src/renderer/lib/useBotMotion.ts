import { useEffect, useRef, useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import { agentPhase } from '../../shared/agentPhase';
import type { MotionState } from './plush/character';

const REACTION_MS = 2400;

/**
 * Maps an agent's phase to an avatar motion state, with a short reaction when one of its runs ends.
 * Reactions follow `bot.lastRun`: a new 'done' cheers and a new 'error' droops; a stop, or switching which agent
 * this avatar shows, never reacts.
 */
export function useBotMotion(bot: Bot, messages: Message[] | undefined): MotionState {
  const streaming = !!messages?.length && messages[messages.length - 1].streaming === true;
  const phase = agentPhase(bot, [], streaming);
  const base: MotionState = phase.kind === 'approval' ? 'waiting' : phase.kind === 'error' ? 'idle' : phase.kind;

  const [reaction, setReaction] = useState<{ botId: string; state: MotionState } | null>(null);
  const seen = useRef({ botId: bot.id, at: bot.lastRun?.id ?? bot.lastRun?.at });
  const runAt = bot.lastRun?.at, runKey = bot.lastRun?.id ?? runAt, outcome = bot.lastRun?.outcome;
  useEffect(() => {
    if (seen.current.botId !== bot.id) { seen.current = { botId: bot.id, at: runKey }; setReaction(null); return; }
    if (runAt === undefined || runKey === seen.current.at) return;
    seen.current.at = runKey;
    if (outcome === 'stopped' || Date.now() - runAt > REACTION_MS) { setReaction(null); return; }
    setReaction({ botId: bot.id, state: outcome === 'error' ? 'failed' : 'finished' });
    const t = setTimeout(() => setReaction(null), REACTION_MS);
    return () => clearTimeout(t);
  }, [bot.id, runAt, runKey, outcome]);

  // The reaction belongs to the agent it was for; a new run replaces it at once.
  return base !== 'idle' ? base : reaction?.botId === bot.id ? reaction.state : 'idle';
}
