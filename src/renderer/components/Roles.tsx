import { useRef, useState } from 'react';
import type { AppState, Bot, RoleInput, RoleTemplate, RuntimeKind } from '../../shared/types';
import { MAX_AGENT_SKILLS, PERMISSION_OPTIONS, RUNTIME_INFO } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Modal } from './Modal';
import { Select } from './controls';
import { Menu } from './Menu';

export function RolePicker({ state, bot }: { state: AppState; bot: Bot }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setAnchor(null); trigger.current?.focus(); };
  const assign = async (id: string) => {
    setPending(true); setError('');
    try { await api().assignRole(bot.id, id); }
    catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  };
  return <>
    <button ref={trigger} className={'details__label role-trigger' + (bot.label ? '' : ' is-empty')} aria-label="Assign a Role" aria-haspopup="menu" aria-expanded={!!anchor}
      disabled={pending || bot.status === 'working' || bot.status === 'waiting'} onClick={e => setAnchor(anchor ? null : e.currentTarget)}>
      <span>{bot.label || 'Assign a Role'}</span><Icon name="chevron-down" size={12} />
    </button>
    {anchor && <Menu anchor={anchor} placement="panel-center" width={240} className="role-menu" onClose={close} items={[
      ...state.roles.map(role => ({ label: role.title, trailing: bot.role?.id === role.id ? 'Current' : undefined, onSelect: () => void assign(role.id) })),
      { separator: true },
      { icon: 'plus', label: 'New role', onSelect: () => { setError(''); setCreating(true); } },
    ]} />}
    {error && <p className="skills-tab__error" role="alert">{error}</p>}
    {creating && <Modal className="role-dialog" ariaLabel="New role" onClose={() => setCreating(false)}>
      <div className="role-dialog__content">
        <div className="role-dialog__head"><h2>New role</h2><button className="icon-button icon-button--ghost" aria-label="Close new role" onClick={() => setCreating(false)}><Icon name="close" /></button></div>
        <RoleEditor state={state} initialTitle="" onCancel={() => setCreating(false)} onSaved={role => { setCreating(false); void assign(role.id); }} />
      </div>
    </Modal>}
  </>;
}

export function RolesSettings({ state }: { state: AppState }) {
  const [editing, setEditing] = useState<RoleTemplate | 'new' | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const remove = async (id: string) => {
    setPending(true); setError('');
    try { await api().deleteRole(id); } catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  };
  if (editing) return <RoleEditor key={editing === 'new' ? 'new' : editing.id} state={state} role={editing === 'new' ? undefined : editing}
    initialTitle="" onCancel={() => setEditing(null)} onSaved={() => setEditing(null)} />;
  return <div className="settings__sections">
    <div className="roles-settings__bar"><p className="role-dialog__note">Manage reusable roles. Changes apply the next time a role is assigned.</p>
      <button className="pill-button" onClick={() => setEditing('new')}><Icon name="plus" size={14} /> New role</button></div>
    <div className="settings-card">
      {state.roles.map(role => <div className="role-option" key={role.id}>
        <div className="role-option__main">
          <span className="role-option__title">{role.title}</span>
          <span className="skill-row__desc">{role.responsibilities ? `Owns: ${role.responsibilities}` : role.instructions || 'No instructions yet.'}{role.handoffTargets.length ? ` · Hands off to: ${role.handoffTargets.join(', ')}` : ''}</span>
        </div>
        <button className="icon-button icon-button--ghost" aria-label={`Edit ${role.title}`} disabled={pending} onClick={() => setEditing(role)}><Icon name="pencil" size={14} /></button>
        <button className="icon-button icon-button--ghost" aria-label={`Delete ${role.title}`} title="Delete template; assigned agents keep their role" disabled={pending} onClick={() => void remove(role.id)}><Icon name="trash" size={14} /></button>
      </div>)}
      {!state.roles.length && <p className="roles-settings__empty">No roles yet. Create one with New.</p>}
    </div>
    {error && <p className="skills-tab__error" role="alert">{error}</p>}
  </div>;
}

function RoleEditor({ state, role, initialTitle, onCancel, onSaved }: { state: AppState; role?: RoleTemplate; initialTitle: string; onCancel(): void; onSaved(role: RoleTemplate): void }) {
  const [draft, setDraft] = useState<RoleInput>(() => role ? { ...role } : { title: initialTitle, instructions: '', defaultSkills: [], permissions: 'standard', handoffTargets: [] });
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const skills = state.skills.filter(s => s.status === 'active' && !s.ownerAgentId);
  const otherRoles = state.roles.filter(r => r.id !== role?.id);
  const set = (patch: Partial<RoleInput>) => setDraft(d => ({ ...d, ...patch }));
  return <form className="role-editor" onSubmit={async e => {
    e.preventDefault(); if (pending) return; setPending(true); setError('');
    try { const saved = await api().saveRole(draft, role?.id); onSaved(saved); } catch (e) { setError((e as Error).message); } finally { setPending(false); }
  }}>
    <div className="role-editor__scroll">
      <label className="role-field">Title<input className="field" aria-label="Role title" autoFocus required maxLength={80} value={draft.title} onChange={e => set({ title: e.target.value })} /></label>
      <label className="role-field">Instructions<textarea className="field field--area" aria-label="Role instructions" value={draft.instructions} onChange={e => set({ instructions: e.target.value })} placeholder="How should an agent in this role work?" /></label>
      <label className="role-field">Responsibilities<textarea className="field field--area" aria-label="Role responsibilities" maxLength={2000} value={draft.responsibilities ?? ''} onChange={e => set({ responsibilities: e.target.value })} placeholder="What this role owns and delivers, e.g. messaging, copy and visitor-journey review" /></label>
      <label className="role-field">Hands off<textarea className="field field--area" aria-label="Role hands off" maxLength={2000} value={draft.handsOff ?? ''} onChange={e => set({ handsOff: e.target.value })} placeholder="Work this role leaves to others, e.g. page implementation goes to engineering" /></label>
      <p className="role-dialog__note">Agents use these to decide what to keep and what to hand off. They guide routing; they don't restrict tools.</p>
      <div className="settings-card">
        <div className="settings-row"><span>Preferred runtime</span><Select<RuntimeKind | ''> ariaLabel="Role runtime" value={draft.preferredRuntime ?? ''}
          options={[{ value: '', label: 'Keep agent runtime' }, ...(Object.keys(RUNTIME_INFO) as RuntimeKind[]).filter(k => !RUNTIME_INFO[k].comingSoon).map(k => ({ value: k, label: RUNTIME_INFO[k].title }))]}
          onChange={v => set({ preferredRuntime: v || undefined, preferredModel: undefined })} /></div>
        <label className="settings-row"><span>Preferred model</span><input className="field field--compact" aria-label="Role model" value={draft.preferredModel ?? ''} placeholder="Runtime default" onChange={e => set({ preferredModel: e.target.value })} /></label>
        <div className="settings-row"><span>Permissions</span><Select ariaLabel="Role permissions" value={draft.permissions} options={PERMISSION_OPTIONS} onChange={permissions => set({ permissions })} /></div>
      </div>
      <section className="settings-section"><h3 className="settings-section__title">Pre-authorized handoff targets · {draft.handoffTargets.length}</h3>
        <p className="settings-section__note">Agents in this role can message or hand off tasks to these roles without asking for approval each time.</p>
        <div className="settings-card">{otherRoles.length ? otherRoles.map(targetRole => {
          const checked = draft.handoffTargets.some(t => t.toLowerCase() === targetRole.title.toLowerCase());
          return <label className="role-skill" key={targetRole.id}>
            <input type="checkbox" checked={checked}
              onChange={e => set({
                handoffTargets: e.target.checked
                  ? [...draft.handoffTargets.filter(t => t.toLowerCase() !== targetRole.title.toLowerCase()), targetRole.title]
                  : draft.handoffTargets.filter(t => t.toLowerCase() !== targetRole.title.toLowerCase()),
              })} />
            <span>{targetRole.title}<span className="skill-row__desc">{targetRole.instructions || 'Can receive messages and task handoffs from this role.'}</span></span>
          </label>;
        }) : <p className="role-dialog__note">Create another role to configure pre-authorized handoff routes.</p>}</div>
      </section>
      <section className="settings-section"><h3 className="settings-section__title">Default skills · {draft.defaultSkills.length}/{MAX_AGENT_SKILLS}</h3>
        <p className="settings-section__note">Choose installed, shared skills. Suggestions follow your skill autonomy setting.</p>
        <div className="settings-card">{skills.length ? skills.map(skill => <label className="role-skill" key={skill.id}>
          <input type="checkbox" checked={draft.defaultSkills.includes(skill.id)} disabled={!draft.defaultSkills.includes(skill.id) && draft.defaultSkills.length >= MAX_AGENT_SKILLS}
            onChange={e => set({ defaultSkills: e.target.checked ? [...draft.defaultSkills, skill.id] : draft.defaultSkills.filter(id => id !== skill.id) })} />
          <span>{skill.name}<span className="skill-row__desc">{skill.description}</span></span>
        </label>) : <p className="role-dialog__note">No shared skills installed yet. Add skills from the Skills library, then select them here.</p>}</div>
        {draft.defaultSkills.filter(id => !skills.some(s => s.id === id)).map(id => <label className="role-skill" key={id}><input type="checkbox" checked onChange={() => set({ defaultSkills: draft.defaultSkills.filter(s => s !== id) })} />Unavailable skill: {id} — uncheck to remove</label>)}
      </section>
      <p className="role-dialog__note">Saving updates the reusable template. Existing agents keep their current role until you select the template again.</p>
    </div>
    {error && <p className="skills-tab__error" role="alert">{error}</p>}
    <div className="role-dialog__actions"><button type="button" className="pill-button" disabled={pending} onClick={onCancel}>Back</button><button type="submit" className="pill-button pill-button--primary" disabled={pending || !draft.title.trim()}>{pending ? 'Saving…' : 'Save template'}</button></div>
  </form>;
}

