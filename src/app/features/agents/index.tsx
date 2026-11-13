import { Bot as BotIcon } from 'lucide-react';
import { RUNTIME_INFO, type Bot } from '../../../shared/types';
import { AgentAvatar, Dot, StatePill } from '../../components/identity';
import { ghostButton } from '../../components/controls';
import { Page } from '../../components/Page';
import { PanelEmpty, PanelRow } from '../../components/PanelRow';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { Conversation } from '../conversation';
import { STATE_LABEL, agentState, taskTitle } from '../../state/tasks';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';
import { AgentDetails } from './AgentDetails';
import { NewAgent } from './NewAgent';

/** `agents/new` is the creation form and `agents/<id>/settings` an agent's details. Agent ids are UUIDs, so "new" never collides. */
const NEW = 'new';
const DETAILS = 'settings';

/** With no agent in the route, the first one is shown, so the page is never empty while agents exist. */
const currentId = (route: Route, agents: Bot[]) => route.id ?? agents[0]?.id;
const currentTask = (agent: Bot) => agent.sessions?.find(s => s.id === agent.activeSessionId);

function AgentsPanel() {
  const agents = useApp(s => s.bots);
  const route = useRoute();
  const query = useQuery();
  if (!agents.length) return <PanelEmpty>No agents yet.</PanelEmpty>;
  const shown = agents.filter(a => a.name.toLowerCase().includes(query));
  if (!shown.length) return <PanelEmpty>No agent matches that search.</PanelEmpty>;
  const selected = currentId(route, agents);
  return <>{shown.map(agent => {
    const state = agentState(agent);
    const task = currentTask(agent);
    return (
      <PanelRow key={agent.id} active={agent.id === selected} onClick={() => navigate({ feature: 'agents', id: agent.id })} className="min-h-14 gap-3">
        <AgentAvatar avatar={agent.avatar} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{agent.name}</span>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-normal text-muted-foreground"><Dot state={state} className="size-1.5" />{STATE_LABEL[state]}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">{task ? taskTitle(task) : agent.label || 'No task yet'}</span>
        </span>
      </PanelRow>
    );
  })}</>;
}

function AgentsPage({ route }: { route: Route }) {
  const agents = useApp(s => s.bots);
  const projects = useApp(s => s.projects);
  if (route.id === NEW) return <NewAgent />;
  const agent = agents.find(a => a.id === currentId(route, agents));
  if (!agent) return <Page title="Agents"><p className="text-muted-foreground">{route.id ? 'This agent isn’t in Relay any more.' : 'No agents yet.'}</p></Page>;
  if (route.sub === DETAILS) return <AgentDetails agent={agent} />;
  const task = currentTask(agent);
  const project = projects.find(p => p.id === (task?.projectId ?? task?.trustedProjectId));
  const model = `${RUNTIME_INFO[agent.runtime].title}${agent.model ? ` · ${agent.model}` : ''}`;
  return (
    <Page title={agent.name} leading={<AgentAvatar avatar={agent.avatar} />} flush
      actions={<>
        <StatePill state={agentState(agent)} />
        <button type="button" className={cn(ghostButton, 'h-7.5')} onClick={() => navigate({ feature: 'agents', id: agent.id, sub: DETAILS })}>Details</button>
      </>}
      subtitle={[task ? taskTitle(task) : agent.label, project?.name, model].filter(Boolean).join(' · ')}>
      <Conversation agent={agent} />
    </Page>
  );
}

export const agents: Feature = { id: 'agents', title: 'Agents', icon: BotIcon, Panel: AgentsPanel, Page: AgentsPage,
  create: { label: 'New agent', route: { feature: 'agents', id: 'new' } } };
