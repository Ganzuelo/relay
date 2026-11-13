// Creating an agent. Behaviour from the old New agent stepper (Onboarding, mode "new-agent"), on one page:
// - A name is required (at most 40 characters). The main process refuses a name a project already has.
// - A role is optional and applied up front by createBot, so the first task already carries it. Until the user picks
//   a runtime, the role's preferred runtime is suggested (when it's ready), then the first ready runtime; with no model
//   chosen, the role's preferred model applies.
// - Only runtimes that are ready can be chosen; the rest say why, with the old flow's wording.
// - The color starts on the first one no other agent uses, in the order the main process assigns them.
// createBot takes no permission mode, so a mode other than the one the agent starts with is saved right after.
// Not ported: "Help me decide" (a model writes a role from a description), guided setup (the agent's first turn
// interviews the user), the working folder, the "Set up" links to sign-in, and the shape, face and personality picker.
import { useId, useMemo, useState } from 'react';
import { DEFAULT_AVATAR_SHAPE, PERMISSION_OPTIONS, RUNTIME_INFO, type AvatarColor, type Bot, type PermissionMode, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { Badge, ColorField, FieldError, ModelField, PermissionField, RuntimeField, choiceRow, legend } from './fields';
import { RUNTIMES, connectionKey, runtimeReady, useConnections } from './runtime';

type Field = 'name' | 'role' | 'runtime' | 'color' | 'form';
type Errors = Partial<Record<Field, string>>;

/** The order createBot hands out colors in. */
const COLOR_ORDER: AvatarColor[] = ['blue', 'orange', 'green', 'violet', 'cyan', 'red', 'magenta', 'yellow', 'brown'];
const firstSentence = (text: string) => text.split(/(?<=\.)\s/)[0] || 'Custom role';
const PERMISSION_BADGE: Partial<Record<PermissionMode, string>> = { 'read-only': 'Read only', auto: 'Auto' };

function errorField(message: string): Field {
  if (/role/i.test(message)) return 'role';
  if (/name/i.test(message)) return 'name';
  if (/color|avatar/i.test(message)) return 'color';
  if (/runtime|model/i.test(message)) return 'runtime';
  return 'form';
}

export function NewAgent() {
  const id = useId();
  const allRoles = useApp(s => s.roles);
  const agents = useApp(s => s.bots);
  const connections = useConnections();
  // Ad hoc roles are typed-in labels on one agent, not templates to offer again (the old picker hid them too).
  const roles = useMemo(() => allRoles.filter(r => !r.adHoc), [allRoles]);

  const [name, setName] = useState('');
  const [roleId, setRoleId] = useState<string | null>(null);
  // null: follow the role and readiness until the user picks.
  const [runtime, setRuntime] = useState<RuntimeKind | null>(null);
  const [model, setModel] = useState<string | undefined>();
  const [permissions, setPermissions] = useState<PermissionMode | null>(null);
  const [color, setColor] = useState<string>(() => COLOR_ORDER.find(c => !agents.some(a => a.avatar.color === c)) ?? 'blue');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  // The agent exists but its permission mode didn't save.
  const [partial, setPartial] = useState<{ agent: Bot; message: string } | null>(null);

  const role = roles.find(r => r.id === roleId);
  const ready = (k: RuntimeKind) => runtimeReady(connections, k).ok;
  const suggested = role?.preferredRuntime && ready(role.preferredRuntime) ? role.preferredRuntime : RUNTIMES.find(ready);
  const chosenRuntime = runtime && ready(runtime) ? runtime : suggested;
  const chosenPermissions = permissions ?? role?.permissions ?? 'standard';
  const roleModel = role?.preferredModel && chosenRuntime === (role.preferredRuntime ?? chosenRuntime) ? role.preferredModel : undefined;

  const create = async () => {
    const local: Errors = { name: name.trim() ? undefined : 'Enter a name.', runtime: chosenRuntime ? undefined : 'Choose what runs this agent.' };
    if (local.name || local.runtime) { setErrors(local); return; }
    setSaving(true); setErrors({});
    let agent: Bot;
    try {
      agent = await relay().createBot({ name: name.trim(), roleId: role?.id, runtime: chosenRuntime, model,
        avatar: { shape: DEFAULT_AVATAR_SHAPE, color: color as AvatarColor } });
    } catch (e) {
      setSaving(false);
      const message = errorText(e);
      setErrors({ [errorField(message)]: message });
      return;
    }
    if (chosenPermissions !== (agent.permissions ?? 'standard')) {
      try { await relay().updateBot(agent.id, { permissions: chosenPermissions }); }
      catch (e) { setSaving(false); setPartial({ agent, message: errorText(e) }); return; }
    }
    navigate({ feature: 'agents', id: agent.id });
  };

  const described = (field: Field) => (errors[field] ? `${id}-${field}-error` : undefined);
  const error = (field: Field) => <FieldError id={`${id}-${field}-error`}>{errors[field]}</FieldError>;

  if (partial) {
    return (
      <Page title="New agent">
        <div className="flex max-w-160 flex-col gap-3">
          <p role="alert" className="text-[13px]">
            {partial.agent.name} was created, but its permission mode couldn’t be set: <span className="text-danger">{partial.message}</span>
          </p>
          <p className="text-[13px] text-muted-foreground">It starts on {PERMISSION_OPTIONS.find(o => o.value === (partial.agent.permissions ?? 'standard'))?.label}. Change it in its details.</p>
          <div className="flex items-center gap-2">
            <button type="button" className={solidButton} onClick={() => navigate({ feature: 'agents', id: partial.agent.id, sub: 'settings' })}>Open details</button>
            <button type="button" className={ghostButton} onClick={() => navigate({ feature: 'agents', id: partial.agent.id })}>Open {partial.agent.name}</button>
          </div>
        </div>
      </Page>
    );
  }

  return (
    <Page title="New agent" subtitle="Name it, give it a role and choose what runs it">
      <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!saving) void create(); }}>
        <Card>
          <div className="flex flex-col gap-6 p-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Name</label>
              <input id={`${id}-name`} className={textField} value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off" autoFocus
                aria-invalid={!!errors.name} aria-describedby={described('name')}
                onChange={e => { setName(e.target.value); setErrors(x => ({ ...x, name: undefined })); }} />
              {error('name')}
            </div>

            <fieldset className="flex flex-col" aria-describedby={described('role')}>
              <legend className={legend}>Role <span className="font-normal text-muted-foreground">(optional)</span></legend>
              <p className="mb-2 text-xs text-muted-foreground">A role sets instructions, default skills and permissions. You can change it later.</p>
              <div className="flex flex-col gap-1">
                <label className={cn(choiceRow, 'items-center')}>
                  <input type="radio" name={`${id}-role`} checked={!role} disabled={saving} className="sr-only" onChange={() => { setRoleId(null); if (!runtime) setModel(undefined); }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">No role</span>
                    <span className="block text-xs text-muted-foreground">A general-purpose agent.</span>
                  </span>
                </label>
                {roles.map(r => (
                  <label key={r.id} className={cn(choiceRow, 'items-center')}>
                    <input type="radio" name={`${id}-role`} value={r.id} checked={roleId === r.id} disabled={saving} className="sr-only"
                      onChange={() => { setRoleId(r.id); setErrors(x => ({ ...x, role: undefined })); if (!runtime) setModel(undefined); }} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-[13px] font-medium"><span className="truncate">{r.title}</span>{PERMISSION_BADGE[r.permissions] && <Badge>{PERMISSION_BADGE[r.permissions]}</Badge>}</span>
                      <span className="block truncate text-xs text-muted-foreground">{firstSentence(r.instructions)}</span>
                    </span>
                  </label>
                ))}
              </div>
              {!roles.length && <p className="mt-2 text-xs text-muted-foreground">No saved roles yet.</p>}
              {error('role')}
            </fieldset>

            <div className="flex flex-col gap-1.5">
              <RuntimeField id={id} connections={connections} value={chosenRuntime} disabled={saving} describedBy={described('runtime')}
                onChange={k => { setRuntime(k); setModel(undefined); setErrors(x => ({ ...x, runtime: undefined })); }} />
              {role?.preferredRuntime && !ready(role.preferredRuntime) && (
                <p className="text-xs text-muted-foreground">{role.title} prefers {RUNTIME_INFO[role.preferredRuntime].title}, which isn’t ready.</p>
              )}
              {error('runtime')}
            </div>

            {chosenRuntime && (
              <ModelField key={connectionKey(connections, chosenRuntime)} id={id} runtime={chosenRuntime} value={model} disabled={saving}
                defaultLabel={roleModel ? `Default (${roleModel}, from ${role!.title})` : undefined}
                defaultHint={roleModel ? `The ${role!.title} role prefers this model.` : undefined} onChange={setModel} />
            )}

            <PermissionField id={id} value={chosenPermissions} disabled={saving} onChange={setPermissions} />

            <div className="flex flex-col gap-1.5">
              <ColorField id={id} value={color} disabled={saving} describedBy={described('color')} onChange={c => setColor(c)} />
              {error('color')}
            </div>
          </div>
        </Card>

        {error('form')}
        <div className="flex items-center gap-2">
          <button type="submit" className={solidButton} disabled={saving}>{saving ? 'Creating…' : name.trim() ? `Create ${name.trim()}` : 'Create agent'}</button>
          <button type="button" className={ghostButton} disabled={saving} onClick={() => navigate({ feature: 'agents' })}>Cancel</button>
        </div>
      </form>
    </Page>
  );
}
