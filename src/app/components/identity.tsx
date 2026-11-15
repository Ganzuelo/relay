// How agents, people and live status look. Used by the rail, the panel and page headers; messages and approvals later.
import { Bot as BotIcon } from 'lucide-react';
import type { AvatarSpec, UserAvatar as UserAvatarSpec } from '../../shared/types';
import { cn } from '../lib/cn';
import { Avatar, AvatarFallback, AvatarImage } from './ui/avatar';
import { Badge } from './ui/badge';
import { STATE_LABEL, type TaskState } from '../state/tasks';

/** Values for the named avatar colors saved on agents. Custom `#rrggbb` colors pass through. */
const AGENT_COLORS: Record<string, string> = {
  black: 'oklch(0.556 0 0)', brown: 'oklch(0.55 0.09 60)', red: 'oklch(0.637 0.237 25)', orange: 'oklch(0.646 0.222 41.116)',
  yellow: 'oklch(0.769 0.188 70.08)', green: 'oklch(0.627 0.17 149)', cyan: 'oklch(0.6 0.118 184.704)', blue: 'oklch(0.623 0.214 259.815)',
  violet: 'oklch(0.606 0.25 292.717)', magenta: 'oklch(0.627 0.265 330)', gray: 'oklch(0.556 0 0)',
};
export const agentColor = (color: string) => AGENT_COLORS[color] ?? color;

/** An agent's mark: the Lucide bot in its configured color on a muted rounded square. */
export function AgentAvatar({ avatar, size = 32, animated = false, bare = false }: { avatar: AvatarSpec; size?: number; animated?: boolean; bare?: boolean }) {
  return (
    <Avatar aria-hidden className="rounded-md" style={{ width: size, height: size, color: agentColor(avatar.color) }}>
      <AvatarFallback className={bare ? 'rounded-none bg-transparent' : 'rounded-md'}><BotIcon className={animated ? 'agent-bot' : undefined} style={{ width: Math.round(size * (bare ? 0.85 : 0.56)), height: Math.round(size * (bare ? 0.85 : 0.56)) }}>{animated && <path className="agent-bot-mouth" d="M10.5 17h3" />}</BotIcon></AvatarFallback>
    </Avatar>
  );
}

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase() ?? '').join('') || 'You';

export function UserAvatar({ name, avatar, size = 32 }: { name: string; avatar?: UserAvatarSpec; size?: number }) {
  return (
    <Avatar aria-hidden className="border font-semibold" style={{ width: size, height: size, fontSize: Math.round(size * 0.375) }}>
      {avatar?.image && <AvatarImage alt="" src={avatar.image} />}
      <AvatarFallback>{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

const DOT: Record<TaskState, string> = { working: 'bg-ok', waiting: 'bg-warn', error: 'bg-danger', idle: 'bg-idle' };

/** A decorative status dot. Always put the state's label beside it or on the row. */
export function Dot({ state, className }: { state: TaskState; className?: string }) {
  return <span aria-hidden className={cn('size-1.75 shrink-0 rounded-full', DOT[state], state === 'working' && 'motion-safe:animate-pulse', className)} />;
}

/** A state as a bordered pill: dot and label. */
export function StatePill({ state, className }: { state: TaskState; className?: string }) {
  return <Badge className={cn('h-6 gap-1.5 px-2.5 text-xs', className)}><Dot state={state} />{STATE_LABEL[state]}</Badge>;
}
