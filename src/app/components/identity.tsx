// How agents, people and live status look. Used by the rail, the panel and page headers; messages and approvals later.
import { Bot as BotIcon } from 'lucide-react';
import type { AvatarSpec, UserAvatar as UserAvatarSpec } from '../../shared/types';
import { cn } from '../lib/cn';
import { STATE_LABEL, type TaskState } from '../state/tasks';

/** Values for the named avatar colors saved on agents. Custom `#rrggbb` colors pass through. */
const AGENT_COLORS: Record<string, string> = {
  black: 'oklch(0.556 0 0)', brown: 'oklch(0.55 0.09 60)', red: 'oklch(0.637 0.237 25)', orange: 'oklch(0.646 0.222 41.116)',
  yellow: 'oklch(0.769 0.188 70.08)', green: 'oklch(0.627 0.17 149)', cyan: 'oklch(0.6 0.118 184.704)', blue: 'oklch(0.623 0.214 259.815)',
  violet: 'oklch(0.606 0.25 292.717)', magenta: 'oklch(0.627 0.265 330)', gray: 'oklch(0.556 0 0)',
};
export const agentColor = (color: string) => AGENT_COLORS[color] ?? color;

/** An agent's mark: a bot icon in the agent's color on a muted circle. A placeholder until the avatar system is redesigned. */
export function AgentAvatar({ avatar, size = 32 }: { avatar: AvatarSpec; size?: number }) {
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-muted" style={{ width: size, height: size, color: agentColor(avatar.color) }}>
      <BotIcon style={{ width: Math.round(size * 0.56), height: Math.round(size * 0.56) }} />
    </span>
  );
}

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase() ?? '').join('') || 'You';

export function UserAvatar({ name, avatar, size = 32 }: { name: string; avatar?: UserAvatarSpec; size?: number }) {
  if (avatar?.image) return <img alt="" src={avatar.image} className="shrink-0 rounded-full border object-cover" style={{ width: size, height: size }} />;
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-full border bg-muted font-semibold" style={{ width: size, height: size, fontSize: Math.round(size * 0.375) }}>
      {initials(name)}
    </span>
  );
}

const DOT: Record<TaskState, string> = { working: 'bg-ok', waiting: 'bg-warn', error: 'bg-danger', idle: 'bg-idle' };

/** A decorative status dot. Always put the state's label beside it or on the row. */
export function Dot({ state, className }: { state: TaskState; className?: string }) {
  return <span aria-hidden className={cn('size-1.75 shrink-0 rounded-full', DOT[state], state === 'working' && 'motion-safe:animate-pulse', className)} />;
}

/** A state as a bordered pill: dot and label. */
export function StatePill({ state, className }: { state: TaskState; className?: string }) {
  return <span className={cn('inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium', className)}><Dot state={state} />{STATE_LABEL[state]}</span>;
}
