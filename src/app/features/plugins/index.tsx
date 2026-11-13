// Plugins are what the old app calls Extensions: connected MCP servers. Skills can join this section later.
// The route's `id` is the filter ('on' or 'off'); absent means all.
import { Plug } from 'lucide-react';
import type { McpConnection } from '../../../shared/types';
import { relay } from '../../bridge';
import { Switch } from '../../components/controls';
import { Page, Pending } from '../../components/Page';
import { FilterRow } from '../../components/PanelRow';
import { useApp } from '../../state/store';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';

const KIND: Record<McpConnection['transport'], string> = { http: 'Remote server', stdio: 'Local command', ssh: 'Over SSH' };

function describe(c: McpConnection): string {
  const tools = `${c.tools.length} ${c.tools.length === 1 ? 'tool' : 'tools'}`;
  if (!c.enabled || c.status === 'disabled') return 'Turned off. Agents cannot use it.';
  if (c.status === 'connected') return `Connected · ${tools}`;
  if (c.status === 'error') return c.detail || 'Connection problem.';
  if (c.status === 'connecting') return 'Connecting…';
  return 'Not checked yet.';
}

function PluginsPanel() {
  const plugins = useApp(s => s.mcpConnections);
  const filter = useRoute().id;
  const on = plugins.filter(c => c.enabled).length;
  return (
    <>
      <FilterRow label="All plugins" count={plugins.length} active={filter !== 'on' && filter !== 'off'} onClick={() => navigate({ feature: 'plugins' })} />
      <FilterRow label="Enabled" count={on} active={filter === 'on'} onClick={() => navigate({ feature: 'plugins', id: 'on' })} />
      <FilterRow label="Disabled" count={plugins.length - on} active={filter === 'off'} onClick={() => navigate({ feature: 'plugins', id: 'off' })} />
    </>
  );
}

function PluginsPage({ route }: { route: Route }) {
  const plugins = useApp(s => s.mcpConnections);
  const query = useQuery();
  if (route.id === 'new') return <Page title="Add a plugin"><Pending what="Connecting a plugin here" milestone={6} /></Page>;
  const shown = plugins.filter(c => (route.id === 'on' ? c.enabled : route.id === 'off' ? !c.enabled : true) && c.name.toLowerCase().includes(query));
  // Saving without credentials keeps the ones already stored, as Project settings does.
  const setEnabled = (c: McpConnection, enabled: boolean) => { void relay().saveMcpConnection({ ...c, enabled }, c.id); };
  return (
    <Page title="Plugins">
      {shown.length === 0 ? <p className="text-muted-foreground">{plugins.length ? 'No plugin matches.' : 'No plugins connected yet.'}</p> : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {shown.map(c => (
            <div key={c.id} className="flex flex-col gap-2.5 rounded-md border bg-card p-4">
              <div className="flex items-center gap-2.5">
                <div aria-hidden className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-sm font-semibold">{c.name.trim()[0]?.toUpperCase() ?? '?'}</div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{c.name}</div>
                  <div className="text-xs text-muted-foreground">{KIND[c.transport]}</div>
                </div>
                <Switch on={c.enabled} label={`Enable ${c.name}`} onChange={next => setEnabled(c, next)} />
              </div>
              <p className="text-[13px] leading-normal text-muted-foreground">{describe(c)}</p>
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}

export const plugins: Feature = { id: 'plugins', title: 'Plugins', icon: Plug, Panel: PluginsPanel, Page: PluginsPage,
  create: { label: 'Add a plugin', route: { feature: 'plugins', id: 'new' } } };
