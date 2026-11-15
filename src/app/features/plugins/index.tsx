// Plugins are what the old app calls Extensions: connected MCP servers. Skills can join this section later.
// The route's `id` is the filter ('on' or 'off'), 'new' (Add, with a preset id in `sub`), 'custom', or one
// plugin's id for its detail page; absent means all.
import { useMemo, useState } from 'react';
import { MoreVertical, Play, Plug, Plus, Search, Settings2, Trash2 } from 'lucide-react';
import type { McpConnection } from '../../../shared/types';
import { MCP_PRESETS } from '../../../shared/mcpPresets';
import { relay } from '../../bridge';
import { pluginConnections } from '../../lib/plugins';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../components/ui/dropdown-menu';
import { Page } from '../../components/Page';
import { FilterRow } from '../../components/PanelRow';
import { useApp } from '../../state/store';
import { navigate, setQuery, useQuery, useRawQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';
import { CustomNew, PluginDetail, PresetMark, PresetNew, presetFor } from './detail';
import { errorText } from '../conversation/errors';
import { hasRelayTools, isBusy, useConnections } from '../agents/runtime';
import type { PluginMarketplace } from '../../../shared/pluginMarketplaces';
import { MarketplaceButton, MarketplaceModal, MarketplaceSources } from './Marketplaces';
import { PluginBreadcrumb } from './PluginBreadcrumb';

/** Keep list summaries to six words, even when a service supplies longer copy. */
const briefSummary = (description: string) => {
  const words = description.trim().split(/\s+/);
  return words.length > 6 ? `${words.slice(0, 6).join(' ')}...` : words.join(' ');
};

const pluginSummary = (connection: McpConnection) => briefSummary(
  presetFor(connection.presetId)?.description
  || connection.tools.find(tool => tool.description?.trim())?.description
  || (connection.transport === 'ssh' ? 'Run commands on your server' : 'Connect agents to your custom tools'),
);

/** A remote project's backing SSH connection is not a plugin; it is managed from that project. */
function usePlugins(): McpConnection[] {
  const connections = useApp(s => s.mcpConnections);
  const projects = useApp(s => s.projects);
  return useMemo(() => pluginConnections(connections, projects), [connections, projects]);
}

function PluginsPanel() {
  const plugins = usePlugins();
  const filter = useRoute().id;
  const on = plugins.filter(c => c.enabled).length;
  const installedPresetCount = new Set(plugins.filter(c => presetFor(c.presetId)).map(c => c.presetId)).size;
  const total = MCP_PRESETS.length + plugins.length - installedPresetCount;
  return (
    <>
      <FilterRow label="All plugins" count={total} active={filter !== 'on' && filter !== 'off'} onClick={() => navigate({ feature: 'plugins' })} />
      <FilterRow label="Enabled" count={on} active={filter === 'on'} onClick={() => navigate({ feature: 'plugins', id: 'on' })} />
      <FilterRow label="Disabled" count={plugins.length - on} active={filter === 'off'} onClick={() => navigate({ feature: 'plugins', id: 'off' })} />
    </>
  );
}

function PluginSearch() {
  const query = useRawQuery();
  return <div className="relative mb-6 max-w-96">
    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    <Input type="search" aria-label="Search plugins" placeholder="Search plugins…" value={query} onChange={event => setQuery(event.target.value)} className="pl-9" />
  </div>;
}

function PluginsPage({ route }: { route: Route }) {
  const plugins = usePlugins();
  const query = useQuery();
  const [marketplace, setMarketplace] = useState<PluginMarketplace | 'new' | null>(null);
  const marketplaceModal = marketplace && <MarketplaceModal marketplace={marketplace === 'new' ? undefined : marketplace} onClose={() => setMarketplace(null)} />;
  if (route.id === 'new' && route.sub) {
    const preset = presetFor(route.sub);
    if (preset) return <PresetNew key={preset.id} preset={preset} />;
  }
  if (!route.id || route.id === 'new') return <><AddPage title={route.id === 'new' ? 'Add a plugin' : 'Plugins'} plugins={plugins} query={query} onAddMarketplace={() => setMarketplace('new')} onEditMarketplace={setMarketplace} />{marketplaceModal}</>;
  if (route.id === 'custom') return <CustomNew />;
  const detail = route.id && route.id !== 'on' && route.id !== 'off' ? plugins.find(c => c.id === route.id) : undefined;
  if (detail) return route.sub === 'try' ? <TryPlugin key={detail.id} connection={detail} /> : <PluginDetail key={detail.id} connection={detail} />;
  if (route.id && route.id !== 'on' && route.id !== 'off') return <Page title="Plugins"><p className="text-muted-foreground">This plugin isn't in Relay any more.</p></Page>;
  const shown = plugins.filter(c => (route.id === 'on' ? c.enabled : route.id === 'off' ? !c.enabled : true)
    && `${c.name} ${presetFor(c.presetId)?.description ?? ''} ${pluginSummary(c)} ${c.tools.map(tool => tool.description ?? '').join(' ')}`.toLowerCase().includes(query));
  return (
    <Page title="Plugins" breadcrumb={<PluginBreadcrumb />} actions={<MarketplaceButton onClick={() => setMarketplace('new')} />}>
      <div className="mx-auto w-full max-w-5xl" data-plugin-content="catalog">
      <PluginSearch />
      {shown.length === 0 ? <p className="text-muted-foreground">{plugins.length ? 'No plugin matches.' : 'No plugins connected yet. Add one to connect a service.'}</p> : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-8 gap-y-5">
          {shown.map(c => (
            <div key={c.id} className="flex flex-col gap-2.5 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
              <div className="flex items-center gap-2.5">
                <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2.5 whitespace-normal p-0 text-left hover:bg-transparent" aria-label={`Open ${c.name}`} onClick={() => navigate({ feature: 'plugins', id: c.id })}>
                  <PresetMark preset={presetFor(c.presetId)} name={c.name} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{c.name}</span>
                    <span className="block truncate text-xs font-normal text-muted-foreground">{pluginSummary(c)}</span>
                  </span>
                </Button>
                <PluginActions connection={c} />
              </div>
            </div>
          ))}
        </div>
      )}
      <MarketplaceSources onEdit={setMarketplace} />
      </div>
      {marketplaceModal}
    </Page>
  );
}

/** The catalog keeps installed services in place, replacing their plus with actions. */
function AddPage({ title, plugins, query, onAddMarketplace, onEditMarketplace }: { title: string; plugins: McpConnection[]; query: string; onAddMarketplace(): void; onEditMarketplace(source: PluginMarketplace): void }) {
  const suggested = MCP_PRESETS.filter(p => !query || `${p.name} ${p.description} ${plugins.filter(c => c.presetId === p.id).map(c => c.name).join(' ')}`.toLowerCase().includes(query));
  // Keep custom connections and additional installations of the same preset visible in both entry points.
  const extra = plugins.filter(c => (!presetFor(c.presetId) || plugins.find(first => first.presetId === c.presetId)?.id !== c.id)
    && `${c.name} ${pluginSummary(c)} ${c.tools.map(tool => tool.description ?? '').join(' ')}`.toLowerCase().includes(query));
  return (
    <Page title={title} breadcrumb={<PluginBreadcrumb current={title === 'Plugins' ? undefined : title} />} actions={<MarketplaceButton onClick={onAddMarketplace} />}>
      <div className="mx-auto w-full max-w-5xl" data-plugin-content="catalog">
      <PluginSearch />
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">Plugin catalog</h2>
          {suggested.length === 0 && extra.length === 0 && <p role="status" className="text-[13px] text-muted-foreground">No plugin matches.</p>}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-8 gap-y-5">
            {suggested.map(p => {
              const installed = plugins.find(c => c.presetId === p.id);
              return <div key={p.id} className="flex items-start gap-2.5 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
                <Button variant="ghost" className="h-auto min-w-0 flex-1 items-start justify-start gap-2.5 whitespace-normal p-0 text-left hover:bg-transparent" aria-label={`${installed ? 'Open' : 'Set up'} ${installed?.name ?? p.name}`} onClick={() => navigate(installed ? { feature: 'plugins', id: installed.id } : { feature: 'plugins', id: 'new', sub: p.id })}>
                  <PresetMark preset={p} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{installed?.name ?? p.name}</span>
                    <span className="mt-1 block truncate text-xs font-normal leading-relaxed text-muted-foreground">{briefSummary(p.description)}</span>
                  </span>
                </Button>
                {installed ? <PluginActions connection={installed} /> : <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label={`Add ${p.name}`} title={`Add ${p.name}`} onClick={() => navigate({ feature: 'plugins', id: 'new', sub: p.id })}>
                  <Plus aria-hidden className="size-4" />
                </Button>}
              </div>;
            })}
          </div>
        </section>
        {extra.length > 0 && <section className="flex flex-col gap-3" aria-label="Installed connections">
          <h2 className="text-sm font-semibold">Installed connections</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-8 gap-y-5">
            {extra.map(connection => <div key={connection.id} className="flex items-center gap-2.5 rounded-sm p-3 transition-colors hover:bg-accent focus-within:bg-accent">
              <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2.5 whitespace-normal p-0 text-left hover:bg-transparent" aria-label={`Open ${connection.name}`} onClick={() => navigate({ feature: 'plugins', id: connection.id })}>
                <PresetMark preset={presetFor(connection.presetId)} name={connection.name} size={36} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{connection.name}</span><span className="block truncate text-xs font-normal text-muted-foreground">{pluginSummary(connection)}</span></span>
              </Button>
              <PluginActions connection={connection} />
            </div>)}
          </div>
        </section>}
        {'custom connection connect agents to your custom tools'.includes(query) && <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">Your own</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-8 gap-y-5">
            <Button variant="ghost" className="h-auto justify-start gap-2.5 whitespace-normal rounded-sm p-3 text-left hover:bg-accent" onClick={() => navigate({ feature: 'plugins', id: 'custom' })}>
              <PresetMark size={36} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">Custom connection</span>
                <span className="block truncate text-xs font-normal text-muted-foreground">Connect agents to your custom tools</span>
              </span>
              <Plus aria-hidden className="size-4 shrink-0" />
            </Button>
          </div>
        </section>}
      </div>
      <MarketplaceSources onEdit={onEditMarketplace} />
      </div>
    </Page>
  );
}

function PluginActions({ connection }: { connection: McpConnection }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const uninstall = async () => {
    setBusy(true); setError('');
    try { await relay().removeMcpConnection(connection.id); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <div className="shrink-0">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label={`Actions for ${connection.name}`} disabled={busy}>
          <MoreVertical aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => navigate({ feature: 'plugins', id: connection.id, sub: 'try' })}><Play aria-hidden />Try Now</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate({ feature: 'plugins', id: connection.id })}><Settings2 aria-hidden />Manage</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => void uninstall()}><Trash2 aria-hidden />Uninstall</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {error && <p role="alert" className="max-w-48 text-xs text-danger">{error}</p>}
  </div>;
}

/** Choose a compatible agent explicitly before granting it plugin access. */
function TryPlugin({ connection }: { connection: McpConnection }) {
  const bots = useApp(s => s.bots);
  const runtimes = useConnections();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const agents = bots.filter(bot => hasRelayTools(runtimes, bot.runtime));
  const ready = connection.enabled && (connection.auth !== 'oauth' || connection.signedIn);
  const open = async (agentId: string) => {
    setPending(agentId); setError('');
    try {
      const agent = agents.find(a => a.id === agentId)!;
      if (!agent.mcpConnectionIds?.includes(connection.id)) await relay().setAgentMcpConnection(agent.id, connection.id, true);
      navigate({ feature: 'agents', id: agent.id });
    } catch (e) { setError(errorText(e)); }
    finally { setPending(''); }
  };
  return <Page title={`Try ${connection.name}`} breadcrumb={<PluginBreadcrumb current={`Try ${connection.name}`} />} actions={<Button variant="ghost" onClick={() => navigate({ feature: 'plugins', id: connection.id })}>Manage</Button>}>
    <div className="mx-auto flex w-full max-w-180 flex-col gap-4" data-plugin-content="detail">
      <p className="text-sm text-muted-foreground">Choose an agent to open its conversation with {connection.name} available. Choosing an agent gives it access to this plugin. Tool calls follow its approval settings.</p>
      {!ready && <p role="status" className="text-sm text-muted-foreground">Enable this plugin and sign in from Manage before trying it.</p>}
      {!agents.length && <p className="text-sm text-muted-foreground">Create an agent with a runtime that supports plugins to try this service.</p>}
      {agents.map(agent => <div key={agent.id} className="flex items-center justify-between gap-3 py-2">
        <span className="text-sm">{agent.name}</span>
        <Button variant="outline" disabled={!ready || !!pending || isBusy(agent)} onClick={() => void open(agent.id)}>{pending === agent.id ? 'Opening…' : isBusy(agent) ? 'Agent busy' : 'Open conversation'}</Button>
      </div>)}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  </Page>;
}

export const plugins: Feature = { id: 'plugins', title: 'Plugins', icon: Plug, Panel: PluginsPanel, Page: PluginsPage,
  create: { label: 'Add a plugin', route: { feature: 'plugins', id: 'new' } } };
