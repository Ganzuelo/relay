import { Button } from '../../components/ui/button';
import { Bot as BotIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { activityOrder, sortSidebarAgents } from '../../../shared/sidebarOrder';
import type { Bot } from '../../../shared/types';
import { LiveAgentAvatar } from '../../components/LiveAgentAvatar';
import { ghostButton } from '../../components/controls';
import { Page } from '../../components/Page';
import { Sheet, SheetTrigger } from '../../components/ui/sheet';
import { PanelEmpty } from '../../components/PanelRow';
import { cn } from '../../lib/cn';
import { createStore, useApp } from '../../state/store';
import { Conversation } from '../conversation';
import { relay } from '../../bridge';
import { errorText } from '../conversation/errors';
import { navigate, useKeptUnread, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';
import { AgentDetails } from './AgentDetails';
import { NewAgent } from './NewAgent';
import { AgentRow } from './AgentRow';

/** `agents/new` is the creation form and `agents/<id>/settings` an agent's details. Agent ids are UUIDs, so "new" never collides. */
const DETAILS = 'settings';

/** With no agent in the route, the first one is shown, so the page is never empty while agents exist. */
const currentId = (route: Route, agents: Bot[]) => route.id ?? agents[0]?.id;

function AgentsPanel() {
  const agents = useApp(s => s.bots);
  const pins = useApp(s => s.settings.pinnedAgentIds);
  const [heldActivity, setHeldActivity] = useState<Map<string, number> | null>(null);
  const route = useRoute();
  const query = useQuery();
  if (!agents.length) return <PanelEmpty>No agents yet.</PanelEmpty>;
  const shown = sortSidebarAgents(agents, pins, heldActivity).filter(a => a.name.toLowerCase().includes(query));
  if (!shown.length) return <PanelEmpty>No agent matches that search.</PanelEmpty>;
  const selected = currentId(route, agents);
  return <>{shown.map(agent => <AgentRow key={agent.id} agent={agent} active={agent.id === selected} pinned={pins?.includes(agent.id) ?? false}
    onMenuOpenChange={open => setHeldActivity(open ? activityOrder(agents) : null)} />)}</>;
}

// New agent is a modal over whatever agent page is showing, so it is window state, not a route.
const newAgent = createStore(false);

function AgentsPage({ route }: { route: Route }) {
  const creating = newAgent.use(open => open);
  return <><AgentsContent route={route} />{creating && <NewAgent onClose={() => newAgent.set(false)} />}</>;
}

function AgentsContent({ route }: { route: Route }) {
  const agents = useApp(s => s.bots);
  const agent = agents.find(a => a.id === currentId(route, agents));
  const keptUnread = useKeptUnread();
  const [readError, setReadError] = useState('');
  useEffect(() => {
    setReadError('');
    if (agent?.unread && keptUnread !== agent.id) void relay().markRead(agent.id).catch(e => setReadError(errorText(e)));
  }, [agent?.id, agent?.unread, keptUnread]);
  if (!agent) return <Page title="Agents"><p className="text-muted-foreground">{route.id ? 'This agent isn’t in Relay any more.' : 'No agents yet.'}</p></Page>;
  const title = agent.label.trim() || agent.role?.title.trim();
  return (
    <Sheet open={route.sub === DETAILS} onOpenChange={open => navigate({ feature: 'agents', id: agent.id, ...(open ? { sub: DETAILS } : {}) })}>
      <Page title={agent.name} leading={<LiveAgentAvatar agent={agent} size={40} bare />} flush
        actions={
          <SheetTrigger asChild><Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')}>Details</Button></SheetTrigger>
        }
        subtitle={title}>
        {readError && <p role="alert" className="px-6 text-sm text-danger">{readError}</p>}
        <Conversation agent={agent} />
      </Page>
      <AgentDetails agent={agent} />
    </Sheet>
  );
}

export const agents: Feature = { id: 'agents', title: 'Agents', icon: BotIcon, Panel: AgentsPanel, Page: AgentsPage,
  create: { label: 'New agent', run: () => newAgent.set(true) } };
