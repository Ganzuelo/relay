import type { AvatarSpec, Bot } from '../../shared/types';
import { agentPresence } from '../state/agentActivity';
import { useApp } from '../state/store';
import { AgentActivityAvatar } from './AgentActivityAvatar';
import { Hint } from './ui/tooltip';

/** The same authoritative activity in the panel, chat header and editable details preview. */
export function LiveAgentAvatar({ agent, avatar = agent.avatar, size = 32, bare = false }: { agent: Bot; avatar?: AvatarSpec; size?: number; bare?: boolean }) {
  // Primitive subscription: text deltas don't rerender or restart the avatar's motion.
  const serialized = useApp(s => JSON.stringify(agentPresence(s.bots.find(b => b.id === agent.id) ?? agent, s.bots, s.messages[agent.id])));
  const presence = JSON.parse(serialized) as ReturnType<typeof agentPresence>;
  return <><Hint label={presence.label}><span className="inline-flex shrink-0"><AgentActivityAvatar avatar={avatar} presence={presence} seed={agent.id} size={size} bare={bare} /></span></Hint><span className="sr-only">{presence.label}, </span></>;
}
