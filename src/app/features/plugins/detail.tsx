// One plugin's page: guided setup for a suggested service, or the custom connection form, plus live status,
// the tool list and per-agent access. Credentials are never shown back; blank keeps saved ones.
import { useState, type ReactNode } from 'react';
import { ArrowUpRight, Lock, Plug, Server, Terminal, Trash2 } from 'lucide-react';
import type { McpConnection, McpConnectionInput, McpCredentials } from '../../../shared/types';
import { MCP_PRESETS, type McpPreset } from '../../../shared/mcpPresets';
import { relay } from '../../bridge';
import { Card, Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { Checkbox } from '../../components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { hasRelayTools, isBusy, useConnections } from '../agents/runtime';
import { SshServerFields, type SshServer } from '../projects/ssh';
import { PluginBreadcrumb } from './PluginBreadcrumb';

const logos = import.meta.glob('../../assets/connectors/*.{svg,png}', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const FULL_BLEED = new Set(['context7', 'intercom', 'stripe', 'zapier']);

export const presetFor = (id: string | null | undefined) => MCP_PRESETS.find(p => p.id === id);

/** The service's bundled logo, or a monogram tile in the preset's colours when there's no logo file. */
export function PresetMark({ preset, name, size = 40 }: { preset?: McpPreset; name?: string; size?: number }) {
  const url = preset ? logos[`../../assets/connectors/${preset.id}.svg`] ?? logos[`../../assets/connectors/${preset.id}.png`] : undefined;
  if (preset && url) {
    const full = FULL_BLEED.has(preset.id);
    return <span aria-hidden className="grid shrink-0 place-items-center overflow-hidden rounded-md bg-muted dark:bg-white" style={{ width: size, height: size, padding: full ? 0 : size * 0.18 }}><img src={url} alt="" draggable={false} className="max-h-full max-w-full" /></span>;
  }
  if (preset) return <span aria-hidden className="grid shrink-0 place-items-center rounded-md text-sm font-semibold" style={{ width: size, height: size, background: preset.mark.bg, color: preset.mark.fg }}>{preset.mark.text}</span>;
  return <span aria-hidden className="grid shrink-0 place-items-center rounded-md bg-muted" style={{ width: size, height: size }}><Plug className="size-4" /></span>;
}

export function statusText(c: McpConnection): string {
  if (c.status === 'connected') return `Connected · ${c.tools.length} ${c.tools.length === 1 ? 'tool' : 'tools'}`;
  if (c.auth === 'oauth' && !c.signedIn && c.status !== 'connecting') return 'Not signed in';
  if (c.status === 'untested') return c.auth === 'oauth' ? 'Signed in · reconnects on use' : c.hasCredentials ? 'Token saved · reconnects on use' : 'Not tested';
  if (c.status === 'connecting') return 'Connecting…';
  if (c.status === 'disabled' || !c.enabled) return 'Turned off. Agents cannot use it.';
  return c.detail || 'Needs attention';
}

type Perform = (action: () => Promise<void>) => Promise<void>;

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Page title={title} breadcrumb={<PluginBreadcrumb current={title} />}>
      <div className="mx-auto flex w-full max-w-180 flex-col gap-6" data-plugin-content="detail">{children}</div>
    </Page>
  );
}

export function PluginDetail({ connection }: { connection: McpConnection }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform: Perform = async action => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const preset = presetFor(connection.presetId);
  return (
    <Shell title={connection.name}>
      {preset
        ? <PresetSetup preset={preset} connection={connection} busy={busy} perform={perform} onSaved={id => navigate({ feature: 'plugins', id })} />
        : <CustomServer connection={connection} busy={busy} perform={perform} onSaved={id => navigate({ feature: 'plugins', id })} />}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <AgentAccess connection={connection} busy={busy} perform={perform} />
      <Tools connection={connection} />
    </Shell>
  );
}

export function PresetNew({ preset }: { preset: McpPreset }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform: Perform = async action => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  return (
    <Shell title={preset.name}>
      <PresetSetup preset={preset} busy={busy} perform={perform} onSaved={id => navigate({ feature: 'plugins', id })} />
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </Shell>
  );
}

export function CustomNew() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const perform: Perform = async action => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  return (
    <Shell title="Add connection">
      <CustomServer busy={busy} perform={perform} onSaved={id => navigate({ feature: 'plugins', id })} />
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </Shell>
  );
}

/** Sign-in state and actions for an OAuth connection. Sign-in waits for the browser, so it runs outside `busy`. */
function OAuthControls({ connection, name, busy, perform }: { connection: McpConnection; name: string; busy: boolean; perform: Perform }) {
  const waiting = connection.status === 'connecting' && !connection.signedIn;
  if (waiting) return (
    <div className="flex items-center gap-2">
      <span className="text-[13px] text-muted-foreground">Finish signing in in your browser…</span>
      <Button type="button" className={ghostButton} onClick={() => void relay().cancelMcpSignIn(connection.id)}>Cancel</Button>
    </div>
  );
  if (connection.signedIn) return (
    <div className="flex items-center gap-2">
      <span className="text-[13px] font-medium">Signed in</span>
      <Button type="button" className={ghostButton} disabled={busy} onClick={() => void perform(() => relay().testMcpConnection(connection.id))}>Test</Button>
      <Button type="button" className={ghostButton} disabled={busy} onClick={() => void perform(() => relay().signOutMcpConnection(connection.id))}>Sign out</Button>
    </div>
  );
  return <Button type="button" className={solidButton} disabled={busy || !connection.enabled} onClick={() => void perform(() => relay().signInMcpConnection(connection.id))}>Sign in with {name}</Button>;
}

interface FormProps { connection?: McpConnection; busy: boolean; perform: Perform; onSaved(id: string): void }

function PresetSetup({ preset, connection, busy, perform, onSaved }: FormProps & { preset: McpPreset }) {
  const [token, setToken] = useState('');
  const input = (): McpConnectionInput => ({ name: preset.name, transport: preset.transport, url: preset.url, command: preset.command, args: preset.args,
    enabled: true, auth: preset.auth === 'oauth' ? 'oauth' : preset.transport === 'http' ? 'headers' : undefined, presetId: preset.id });
  const credentials = (): McpCredentials | null | undefined => {
    if (preset.auth !== 'token') return undefined;
    if (!token.trim()) return connection ? undefined : null;
    const secret = { [preset.token!.header]: (preset.token!.prefix ?? '') + token.trim() };
    return preset.transport === 'stdio' ? { headers: {}, env: secret } : { headers: secret, env: {} };
  };
  const connect = () => perform(async () => {
    if (preset.auth === 'token' && !preset.token!.optional && !token.trim() && !connection?.hasCredentials) throw new Error(`Paste your ${preset.token!.label.toLowerCase()} first.`);
    const saved = await relay().saveMcpConnection(input(), connection?.id, credentials());
    setToken(''); onSaved(saved.id);
    if (preset.auth === 'oauth') await relay().signInMcpConnection(saved.id);
    else await relay().testMcpConnection(saved.id);
  });
  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <PresetMark preset={preset} size={48} />
        <div className="min-w-40 flex-1">
          <h2 className="text-[15px] font-semibold leading-tight">{preset.name}</h2>
          <p className="text-xs text-muted-foreground">{preset.description}</p>
        </div>
        {connection?.auth === 'oauth'
          ? <OAuthControls connection={connection} name={preset.name} busy={busy} perform={perform} />
          : <Button type="button" className={solidButton} disabled={busy || connection?.status === 'connecting'} onClick={() => void connect()}>{busy ? 'Working…' : preset.auth === 'oauth' ? `Sign in with ${preset.name}` : !connection ? 'Connect' : preset.auth === 'token' ? 'Save and test' : 'Test connection'}</Button>}
        <a className={ghostButton} href={preset.docsUrl} target="_blank" rel="noreferrer" aria-label={`${preset.name} service docs`} title="Service docs"><ArrowUpRight aria-hidden className="size-4" /></a>
      </div>
      <PluginInformation preset={preset} connection={connection} />
      <section aria-label="Connection" className="flex flex-col gap-4 border-t pt-6">
      <h3 className="text-sm font-semibold">Connection</h3>
      <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
        {preset.transport === 'stdio' ? <Terminal aria-hidden className="mt-0.5 size-4 shrink-0" /> : <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />}
        <span>{preset.setupHint ?? (preset.auth === 'oauth' ? `Sign in with your ${preset.name} account in your browser. Relay keeps the session encrypted on this computer and never shows it to agents.`
          : preset.auth === 'token' ? `Connects with a ${preset.token!.label.toLowerCase()}. It stays encrypted on this computer and is never shown to agents.`
          : preset.transport === 'stdio' ? 'Runs locally on this computer through npx. No account needed; the first connection downloads the server.'
          : 'Public service. No account needed.')}</span>
      </p>
      {connection && <StatusLine connection={connection} />}
      {preset.auth === 'token' && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="preset-token" className="text-[13px] font-medium">{preset.token!.label}{preset.token!.optional && ' (optional)'}</label>
          <Input id="preset-token" className={textField} type="password" autoComplete="off" spellCheck={false} value={token} onChange={e => setToken(e.target.value)}
            placeholder={connection?.hasCredentials ? 'Saved securely. Paste a new one to replace it.' : ''} />
          <p className="text-xs text-muted-foreground">{preset.token!.help}</p>
        </div>
      )}
      {connection && (
        <div>
          <Button type="button" variant="ghost" className="text-danger hover:text-danger" disabled={busy} onClick={() => void perform(async () => { await relay().removeMcpConnection(connection.id); navigate({ feature: 'plugins' }); })}>
            <Trash2 aria-hidden className="size-3.5" /> Remove plugin
          </Button>
        </div>
      )}
      </section>
    </>
  );
}

/** Editorial information is available before installation; custom capabilities come from discovery. */
function PluginInformation({ preset, connection }: { preset?: McpPreset; connection?: McpConnection }) {
  const info = preset?.details;
  const capabilities = info?.capabilities ?? connection?.tools.map(tool => tool.description?.trim() || tool.name) ?? [];
  const summary = info?.summary ?? (connection?.transport === 'ssh'
    ? `Use ${connection.name} to let your agents run approved commands on your server.`
    : `Connect your agents to ${connection?.name ?? 'this service'} to use the tools provided by its server.`);
  return <div className="flex flex-col gap-6" data-plugin-information>
    <p aria-label="Plugin summary" className="max-w-prose text-sm leading-relaxed text-muted-foreground">{summary}</p>
    <section aria-label="Capabilities" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Capabilities</h3>
      {capabilities.length ? <ul className="list-disc space-y-2 pl-5 text-[13px] leading-relaxed text-muted-foreground">
        {capabilities.map((capability, index) => <li key={index}>{capability}</li>)}
      </ul> : <p className="text-[13px] text-muted-foreground">Connect and test this plugin to discover its capabilities.</p>}
      {preset && <p className="text-xs leading-relaxed text-muted-foreground">Available capabilities depend on your account, permissions, and the tools enabled by the service.</p>}
    </section>
    {!!info?.skills?.length && <section aria-label="Skills" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Skills</h3>
      <dl className="space-y-3">
        {info.skills.map(skill => <div key={skill.name}>
          <dt className="text-[13px] font-medium">{skill.name}</dt>
          <dd className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{skill.description}</dd>
        </div>)}
      </dl>
    </section>}
    <section aria-label="Developer information" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Developer information</h3>
      {info ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-[13px]">
        <dt className="text-muted-foreground">Developer</dt>
        <dd>{info.developer.name}</dd>
        <dt className="text-muted-foreground">Website</dt>
        <dd><a className="break-all underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring" href={info.developer.url} target="_blank" rel="noreferrer">{new URL(info.developer.url).hostname.replace(/^www\./, '')}</a></dd>
        {preset && <><dt className="text-muted-foreground">Documentation</dt><dd><a className="underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring" href={preset.docsUrl} target="_blank" rel="noreferrer">Service documentation</a></dd></>}
        {info.developer.privacyUrl && <><dt className="text-muted-foreground">Privacy policy</dt><dd><a className="underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring" href={info.developer.privacyUrl} target="_blank" rel="noreferrer">Privacy policy</a></dd></>}
      </dl> : <p className="text-[13px] text-muted-foreground">Developer information has not been supplied for this custom connection.</p>}
    </section>
    <section aria-label="Third-party service" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">{preset?.transport === 'stdio' ? 'Third-party software' : 'Third-party service'}</h3>
      <p className="text-[13px] text-muted-foreground">{info && preset?.transport === 'stdio'
        ? `${preset.name} is a program from ${info.developer.name} that runs on this computer. Relay starts it but does not make or review it. Anything it sends to an online service is handled under that service's terms and privacy policy.`
        : info && preset
        ? `${preset.name} is run by ${info.developer.name}, not by Relay. What your agents send to it is handled under ${info.developer.name}'s terms and privacy policy. Relay does not review or control what the service does with it.`
        : 'This connection goes to a server you added. Relay does not run it or review it. What your agents send to it is handled by whoever operates that server.'}</p>
    </section>
  </div>;
}

function StatusLine({ connection }: { connection: McpConnection }) {
  return <p className={cn('text-[13px]', connection.status === 'error' ? 'text-danger' : 'text-muted-foreground')}>{statusText(connection)}{connection.status === 'error' && connection.detail && connection.detail !== statusText(connection) ? ` · ${connection.detail}` : ''}</p>;
}

function CustomServer({ connection, busy, perform, onSaved }: FormProps) {
  const [draft, setDraft] = useState<McpConnectionInput>(() => connection ?? { name: '', transport: 'http', url: '', enabled: true, auth: 'headers' });
  const [args, setArgs] = useState(JSON.stringify(connection?.args ?? []));
  const [credentials, setCredentials] = useState('');
  const [replaceCredentials, setReplaceCredentials] = useState(false);
  const oauth = draft.transport === 'http' && draft.auth === 'oauth';
  const set = (patch: Partial<McpConnectionInput>) => setDraft(d => ({ ...d, ...patch }));

  const save = async (test: boolean) => {
    const values = draft.transport === 'stdio' ? JSON.parse(args) : undefined;
    if (values && (!Array.isArray(values) || !values.every(x => typeof x === 'string'))) throw new Error('Arguments must be a JSON array of strings.');
    let secret: McpCredentials | null | undefined;
    if (!oauth && (replaceCredentials || credentials.trim())) {
      const parsed = credentials.trim() ? JSON.parse(credentials) : {};
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !Object.values(parsed).every(v => typeof v === 'string')) throw new Error('Credentials must be a JSON object of string values.');
      secret = Object.keys(parsed).length ? { headers: draft.transport === 'http' ? parsed : {}, env: draft.transport === 'stdio' ? parsed : {} } : null;
    }
    const saved = await relay().saveMcpConnection({ ...draft, args: values }, connection?.id, secret);
    setCredentials(''); setReplaceCredentials(false); onSaved(saved.id);
    if (test) { if (oauth && !saved.signedIn) await relay().signInMcpConnection(saved.id); else await relay().testMcpConnection(saved.id); }
  };
  // Settings that change the server or auth mode end the saved OAuth session, so sign-in state only applies to the saved form.
  const unchanged = !!connection && connection.url === draft.url && connection.auth === draft.auth && connection.transport === draft.transport;

  return (
    <>
      <div className="flex items-start gap-3">
        <PresetMark size={48} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-tight">{connection ? connection.name : 'Custom plugin'}</h2>
          <p className="text-xs text-muted-foreground">{draft.transport === 'ssh' ? 'SSH server' : 'Use the connection details supplied by the service.'}</p>
        </div>
      </div>
      {connection && <PluginInformation connection={connection} />}
      <h3 className="border-t pt-6 text-sm font-semibold">Connection</h3>
      {connection && <StatusLine connection={connection} />}
      <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); void perform(() => save(false)); }}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cs-name" className="text-[13px] font-medium">Name</label>
          <Input id="cs-name" className={textField} required maxLength={80} value={draft.name} disabled={busy} onChange={e => set({ name: e.target.value })} />
        </div>
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] font-medium">Connection type</span>
          <SelectField aria-label="MCP transport" className="w-44" value={draft.transport} disabled={busy}
            options={[{ value: 'http', label: 'Remote HTTP' }, { value: 'stdio', label: 'Local command' }, ...(connection?.transport === 'ssh' ? [{ value: 'ssh', label: 'SSH server' }] : [])]}
            onValueChange={transport => { set({ transport: transport as McpConnectionInput['transport'], auth: transport === 'http' ? 'headers' : undefined }); setCredentials(''); setReplaceCredentials(true); }} />
        </div>
        {draft.transport === 'ssh' ? (
          <>
            <SshServerFields value={draft.ssh ?? { host: '' }} disabled={busy} onChange={ssh => set({ ssh })} />
            <p className="text-xs text-muted-foreground">Save and test connects to the server and runs “true”. Agent commands require approval. Each command starts a new remote shell; cancelling disconnects SSH, but remote processes may continue.</p>
          </>
        ) : draft.transport === 'http' ? (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cs-url" className="text-[13px] font-medium">Server URL</label>
              <Input id="cs-url" className={textField} required placeholder="https://service.example/mcp" value={draft.url ?? ''} disabled={busy} onChange={e => set({ url: e.target.value })} />
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium">Authentication</span>
              <SelectField aria-label="MCP authentication" className="w-44" value={draft.auth ?? 'headers'} disabled={busy}
                options={[{ value: 'headers', label: 'Token or headers' }, { value: 'oauth', label: 'Sign in with browser' }]}
                onValueChange={auth => set({ auth: auth as McpConnectionInput['auth'] })} />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cs-command" className="text-[13px] font-medium">Executable</label>
              <Input id="cs-command" className={textField} required placeholder="npx" value={draft.command ?? ''} disabled={busy} onChange={e => set({ command: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cs-args" className="text-[13px] font-medium">Arguments (JSON array)</label>
              <Textarea id="cs-args" className={cn(textField, 'min-h-16 resize-y font-mono text-xs leading-normal')} value={args} disabled={busy} onChange={e => setArgs(e.target.value)} placeholder={'["-y", "your-mcp-server"]'} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cs-cwd" className="text-[13px] font-medium">Working folder (optional)</label>
              <Input id="cs-cwd" className={textField} value={draft.cwd ?? ''} disabled={busy} onChange={e => set({ cwd: e.target.value })} />
            </div>
            <p className="text-xs text-muted-foreground">Testing or using this connection runs the executable on your computer. Put tokens in Environment variables, not arguments.</p>
          </>
        )}
        {draft.transport === 'ssh' ? null : oauth ? (
          <p className="text-xs text-muted-foreground">Relay opens the service's sign-in page in your browser. The server must support OAuth with dynamic client registration.</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cs-credentials" className="text-[13px] font-medium">{draft.transport === 'http' ? 'Headers' : 'Environment variables'} (JSON object)</label>
              <Textarea id="cs-credentials" className={cn(textField, 'min-h-16 resize-y font-mono text-xs leading-normal')} autoComplete="off" spellCheck={false} value={credentials} disabled={busy} onChange={e => setCredentials(e.target.value)}
                placeholder={connection?.hasCredentials ? 'Saved securely. Leave blank to keep.' : draft.transport === 'http' ? '{"Authorization":"Bearer [REDACTED]"}' : '{"SERVICE_TOKEN":"your-token"}'} />
            </div>
            {connection?.hasCredentials && (
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={replaceCredentials} disabled={busy} onCheckedChange={v => setReplaceCredentials(v)} />
                Replace saved credentials (leave blank to remove)
              </label>
            )}
          </>
        )}
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] font-medium">Enabled</span>
          <Switch on={draft.enabled} label="Enabled" disabled={busy} onChange={enabled => set({ enabled })} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" className={ghostButton} disabled={busy}>Save</Button>
          {!(oauth && unchanged && connection!.signedIn) && (
            <Button type="button" className={solidButton} disabled={busy || !draft.enabled || connection?.status === 'connecting'} onClick={() => void perform(() => save(true))}>
              {busy ? 'Working…' : oauth ? 'Save and sign in' : 'Save and test'}
            </Button>
          )}
          {connection && (
            <Button type="button" variant="ghost" className="text-danger hover:text-danger" aria-label="Remove MCP connection" disabled={busy}
              onClick={() => void perform(async () => { await relay().removeMcpConnection(connection.id); navigate({ feature: 'plugins' }); })}>
              <Trash2 aria-hidden className="size-3.5" /> Remove
            </Button>
          )}
        </div>
      </form>
      {oauth && unchanged && (connection!.signedIn || connection!.status === 'connecting') && <OAuthControls connection={connection!} name={connection!.name} busy={busy} perform={perform} />}
      <p className="flex items-center gap-2 text-xs text-muted-foreground"><Server aria-hidden className="size-3.5 shrink-0" /> Credentials stay encrypted on this computer and are never shown to agents.</p>
    </>
  );
}

/** Which agents may use this plugin, and their always-allowed read-only tools. */
function AgentAccess({ connection, busy, perform }: { connection: McpConnection; busy: boolean; perform: Perform }) {
  const bots = useApp(s => s.bots);
  const connections = useConnections();
  const [pending, setPending] = useState('');
  const toggle = async (botId: string, enabled: boolean) => {
    setPending(botId);
    try { await perform(() => relay().setAgentMcpConnection(botId, connection.id, enabled)); } finally { setPending(''); }
  };
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Agent access</h3>
      <p className="text-[13px] text-muted-foreground">{connection.transport === 'ssh'
        ? 'Choose which agents can run commands on this server. Every command asks for approval, including for Auto agents. Read-only agents cannot run SSH shell commands.'
        : 'Choose which agents can use this service. Each tool call asks for approval; tools the server marks read-only can be set to Always allow from the approval card. Read-only agents can only request read-only tools.'}</p>
      <Card>
        <ul className="divide-y">
          {bots.map(bot => {
            const supported = hasRelayTools(connections, bot.runtime);
            const grants = bot.appGrants?.[connection.id] ?? [];
            return (
              <li key={bot.id} className="flex flex-col gap-1 px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{bot.name}</span>
                    {!supported && <span className="block text-xs text-muted-foreground">Requires Codex or Claude account runtime</span>}
                  </span>
                  <Switch on={!!bot.mcpConnectionIds?.includes(connection.id)} label={`Allow ${bot.name}`} disabled={busy || !!pending || isBusy(bot) || !supported} onChange={next => void toggle(bot.id, next)} />
                </div>
                {grants.length > 0 && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1">Always allowed: {grants.join(', ')}</span>
                    <Button type="button" variant="ghost" className="h-6 px-1.5 text-xs" disabled={busy} onClick={() => void perform(() => relay().resetAppGrants(bot.id, connection.id))}>Reset</Button>
                  </div>
                )}
              </li>
            );
          })}
          {!bots.length && <li className="px-4 py-3 text-[13px] text-muted-foreground">Create an agent to give it access.</li>}
        </ul>
      </Card>
    </section>
  );
}

function Tools({ connection }: { connection: McpConnection }) {
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Tools ({connection.tools.length})</h3>
      {!connection.tools.length && <p className="text-[13px] text-muted-foreground">No tools discovered yet. Test the connection to list them.</p>}
      <Card>
        <ul className="divide-y">
          {connection.tools.map(tool => (
            <li key={tool.name}>
              <Collapsible className="px-4 py-2.5">
                <CollapsibleToggle className="text-[13px] font-medium">{tool.name}{tool.readOnlyHint && <span className="ml-2 text-xs font-normal text-muted-foreground">read-only</span>}</CollapsibleToggle>
                <CollapsibleContent>
                  {tool.description && <p className="mt-1.5 text-[13px] text-muted-foreground">{tool.description}</p>}
                  <pre className="mt-1.5 overflow-x-auto rounded-sm bg-muted p-2 font-mono text-[11px] leading-normal">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                </CollapsibleContent>
              </Collapsible>
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-muted-foreground">{connection.transport === 'ssh'
        ? 'SSH runs commands on the server. Agent conversations and model connections remain on this computer.'
        : 'Remote MCP servers use Streamable HTTP. Legacy SSE servers and direct API-agent tools are not supported in this version.'}</p>
    </section>
  );
}
