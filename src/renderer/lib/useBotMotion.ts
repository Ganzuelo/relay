import { useEffect, useRef, useState } from 'react';
import type { Bot, Message } from '../../shared/types';
import type { MotionState } from './avatarMotion';

const REACTION_MS = 2400;

/** Maps a Bot's run status to an avatar motion state, with a short reaction when a run ends. */
export function useBotMotion(bot: Bot, messages: Message[] | undefined): MotionState {
  const streaming = !!messages?.length && messages[messages.length - 1].streaming === true;
  const base: MotionState =
    bot.status === 'waiting' ? 'waiting'
    : bot.status === 'working' ? (streaming ? 'streaming' : 'working')
    : 'idle';

  const [reaction, setReaction] = useState<MotionState | null>(null);
  const prev = useRef(bot.status);
  useEffect(() => {
    const was = prev.current;
    prev.current = bot.status;
    const ended = (was === 'working' || was === 'waiting') && (bot.status === 'idle' || bot.status === 'error');
    if (!ended) { if (bot.status === 'working' || bot.status === 'waiting') setReaction(null); return; }
    setReaction(bot.status === 'error' ? 'failed' : 'finished');
    const t = setTimeout(() => setReaction(null), REACTION_MS);
    return () => clearTimeout(t);
  }, [bot.status]);

  return base !== 'idle' ? base : reaction ?? 'idle';
}
