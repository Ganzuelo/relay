// An agent's details: what the old Details panel, its Change model dialog, Extensions' agent access and the sidebar's
// delete dialog let the user change, on one page. The old rules carry over:
// - While the agent is working or waiting on the user, its configuration (role, model, permissions, instructions,
//   plugins) is locked, as the main process refuses it. Name and color can still change.
// - Changing the runtime or model starts a new task, so it has its own button and says so first.
// - The role field is the agent's label: a saved role's title applies that role; a new title saves an ad hoc role;
//   empty removes the role (all done by updateBot).
// - The primary agent can't be deleted, only replaced.
// Not ported: the working folder, "New session", "Make primary agent", the Skills, Routines, Library and Computer tabs,
// and the avatar's shape, face and personality.
import { useId, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { type AvatarColor, type Bot, type McpConnection, type PermissionMode, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { AgentAvatar, StatePill } from '../../components/identity';
import { Page } from '../../components/Page';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { agentState } from '../../state/tasks';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { ColorField, FieldError, ModelField, PermissionField, RuntimeField } from './fields';
import { connectionKey, hasRelayTools, isBusy, useConnections } from './runtime';

type Field = 'name' | 'label' | 'permissions' | 'color' | 'instructions' | 'form';
type Errors = Partial<Record<Field, string>>;

function errorField(message: string): Field {
  if (/role/i.test(message)) return 'label';
  if (/name/i.test(message)) return 'name';
  if (/permission/i.test(message)) return 'permissions';
  if (/color|avatar/i.test(message)) return 'color';
  if (/instructions/i.test(message)) return 'instructions';
  return 'form';
}

export function AgentDetails({ agent }: { agent: Bot }) {
  const busy = isBusy(agent);
  const back = () => navigate({ feature: 'agents', id: agent.id });
  return (
    <Page title={agent.name} subtitle="Details" leading={<AgentAvatar avatar={agent.avatar} />}
      actions={<><StatePill state={agentState(agent)} /><button type="button" className={cn(ghostButton, 'h-7.5')} onClick={back}><ArrowLeft aria-hidden className="size-3.5" />Conversation</button></>}>
      <div className="flex max-w-160 flex-col gap-5">
        {busy && (
          <p className="rounded-md border bg-card p-4 text-[13px] text-muted-foreground">
            {agent.name} is {agent.status === 'working' ? 'working' : 'waiting for you'}. Stop it or let it finish to change its role, model,
            permissions, instructions or plugins. Its name and color can change now.
          </p>
        )}
        <AgentForm key={agent.id} agent={agent} busy={busy} />
        <RuntimeForm key={`${agent.id}:${agent.runtime}:${agent.model ?? ''}`} agent={agent} busy={busy} />
        <Plugins agent={agent} busy={busy} />
        <Grants agent={agent} />
        <DeleteAgent agent={agent} />
      </div>
    </Page>
  );
}

function AgentForm({ agent, busy }: { agent: Bot; busy: boolean }) {
  const id = useId();
  const roles = useApp(s => s.roles);
  const [name, setName] = useState(agent.name);
  const [label, setLabel] = useState(agent.label);
  const [permissions, setPermissions] = useState<PermissionMode>(agent.permissions ?? 'standard');
  const [color, setColor] = useState<string>(agent.avatar.color);
  const [instructions, setInstructions] = useState(agent.instructions ?? '');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');

  const reset = (from: Bot) => {
    setName(from.name); setLabel(from.label); setPermissions(from.permissions ?? 'standard'); setColor(from.avatar.color); setInstructions(from.instructions ?? '');
  };
  const patch: Partial<Bot> = {};
  if (name.trim() !== agent.name) patch.name = name.trim();
  if (label.trim() !== agent.label.trim()) patch.label = label.trim();
  if (permissions !== (agent.permissions ?? 'standard')) patch.permissions = permissions;
  if (color !== agent.avatar.color) patch.avatar = { ...agent.avatar, color: color as AvatarColor };
  if (instructions !== (agent.instructions ?? '')) patch.instructions = instructions;
  const changed = Object.keys(patch).length > 0;

  const save = async () => {
    if (!name.trim()) { setErrors({ name: 'Enter a name.' }); return; }
    if (!changed) return;
    setSaving(true); setErrors({}); setSaved('');
    try {
      const next = await relay().updateBot(agent.id, patch);
      // A role can bring its own permissions, so show what the agent ended up with.
      reset(next);
      setSaved('Saved.');
    } catch (e) {
      const message = errorText(e);
      setErrors({ [errorField(message)]: message });
    } finally { setSaving(false); }
  };

  const described = (field: Field, hint?: string) => [errors[field] ? `${id}-${field}-error` : '', hint ?? ''].filter(Boolean).join(' ') || undefined;
  const error = (field: Field) => <FieldError id={`${id}-${field}-error`}>{errors[field]}</FieldError>;
  const edit = <T,>(set: (v: T) => void, field: Field) => (v: T) => { set(v); setSaved(''); setErrors(x => ({ ...x, [field]: undefined, form: undefined })); };
  const locked = busy || saving;

  return (
    <Card title="Agent">
      <form noValidate className="flex flex-col gap-6 p-5" onSubmit={e => { e.preventDefault(); if (!saving) void save(); }}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Name</label>
          <input id={`${id}-name`} className={textField} value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off"
            aria-invalid={!!errors.name} aria-describedby={described('name')} onChange={e => edit(setName, 'name')(e.target.value)} />
          {error('name')}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-label`} className="text-[13px] font-medium">Role</label>
          <input id={`${id}-label`} className={textField} value={label} maxLength={80} list={`${id}-roles`} disabled={locked} autoComplete="off"
            placeholder="No role" aria-invalid={!!errors.label} aria-describedby={described('label', `${id}-label-hint`)} onChange={e => edit(setLabel, 'label')(e.target.value)} />
          <datalist id={`${id}-roles`}>{roles.filter(r => !r.adHoc).map(r => <option key={r.id} value={r.title} />)}</datalist>
          <p id={`${id}-label-hint`} className="text-xs text-muted-foreground">
            A saved role’s name applies its instructions, skills and permissions. A new name saves a new role. Leave it empty for no role.
          </p>
          {error('label')}
        </div>

        <div className="flex flex-col gap-1.5">
          <PermissionField id={id} value={permissions} disabled={locked} describedBy={described('permissions')} onChange={edit(setPermissions, 'permissions')} />
          {error('permissions')}
        </div>

        <div className="flex flex-col gap-1.5">
          <ColorField id={id} value={color} disabled={saving} describedBy={described('color')} onChange={edit(setColor, 'color')} />
          {error('color')}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-instructions`} className="text-[13px] font-medium">{agent.role ? 'Additional instructions' : 'Instructions'}</label>
          {agent.role && (
            <details className="rounded-sm border px-3 py-2 text-[13px]">
              <summary className="cursor-pointer text-muted-foreground">From the {agent.role.title} role</summary>
              <p className="mt-2 whitespace-pre-wrap leading-normal">{agent.role.instructions || 'This role has no instructions yet.'}</p>
            </details>
          )}
          <textarea id={`${id}-instructions`} className={cn(textField, 'min-h-24 resize-y leading-normal')} rows={4} value={instructions} disabled={locked}
            placeholder={`How should ${agent.name} work? Tone, standards, things to avoid…`} aria-invalid={!!errors.instructions} aria-describedby={described('instructions')}
            onChange={e => edit(setInstructions, 'instructions')(e.target.value)} />
          {error('instructions')}
        </div>

        {error('form')}
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={solidButton} disabled={saving || !changed}>{saving ? 'Saving…' : 'Save changes'}</button>
          <button type="button" className={ghostButton} disabled={saving || !changed} onClick={() => { reset(agent); setErrors({}); }}>Discard</button>
          <p role="status" className="text-[13px] text-muted-foreground">{saved}</p>
        </div>
      </form>
    </Card>
  );
}

/** Mirrors the old Change model dialog: the switch keeps the agent's setup but starts a new task. */
function RuntimeForm({ agent, busy }: { agent: Bot; busy: boolean }) {
  const id = useId();
  const connections = useConnections();
  const [runtime, setRuntime] = useState<RuntimeKind>(agent.runtime);
  const [model, setModel] = useState<string | undefined>(agent.model);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const unchanged = runtime === agent.runtime && model === agent.model;

  const save = async () => {
    setSaving(true); setError('');
    // On success the agent's new runtime remounts this form with fresh values.
    try { await relay().updateBot(agent.id, { runtime, model }); }
    catch (e) { setError(errorText(e)); setSaving(false); }
  };

  return (
    <Card title="Runtime and model">
      <form noValidate className="flex flex-col gap-5 p-5" onSubmit={e => { e.preventDefault(); if (!saving && !unchanged) void save(); }}>
        <p id={`${id}-note`} className="text-[13px] text-muted-foreground">
          {agent.name} keeps its role, instructions, skills, memories and plugins. Switching starts a new task from the current checkpoint; the
          conversation so far stays in its task list but isn’t carried over.
        </p>
        <RuntimeField id={id} connections={connections} value={runtime} disabled={busy || saving}
          onChange={k => { setRuntime(k); setModel(k === agent.runtime ? agent.model : undefined); setError(''); }} />
        <ModelField key={connectionKey(connections, runtime)} id={id} runtime={runtime} value={model} disabled={busy || saving} onChange={m => { setModel(m); setError(''); }} />
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        <div>
          <button type="submit" className={solidButton} disabled={busy || saving || unchanged} aria-describedby={`${id}-note`}>{saving ? 'Switching…' : 'Switch'}</button>
        </div>
      </form>
    </Card>
  );
}

function pluginState(c: McpConnection) {
  if (!c.enabled || c.status === 'disabled') return 'Turned off for every agent';
  if (c.status === 'error') return c.detail || 'Connection problem';
  if (c.status === 'connected') return 'Connected';
  return c.status === 'connecting' ? 'Connecting…' : 'Not checked yet';
}

/** Which plugins (MCP connections) the agent may use, as on the old Extensions page's Agent access list. */
function Plugins({ agent, busy }: { agent: Bot; busy: boolean }) {
  const id = useId();
  const plugins = useApp(s => s.mcpConnections);
  const connections = useConnections();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const supported = hasRelayTools(connections, agent.runtime);

  const toggle = async (c: McpConnection, enabled: boolean) => {
    setPending(c.id); setError('');
    try { await relay().setAgentMcpConnection(agent.id, c.id, enabled); }
    catch (e) { setError(`${c.name}: ${errorText(e)}`); }
    finally { setPending(''); }
  };

  return (
    <Card title="Plugins">
      <p id={`${id}-note`} className="px-4 pt-3 text-[13px] text-muted-foreground">
        {supported
          ? 'Each tool call asks for approval. Turning a plugin off for this agent also forgets its always-allowed tools.'
          : 'Plugins need Codex, Claude Code, or a Claude or ChatGPT account sign-in. Switch what runs this agent to use them.'}
      </p>
      {plugins.length === 0 && <p className="px-4 py-3 text-[13px] text-muted-foreground">No plugins connected yet.</p>}
      <ul className="px-2 pb-2 pt-1">
        {plugins.map(c => {
          const on = !!agent.mcpConnectionIds?.includes(c.id);
          return (
            <li key={c.id} className="flex items-center gap-3 rounded-sm px-2 py-2.5">
              <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-sm bg-muted text-xs font-semibold">{c.name.trim()[0]?.toUpperCase() ?? '?'}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{c.name}</span>
                <span id={`${id}-${c.id}`} className="block truncate text-xs text-muted-foreground">{pluginState(c)}</span>
              </span>
              <Switch on={on} label={`Let ${agent.name} use ${c.name}`} describedBy={`${id}-${c.id}`} disabled={busy || !supported || !!pending}
                onChange={next => void toggle(c, next)} />
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
    </Card>
  );
}

/** Read-only tools the user chose "Always allow" for. The bridge forgets a plugin's grants all at once, not one tool. */
function Grants({ agent }: { agent: Bot }) {
  const plugins = useApp(s => s.mcpConnections);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const grants = Object.entries(agent.appGrants ?? {}).filter(([, tools]) => tools.length > 0);

  const forget = async (connectionId: string, name: string) => {
    setPending(connectionId); setError('');
    try { await relay().resetAppGrants(agent.id, connectionId); }
    catch (e) { setError(`${name}: ${errorText(e)}`); }
    finally { setPending(''); }
  };

  return (
    <Card title="Always allowed">
      {grants.length === 0
        ? <p className="p-4 text-[13px] text-muted-foreground">Nothing yet. Read-only plugin tools you choose to always allow from an approval run without asking.</p>
        : (
          <ul className="px-2 py-2">
            {grants.map(([connectionId, tools]) => {
              const name = plugins.find(c => c.id === connectionId)?.name ?? 'A removed plugin';
              return (
                <li key={connectionId} className="flex items-center gap-3 rounded-sm px-2 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">{name}</span>
                    <span className="block text-xs text-muted-foreground">{tools.join(', ')}</span>
                  </span>
                  <button type="button" className={cn(ghostButton, 'h-7.5')} disabled={!!pending} aria-label={`Stop always allowing ${name} tools`}
                    onClick={() => void forget(connectionId, name)}>{pending === connectionId ? 'Removing…' : 'Remove'}</button>
                </li>
              );
            })}
          </ul>
        )}
      {error && <p role="alert" className="px-4 pb-3 text-[13px] text-danger">{error}</p>}
    </Card>
  );
}

function DeleteAgent({ agent }: { agent: Bot }) {
  const id = useId();
  const primary = useApp(s => s.settings.primaryAgentId) === agent.id;
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);

  const cancel = () => { setConfirming(false); setError(''); requestAnimationFrame(() => trigger.current?.focus()); };
  const remove = async () => {
    setDeleting(true); setError('');
    try { await relay().deleteBot(agent.id); navigate({ feature: 'agents' }); }
    catch (e) { setError(errorText(e)); setDeleting(false); }
  };

  if (primary) {
    return <p className="text-[13px] text-muted-foreground">{agent.name} is your primary agent. Choose a different primary agent before deleting it.</p>;
  }
  if (!confirming) {
    return <div><button ref={trigger} type="button" className={ghostButton} onClick={() => setConfirming(true)}>Delete agent</button></div>;
  }
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-md border bg-card p-4 text-[13px]">
      <p id={`${id}-title`} className="font-medium">Delete {agent.name}?</p>
      <p className="text-muted-foreground">This removes {agent.name} and its chat history from Relay, and stops anything it is doing. Memories it saved stay in Settings. This can’t be undone.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex items-center gap-2">
        <button type="button" className={ghostButton} autoFocus disabled={deleting} onClick={cancel}>Cancel</button>
        <button type="button" className={cn(ghostButton, 'text-danger')} disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : `Delete ${agent.name}`}</button>
      </div>
    </div>
  );
}
