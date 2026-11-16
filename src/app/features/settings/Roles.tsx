// Roles (Settings): reusable role templates — instructions, responsibilities, preferred runtime/model,
// permissions, pre-authorized handoff targets and default skills. Behaviour follows the old RolesSettings;
// changes apply the next time a role is assigned, and deleting a template keeps assigned agents' roles.
import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { MAX_AGENT_SKILLS, PERMISSION_OPTIONS, RUNTIME_INFO, type RoleInput, type RoleTemplate, type RuntimeKind } from '../../../shared/types';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Card, ghostButton, solidButton, textField } from '../../components/controls';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { Checkbox } from '../../components/ui/checkbox';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';

export function RolesSettings() {
  const roles = useApp(s => s.roles);
  const [editing, setEditing] = useState<RoleTemplate | 'new' | null>(null);
  const [error, setError] = useState('');
  if (editing) {
    return <RoleEditor key={editing === 'new' ? 'new' : editing.id} role={editing === 'new' ? undefined : editing}
      onCancel={() => setEditing(null)} onSaved={() => setEditing(null)} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Manage reusable roles. Changes apply the next time a role is assigned.</p>
        <Button type="button" className={solidButton} onClick={() => setEditing('new')}><Plus aria-hidden className="size-3.5" /> New role</Button>
      </div>
      <Card>
        <ul className="divide-y">
          {roles.map(role => (
            <RoleRow key={role.id} role={role} onEdit={() => setEditing(role)} onError={setError} />
          ))}
          {!roles.length && <li className="px-4 py-3.5 text-[13px] text-muted-foreground">No roles yet. Create one with New role.</li>}
        </ul>
      </Card>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}

function RoleRow({ role, onEdit, onError }: { role: RoleTemplate; onEdit(): void; onError(message: string): void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    setDeleting(true); setError(''); onError('');
    try { await relay().deleteRole(role.id); setConfirmDelete(false); }
    catch (e) { const message = errorText(e); setError(message); onError(message); }
    finally { setDeleting(false); }
  };
  return (
    <li className="flex items-center gap-2 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[13px] font-medium">{role.title}{role.builtIn && <span className="rounded-full border px-2 py-0.5 text-[11px] font-normal">Built-in</span>}{role.adHoc && <span className="rounded-full border px-2 py-0.5 text-[11px] font-normal">Ad hoc</span>}</span>
        <span className="block truncate text-xs text-muted-foreground">{role.responsibilities ? `Owns: ${role.responsibilities}` : role.instructions || 'No instructions yet.'}{role.handoffTargets.length ? ` · Hands off to: ${role.handoffTargets.join(', ')}` : ''}</span>
      </span>
      <Button type="button" variant="ghost" className="h-8 min-w-8 px-0" aria-label={`Edit ${role.title}`} title="Edit" onClick={onEdit}><Pencil aria-hidden className="size-4" /></Button>
      <Button type="button" variant="ghost" className="h-8 min-w-8 px-0 hover:text-danger" aria-label={`Delete ${role.title}`} title="Delete template; assigned agents keep their role" onClick={() => setConfirmDelete(true)}><Trash2 aria-hidden className="size-4" /></Button>
      {confirmDelete && (
        <Modal title="Delete role?" onClose={() => { if (!deleting) setConfirmDelete(false); }}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} disabled={deleting} onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={deleting} onClick={() => void remove()}>{deleting ? 'Deleting…' : 'Delete'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">This deletes the {role.title} template. Agents already using it keep their role.</p>
          {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        </Modal>
      )}
    </li>
  );
}

function RoleEditor({ role, onCancel, onSaved }: { role?: RoleTemplate; onCancel(): void; onSaved(role: RoleTemplate): void }) {
  const skills = useApp(s => s.skills);
  const roles = useApp(s => s.roles);
  const [draft, setDraft] = useState<RoleInput>(() => role ? { ...role } : { title: '', instructions: '', defaultSkills: [], permissions: 'standard', handoffTargets: [] });
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const sharedSkills = skills.filter(s => s.status === 'active' && !s.ownerAgentId);
  const otherRoles = roles.filter(r => r.id !== role?.id);
  const set = (patch: Partial<RoleInput>) => setDraft(d => ({ ...d, ...patch }));

  const submit = async () => {
    setPending(true); setError('');
    try { const saved = await relay().saveRole(draft, role?.id); onSaved(saved); }
    catch (e) { setError(errorText(e)); }
    finally { setPending(false); }
  };
  const permissionHint = PERMISSION_OPTIONS.find(p => p.value === draft.permissions)?.hint;

  return (
    <form className="flex flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!pending) void submit(); }}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="role-title" className="text-[13px] font-medium">Title</label>
        <Input id="role-title" className={textField} autoFocus required maxLength={80} value={draft.title} onChange={e => set({ title: e.target.value })} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="role-instructions" className="text-[13px] font-medium">Instructions</label>
        <Textarea id="role-instructions" className={cn(textField, 'min-h-24 resize-y leading-normal')} value={draft.instructions} onChange={e => set({ instructions: e.target.value })} placeholder="How should an agent in this role work?" />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="role-responsibilities" className="text-[13px] font-medium">Responsibilities</label>
        <Textarea id="role-responsibilities" className={cn(textField, 'min-h-16 resize-y leading-normal')} maxLength={2000} value={draft.responsibilities ?? ''} onChange={e => set({ responsibilities: e.target.value })} placeholder="What this role owns and delivers, e.g. messaging, copy and visitor-journey review" />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="role-hands-off" className="text-[13px] font-medium">Hands off</label>
        <Textarea id="role-hands-off" className={cn(textField, 'min-h-16 resize-y leading-normal')} maxLength={2000} value={draft.handsOff ?? ''} onChange={e => set({ handsOff: e.target.value })} placeholder="Work this role leaves to others, e.g. page implementation goes to engineering" />
        <p className="text-xs text-muted-foreground">Agents use these to decide what to keep and what to hand off. They guide routing; they don't restrict tools.</p>
      </div>

      <Card>
        <div className="flex flex-col divide-y">
          <div className="flex items-center gap-3 px-4 py-3.5">
            <span className="min-w-0 flex-1 text-[13px] font-medium">Preferred runtime</span>
            <SelectField aria-label="Role runtime" className="w-48" value={draft.preferredRuntime ?? ''}
              options={[{ value: '', label: 'Keep agent runtime' }, ...(Object.keys(RUNTIME_INFO) as RuntimeKind[]).filter(k => !RUNTIME_INFO[k].comingSoon).map(k => ({ value: k, label: RUNTIME_INFO[k].title }))]}
              onValueChange={v => set({ preferredRuntime: (v || undefined) as RuntimeKind | undefined, preferredModel: undefined })} />
          </div>
          <div className="flex items-center gap-3 px-4 py-3.5">
            <label htmlFor="role-model" className="min-w-0 flex-1 text-[13px] font-medium">Preferred model</label>
            <Input id="role-model" className={cn(textField, 'w-48')} value={draft.preferredModel ?? ''} placeholder="Runtime default" onChange={e => set({ preferredModel: e.target.value || undefined })} />
          </div>
          <div className="flex items-center gap-3 px-4 py-3.5">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">Permissions</span>
              {permissionHint && <span className="block text-xs text-muted-foreground">{permissionHint}</span>}
            </span>
            <SelectField aria-label="Role permissions" className="w-48" value={draft.permissions}
              options={PERMISSION_OPTIONS.map(p => ({ value: p.value, label: p.label }))}
              onValueChange={v => set({ permissions: v as RoleInput['permissions'] })} />
          </div>
        </div>
      </Card>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Pre-authorized handoff targets · {draft.handoffTargets.length}</h3>
        <p className="text-xs text-muted-foreground">Agents in this role can message or hand off tasks to these roles without asking for approval each time.</p>
        <Card>
          <ul className="divide-y">
            {otherRoles.length ? otherRoles.map(target => {
              const checked = draft.handoffTargets.some(t => t.toLowerCase() === target.title.toLowerCase());
              return (
                <li key={target.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                    <Checkbox checked={checked} onCheckedChange={v => set({
                      handoffTargets: v
                        ? [...draft.handoffTargets.filter(t => t.toLowerCase() !== target.title.toLowerCase()), target.title]
                        : draft.handoffTargets.filter(t => t.toLowerCase() !== target.title.toLowerCase()),
                    })} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{target.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{target.instructions || 'Can receive messages and task handoffs from this role.'}</span>
                    </span>
                  </label>
                </li>
              );
            }) : <li className="px-4 py-3.5 text-[13px] text-muted-foreground">Create another role to configure pre-authorized handoff routes.</li>}
          </ul>
        </Card>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Default skills · {draft.defaultSkills.length}/{MAX_AGENT_SKILLS}</h3>
        <p className="text-xs text-muted-foreground">Choose installed, shared skills. Suggestions follow your skill autonomy setting.</p>
        <Card>
          <ul className="divide-y">
            {sharedSkills.length ? sharedSkills.map(skill => (
              <li key={skill.id}>
                <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                  <Checkbox checked={draft.defaultSkills.includes(skill.id)} disabled={!draft.defaultSkills.includes(skill.id) && draft.defaultSkills.length >= MAX_AGENT_SKILLS}
                    onCheckedChange={v => set({ defaultSkills: v ? [...draft.defaultSkills, skill.id] : draft.defaultSkills.filter(id => id !== skill.id) })} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">{skill.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{skill.description}</span>
                  </span>
                </label>
              </li>
            )) : <li className="px-4 py-3.5 text-[13px] text-muted-foreground">No shared skills installed yet. Add skills from the Skills library, then select them here.</li>}
            {draft.defaultSkills.filter(id => !sharedSkills.some(s => s.id === id)).map(id => (
              <li key={id}>
                <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                  <Checkbox checked onCheckedChange={() => set({ defaultSkills: draft.defaultSkills.filter(s => s !== id) })} />
                  <span className="text-[13px]">Unavailable skill: {id} — uncheck to remove</span>
                </label>
              </li>
            ))}
          </ul>
        </Card>
      </section>

      <p className="text-xs text-muted-foreground">Saving updates the reusable template. Existing agents keep their current role until you select the template again.</p>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" className={ghostButton} disabled={pending} onClick={onCancel}>Back</Button>
        <Button type="submit" className={solidButton} disabled={pending || !draft.title.trim()}>{pending ? 'Saving…' : 'Save template'}</Button>
      </div>
    </form>
  );
}
