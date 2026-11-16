import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Button } from '../../components/ui/button';
// An agent's details: what the old Details panel, its Change model dialog, Extensions' agent access and the sidebar's
// delete dialog let the user change, on one page. The old rules carry over:
// - While the agent is working or waiting on the user, its configuration (role, model, permissions, instructions,
//   plugins) is locked, as the main process refuses it. Name and color can still change.
// - Changing the runtime or model starts a new task; the shared save footer says so before saving.
// - The role field is the agent's label: a saved role's title applies that role; a new title saves an ad hoc role;
//   empty removes the role (all done by updateBot).
// - The primary agent can't be deleted, only replaced.
// Not ported: the working folder, "New session", "Make primary agent", the Routines and Computer tabs,
// and the avatar's shape, face and personality.
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { MAX_AGENT_SKILLS, type AvatarColor, type Bot, type McpConnection, type PermissionMode, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { LiveAgentAvatar } from '../../components/LiveAgentAvatar';
import { SheetContent, SheetDescription, SheetFooter, SheetTitle } from '../../components/ui/sheet';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible';
import { SelectField } from '../../components/ui/select';
import { cn } from '../../lib/cn';
import { pluginConnections } from '../../lib/plugins';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { ColorField, FieldError, ModelField, PermissionField, RuntimeField } from './fields';
import { connectionKey, hasRelayTools, isBusy, useConnections } from './runtime';
import { Modal } from '../../components/Modal';
import { SkillsLibrary, SkillViewer, originLabel } from '../skills/library';
import { Sparkles, X } from 'lucide-react';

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
  return (
    <SheetContent>
      <div className="flex shrink-0 items-center gap-3 border-b py-4 pl-6 pr-16">
        <div className="min-w-0 flex-1">
          <SheetTitle className="text-[15px] font-semibold leading-tight">Agent Details</SheetTitle>
          <SheetDescription className="mt-1 text-xs text-muted-foreground">Customize your agent below.</SheetDescription>
        </div>
      </div>
      <AgentForm key={agent.id} agent={agent} busy={busy} />
    </SheetContent>
  );
}

function DetailsSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className="flex shrink-0 flex-col gap-3 border-t pt-6">
    <h3 id={id} className="text-sm font-semibold">{title}</h3>
    {children}
  </section>;
}

function AgentForm({ agent, busy }: { agent: Bot; busy: boolean }) {
  const id = useId();
  const roles = useApp(s => s.roles);
  const [name, setName] = useState(agent.name);
  const [label, setLabel] = useState(agent.label);
  const [customRole, setCustomRole] = useState(() => !!agent.label && !roles.some(r => !r.adHoc && r.title === agent.label));
  const [permissions, setPermissions] = useState<PermissionMode>(agent.permissions ?? 'standard');
  const [color, setColor] = useState<string>(agent.avatar.color);
  const [instructions, setInstructions] = useState(agent.instructions ?? '');
  const [runtime, setRuntime] = useState<RuntimeKind>(agent.runtime);
  const [model, setModel] = useState<string | undefined>(agent.model);
  const nameInput = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');

  const reset = (from: Bot) => {
    setName(from.name); setLabel(from.label); setPermissions(from.permissions ?? 'standard'); setColor(from.avatar.color); setInstructions(from.instructions ?? '');
    setCustomRole(!!from.label && !roles.some(r => !r.adHoc && r.title === from.label));
    setRuntime(from.runtime); setModel(from.model);
  };
  const patch: Partial<Bot> = {};
  if (name.trim() !== agent.name) patch.name = name.trim();
  if (label.trim() !== agent.label.trim()) patch.label = label.trim();
  if (permissions !== (agent.permissions ?? 'standard')) patch.permissions = permissions;
  if (color !== agent.avatar.color) patch.avatar = { ...agent.avatar, color: color as AvatarColor };
  if (instructions !== (agent.instructions ?? '')) patch.instructions = instructions;
  const runtimeChanged = runtime !== agent.runtime || model !== agent.model;
  if (runtimeChanged) { patch.runtime = runtime; patch.model = model; }
  const changed = Object.keys(patch).length > 0;

  const save = async () => {
    if (!name.trim()) { setErrors({ name: 'Enter a name.' }); nameInput.current?.focus(); return; }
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
    <form noValidate className="flex min-h-0 flex-1 flex-col" onSubmit={e => { e.preventDefault(); if (!saving) void save(); }}>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6 [scrollbar-gutter:stable]">
        <div className="flex shrink-0 flex-col items-center gap-3 py-4">
          <LiveAgentAvatar agent={agent} avatar={{ ...agent.avatar, color: color as AvatarColor }} size={88} />
          <label htmlFor={`${id}-name`} className="sr-only">Agent name</label>
          <Input ref={nameInput} id={`${id}-name`} className="h-11 max-w-80 border-transparent bg-transparent text-center text-xl font-semibold hover:border-input focus-visible:border-input" value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off"
            aria-invalid={!!errors.name} aria-describedby={described('name')} onChange={e => edit(setName, 'name')(e.target.value)} />
          {error('name')}
        </div>
        {busy && <p className="text-[13px] text-muted-foreground">
          {agent.name} is {agent.status === 'working' ? 'working' : 'waiting for you'}. Stop it or let it finish to change its role, model,
          permissions, instructions or plugins. Its name and color can change now.
        </p>}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-label`} className="text-[13px] font-medium">Role</label>
          <SelectField id={`${id}-label`} value={customRole ? '__custom_role' : label} disabled={locked}
            aria-invalid={!!errors.label} aria-describedby={described('label', `${id}-label-hint`)}
            options={[{ value: '', label: 'No role' }, ...roles.filter(r => !r.adHoc).map(r => ({ value: r.title, label: r.title })), { value: '__custom_role', label: 'Custom role…' }]}
            onValueChange={next => { setCustomRole(next === '__custom_role'); edit(setLabel, 'label')(next === '__custom_role' ? '' : next); }} />
          {customRole && <Input aria-label="Custom role name" className={textField} value={label} maxLength={80} disabled={locked} autoComplete="off"
            placeholder="Role name" aria-invalid={!!errors.label} aria-describedby={described('label', `${id}-label-hint`)} onChange={e => edit(setLabel, 'label')(e.target.value)} />}
          <p id={`${id}-label-hint`} className="text-xs text-muted-foreground">
            A saved role’s name applies its instructions, skills and permissions. A new name saves a new role. Leave it empty for no role.
          </p>
          {error('label')}
        </div>

        <div className="flex flex-col gap-1.5">
          <PermissionField compact id={id} value={permissions} disabled={locked} describedBy={described('permissions')} onChange={edit(setPermissions, 'permissions')} />
          {error('permissions')}
        </div>

        <div className="flex flex-col gap-1.5">
          <ColorField compact id={id} value={color} disabled={saving} describedBy={described('color')} onChange={edit(setColor, 'color')} />
          {error('color')}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-instructions`} className="text-[13px] font-medium">{agent.role ? 'Additional instructions' : 'Instructions'}</label>
          {agent.role && (
            <Collapsible className="rounded-sm border px-3 py-2 text-[13px]">
              <CollapsibleTrigger asChild><Button variant="ghost" className="h-auto justify-start px-0 py-0 text-muted-foreground">From the {agent.role.title} role</Button></CollapsibleTrigger>
              <CollapsibleContent><p className="mt-2 whitespace-pre-wrap leading-normal">{agent.role.instructions || 'This role has no instructions yet.'}</p></CollapsibleContent>
            </Collapsible>
          )}
          <Textarea id={`${id}-instructions`} className={cn(textField, 'min-h-24 resize-y leading-normal')} rows={4} value={instructions} disabled={locked}
            placeholder={`How should ${agent.name} work? Tone, standards, things to avoid…`} aria-invalid={!!errors.instructions} aria-describedby={described('instructions')}
            onChange={e => edit(setInstructions, 'instructions')(e.target.value)} />
          {error('instructions')}
        </div>

        <RuntimeFields agent={agent} disabled={locked} runtime={runtime} model={model}
          onRuntimeChange={next => { edit(setRuntime, 'form')(next); setModel(next === agent.runtime ? agent.model : undefined); }}
          onModelChange={edit(setModel, 'form')} />
        <Plugins agent={agent} busy={busy || saving} />
        <Grants agent={agent} />
        <AgentSkills agent={agent} busy={busy || saving} />
        <DeleteAgent agent={agent} />
      </div>
      {(changed || saving) && <SheetFooter className="animate-in slide-in-from-bottom-2 fade-in-0 duration-150 motion-reduce:animate-none">
        {errors.form && <div className="basis-full">{error('form')}</div>}
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <p role="status" className="text-[13px] font-medium">You have unsaved changes.</p>
          {runtimeChanged && <p className="mt-1 text-xs text-muted-foreground">Saving the runtime or model starts a new task.</p>}
        </div>
        <Button variant="outline" disabled={saving} onClick={() => { reset(agent); setErrors({}); setSaved(''); }}>Discard</Button>
        <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button>
      </SheetFooter>}
      <p role="status" className="sr-only">{saved}</p>
    </form>
  );
}

/** Mirrors the old Change model dialog: the switch keeps the agent's setup but starts a new task. */
function RuntimeFields({ agent, disabled, runtime, model, onRuntimeChange, onModelChange }: {
  agent: Bot; disabled: boolean; runtime: RuntimeKind; model?: string;
  onRuntimeChange(runtime: RuntimeKind): void; onModelChange(model: string | undefined): void;
}) {
  const id = useId();
  const connections = useConnections();

  return (
    <DetailsSection title="Runtime and model">
      <div className="flex flex-col gap-5">
        <p id={`${id}-note`} className="text-[13px] text-muted-foreground">
          {agent.name} keeps its role, instructions, skills, memories and plugins. Switching starts a new task from the current checkpoint; the
          conversation so far stays in its task list but isn’t carried over.
        </p>
        <RuntimeField id={id} connections={connections} value={runtime} disabled={disabled} onChange={onRuntimeChange} />
        <ModelField key={connectionKey(connections, runtime)} id={id} runtime={runtime} value={model} disabled={disabled} onChange={onModelChange} />
      </div>
    </DetailsSection>
  );
}

function pluginState(c: McpConnection) {
  if (!c.enabled || c.status === 'disabled') return 'Turned off for every agent';
  if (c.status === 'error') return c.detail || 'Connection problem';
  if (c.status === 'connected') return 'Connected';
  return c.status === 'connecting' ? 'Connecting…' : 'Not checked yet';
}

/** Which plugins (MCP connections) the agent may use, as on the old Extensions page's Agent access list.
 *  A remote project's backing SSH connection is not a plugin; its agent access is managed from that project. */
function Plugins({ agent, busy }: { agent: Bot; busy: boolean }) {
  const id = useId();
  const allConnections = useApp(s => s.mcpConnections);
  const projects = useApp(s => s.projects);
  const plugins = useMemo(() => pluginConnections(allConnections, projects), [allConnections, projects]);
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
    <DetailsSection title="Plugins">
      <p id={`${id}-note`} className="text-[13px] text-muted-foreground">
        {supported
          ? 'Each tool call asks for approval. Turning a plugin off for this agent also forgets its always-allowed tools.'
          : 'Plugins need Codex, Claude Code, or a Claude or ChatGPT account sign-in. Switch what runs this agent to use them.'}
      </p>
      {plugins.length === 0 && <p className="text-[13px] text-muted-foreground">No plugins connected yet.</p>}
      <ul>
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
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </DetailsSection>
  );
}

/** The agent's skills from the library, its drafts waiting for review, and the way into the library to add more. */
function AgentSkills({ agent, busy }: { agent: Bot; busy: boolean }) {
  const skills = useApp(s => s.skills);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const enabled = (agent.skills ?? []).map(id => skills.find(s => s.id === id)).filter(s => !!s);
  const drafts = skills.filter(s => s.status === 'draft' && s.ownerAgentId === agent.id);
  const suggestions = agent.skillSuggestions ?? [];
  const scouting = agent.skillScout?.state === 'running';
  const hasRole = agent.label.trim() !== '';

  const toggle = async (skillId: string, name: string, next: boolean) => {
    setPending(skillId); setError('');
    try { await relay().setAgentSkill(agent.id, skillId, next); }
    catch (e) { setError(`${name}: ${errorText(e)}`); }
    finally { setPending(''); }
  };
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setPending(key); setError('');
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setPending(''); }
  };

  return (
    <DetailsSection title="Skills">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">{enabled.length} of {MAX_AGENT_SKILLS} skills. Skills are repeatable ways of working so {agent.name} completes tasks consistently.</p>
        <Button type="button" className={ghostButton} disabled={busy || !hasRole || scouting} title={hasRole ? `Find skills for ${agent.label}` : 'Give this agent a label (its role) first'} onClick={() => void run('scout', () => relay().scoutSkills(agent.id))}>
          <Sparkles aria-hidden className="size-3.5" /> {scouting ? 'Finding…' : 'Find skills'}
        </Button>
        <Button type="button" className={ghostButton} disabled={busy} onClick={() => setBrowsing(true)}>Add skills</Button>
      </div>
      {!hasRole && <p className="text-xs text-muted-foreground">Give this agent a label like “Product Designer” and it can suggest skills for the role.</p>}
      {agent.skillScout?.state === 'error' && agent.skillScout.detail && <p role="alert" className="text-[13px] text-danger">{agent.skillScout.detail}</p>}
      {suggestions.length > 0 && (
        <>
          <p className="text-[13px] font-medium">Suggested for {agent.label || agent.name}</p>
          <ul>
            {suggestions.map(s => (
              <li key={s.key} className="flex items-center gap-3 rounded-sm px-2 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[13px] font-medium">{s.name}{s.kind === 'create' && <span className="rounded-full border px-2 py-0.5 text-[11px]">New</span>}</span>
                  <span className="block truncate text-xs text-muted-foreground">{s.reason || s.description}</span>
                </span>
                <Button type="button" variant="ghost" className="h-7 min-w-7 px-0" aria-label={`Dismiss ${s.name}`} title="Dismiss" disabled={!!pending} onClick={() => void run(s.key, () => relay().dismissSkillSuggestion(agent.id, s.key))}><X aria-hidden className="size-3" /></Button>
                <Button type="button" className={solidButton} disabled={busy || !!pending} title={s.kind === 'create' ? `${agent.name} will write this skill as a draft for you to review` : undefined} onClick={() => void run(s.key, () => relay().acceptSkillSuggestion(agent.id, s.key))}>
                  {pending === s.key ? '…' : s.kind === 'create' ? 'Write it' : 'Add'}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {drafts.length > 0 && (
        <>
          <p className="text-[13px] font-medium">Waiting for your review</p>
          <ul>
            {drafts.map(d => (
              <li key={d.id}>
                <Button type="button" variant="ghost" className="flex h-auto w-full items-center justify-start gap-3 whitespace-normal rounded-sm px-2 py-2.5 text-left hover:bg-muted" onClick={() => setViewing(d.id)}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[13px] font-medium">{d.name}<span className="rounded-full border px-2 py-0.5 text-[11px]">{d.updatesSkillId ? 'Update' : 'Draft'}</span></span>
                    <span className="block truncate text-xs text-muted-foreground">{d.description}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {enabled.length === 0 && !drafts.length && <p className="text-[13px] text-muted-foreground">No skills yet. Add some from the library.</p>}
      <ul>
        {enabled.map(s => (
          <li key={s.id} className="flex items-center gap-3 rounded-sm px-2 py-2.5">
            <Button type="button" variant="ghost" className="h-auto min-w-0 flex-1 justify-start whitespace-normal rounded-sm px-0 py-0 text-left hover:bg-transparent" onClick={() => setViewing(s.id)}>
              <span className="block truncate text-[13px] font-medium">{s.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{s.description}</span>
              <span className="block text-xs text-muted-foreground">{originLabel(s)}</span>
            </Button>
            <Switch on label={`${s.name} enabled`} disabled={busy || !!pending} onChange={next => void toggle(s.id, s.name, next)} />
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {browsing && (
        <Modal title={`Add skills to ${agent.name}`} subtitle={`${enabled.length} of ${MAX_AGENT_SKILLS} on ${agent.name}`} onClose={() => setBrowsing(false)}>
          <SkillsLibrary botId={agent.id} />
        </Modal>
      )}
      {viewing && <SkillViewer skillId={viewing} botId={agent.id} onClose={() => setViewing(null)} />}
    </DetailsSection>
  );
}

/** Read-only tools the user chose "Always allow" for. The bridge forgets a plugin's grants all at once, not one tool.
 *  Names resolve against every connection, not just plugins, so a grant is never shown as a removed plugin. */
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
    <DetailsSection title="Always allowed">
      {grants.length === 0
        ? <p className="text-[13px] text-muted-foreground">Nothing yet. Read-only plugin tools you choose to always allow from an approval run without asking.</p>
        : (
          <ul>
            {grants.map(([connectionId, tools]) => {
              const name = plugins.find(c => c.id === connectionId)?.name ?? 'A removed plugin';
              return (
                <li key={connectionId} className="flex items-center gap-3 rounded-sm px-2 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">{name}</span>
                    <span className="block text-xs text-muted-foreground">{tools.join(', ')}</span>
                  </span>
                  <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} disabled={!!pending} aria-label={`Stop always allowing ${name} tools`}
                    onClick={() => void forget(connectionId, name)}>{pending === connectionId ? 'Removing…' : 'Remove'}</Button>
                </li>
              );
            })}
          </ul>
        )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </DetailsSection>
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
    return <div><Button variant="outline" size="default" ref={trigger} type="button" className={ghostButton} onClick={() => setConfirming(true)}>Delete agent</Button></div>;
  }
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-md border bg-card p-4 text-[13px]">
      <p id={`${id}-title`} className="font-medium">Delete {agent.name}?</p>
      <p className="text-muted-foreground">This removes {agent.name} and its chat history from Relay, and stops anything it is doing. Memories it saved stay in Settings. This can’t be undone.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="default" type="button" className={ghostButton} autoFocus disabled={deleting} onClick={cancel}>Cancel</Button>
        <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'text-danger')} disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : `Delete ${agent.name}`}</Button>
      </div>
    </div>
  );
}
