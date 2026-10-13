import type { Bot, Message } from '../../shared/types';
import { Avatar } from '../lib/ui';
import { useBotMotion } from '../lib/useBotMotion';

/** A Bot's animated avatar, reacting to its run state. */
export function BotAvatar({ bot, messages, size, followPointer }: { bot: Bot; messages?: Message[]; size: number; followPointer?: boolean }) {
  const motion = useBotMotion(bot, messages);
  return <Avatar avatar={bot.avatar} size={size} motion={motion} seed={bot.id} followPointer={followPointer} />;
}
