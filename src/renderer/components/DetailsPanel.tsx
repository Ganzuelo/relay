import { useEffect, useRef, useState } from 'react';
import type { AppState, Bot, HexColor, Message, RuntimeKind } from '../../shared/types';
import { AVATAR_COLORS, AVATAR_SHAPES, DEFAULT_AVATAR_SHAPE, isHexColor, normalizeHex, PERMISSION_OPTIONS, RUNTIME_INFO } from '../../shared/types';
import { api, Avatar, Icon, inkColor } from '../lib/ui';
import { Select } from './controls';
import { usesAccount } from '../lib/providers';
import { BotAvatar } from './BotAvatar';
import { SkillsTab } from './Skills';
import { RolePicker } from './Roles';
import { ModelSelect } from './ModelSelect';
import { RoutinesTab } from './Routines';
import { Modal } from './Modal';

type Tab = 'details' | 'routines' | 'skills' | 'library' | 'computer';

interface Props { state: AppState; bot: Bot; messages: Message[]; onOpenConnect(): void; onBrowseSkills(): void; onViewSkill(id: string): void; onChoosePrimary(mode: 'intro' | 'choose'): void }

export function DetailsPanel({ state, bot, messages, onOpenConnect, onBrowseSkills, onViewSkill, onChoosePrimary }: Props) {
  const [tab, setTab] = useState<Tab>('details');
  const [editingAvatar, setEditingAvatar] = useState(false);
  return (
    <aside className="details">
      <div className="details__top" />
      <div className="details__identity">
        <button className={'details__avatar' + (editingAvatar ? ' is-editing' : '')} aria-label="Edit agent avatar" onClick={() => setEditingAvatar(v => !v)}>
          <BotAvatar bot={bot} messages={messages} size={64} followPointer={!editingAvatar} />
          <span className="details__avatar-edit"><Icon name="pencil" size={14} /></span>
        </button>
        {editingAvatar ? <AvatarEditor bot={bot} onClose={() => setEditingAvatar(false)} /> : (
          <>
            <InlineEdit className="details__name" ariaLabel="Agent name" value={bot.name} placeholder="Name" onSave={name => name && api().updateBot(bot.id, { name })} />
            <RolePicker key={bot.id} state={state} bot={bot} />
            <div className="tabs" role="tablist">
              {(['details', 'routines', 'skills', 'library', 'computer'] as Tab[]).map(t => (
                <button key={t} role="tab" aria-selected={tab === t} className={'tab' + (tab === t ? ' is-selected' : '')} onClick={() => setTab(t)}>
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {!editingAvatar && (
        <div className="details__body">
          {tab === 'details' && <DetailsTab state={state} bot={bot} onOpenConnect={onOpenConnect} onChoosePrimary={onChoosePrimary} />}
          {tab === 'skills' && <SkillsTab state={state} bot={bot} onBrowse={onBrowseSkills} onView={onViewSkill} />}
          {tab === 'routines' && <RoutinesTab state={state} bot={bot} />}
          {tab === 'library' && <LibraryTab messages={messages} />}
          {tab === 'computer' && <ComputerTab bot={bot} />}
        </div>
      )}
    </aside>
  );
}

function InlineEdit({ value, placeholder, onSave, className, ariaLabel }: { value: string; placeholder: string; onSave(v: string): void; className: string; ariaLabel: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) { setDraft(value); setTimeout(() => ref.current?.select()); } }, [editing, value]);
  if (!editing) return <button className={className + (value ? '' : ' is-empty')} aria-label={ariaLabel} onClick={() => setEditing(true)}>{value || placeholder}</button>;
  const commit = () => { setEditing(false); if (draft.trim() !== value) onSave(draft.trim()); };
  return (
    <input ref={ref} className={className + ' is-editing'} aria-label={ariaLabel} value={draft} placeholder={placeholder} maxLength={40}
      onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false); }} />
  );
}

function AvatarEditor({ bot, onClose }: { bot: Bot; onClose(): void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  const set = (patch: Partial<Bot['avatar']>) => api().updateBot(bot.id, { avatar: { ...bot.avatar, ...patch } });
  const customColor = isHexColor(bot.avatar.color) ? bot.avatar.color : null;
  const isCustom = customColor !== null;
  const [customOpen, setCustomOpen] = useState(isCustom);
  return (
    <div className="avatar-editor">
      <div className="avatar-editor__tabs">
        <span className="tab is-selected">Agent</span>
        <button className="avatar-editor__reset" onClick={() => set({ shape: DEFAULT_AVATAR_SHAPE })}>Reset</button>
      </div>
      <div className="avatar-editor__shapes">
        {AVATAR_SHAPES.map(shape => (
          <button key={shape} aria-label={`${shape} character shape`} className={'shape-option' + (bot.avatar.shape === shape ? ' is-selected' : '')} onClick={() => set({ shape })}>
            <Avatar avatar={{ shape, color: bot.avatar.color }} size={34} />
          </button>
        ))}
      </div>
      <div className="avatar-editor__colors">
        {AVATAR_COLORS.map(color => (
          <button key={color} aria-label={`${color[0].toUpperCase() + color.slice(1)} character color`} className={'swatch' + (bot.avatar.color === color ? ' is-selected' : '')}
            style={{ background: inkColor(color) }} onClick={() => set({ color })} />
        ))}
        <button aria-label="Custom character color" title="Custom color" aria-expanded={customOpen}
          className={'swatch swatch--custom' + (isCustom ? ' is-selected' : '')}
          style={customColor ? { background: customColor } : undefined} onClick={() => setCustomOpen(o => !o)} />
      </div>
      {customOpen && <CustomColor value={customColor} onCommit={color => set({ color })} />}
    </div>
  );
}

/** Hex entry plus the system color picker. Typing commits on Enter/blur; the picker previews while dragging and commits on close. */
function CustomColor({ value, onCommit }: { value: HexColor | null; onCommit(c: HexColor): void }) {
  const [text, setText] = useState((value ?? '').replace('#', ''));
  const [preview, setPreview] = useState<HexColor | null>(value);
  const picker = useRef<HTMLInputElement>(null);
  const parsed = normalizeHex(text);
  const invalid = text.length > 0 && !parsed;

  useEffect(() => { setText((value ?? '').replace('#', '')); setPreview(value); }, [value]);
  useEffect(() => {
    const el = picker.current; if (!el) return;
    const commit = () => { const c = normalizeHex(el.value); if (c) onCommit(c); };
    el.addEventListener('change', commit);
    return () => el.removeEventListener('change', commit);
  }, [onCommit]);

  const commitText = () => { if (parsed && parsed !== value) onCommit(parsed); };
  return (
    <div className="custom-color">
      <span className="custom-color__preview" style={{ background: preview ?? parsed ?? 'transparent' }} />
      <label className={'custom-color__field' + (invalid ? ' is-invalid' : '')}>
        <span className="text-tertiary">#</span>
        <input aria-label="Custom color hex" placeholder="1884fc" maxLength={7} spellCheck={false} value={text}
          onChange={e => { const v = e.target.value.replace(/[^0-9a-f#]/gi, '').replace(/^#/, ''); setText(v); const c = normalizeHex(v); if (c) setPreview(c); }}
          onBlur={commitText} onKeyDown={e => { if (e.key === 'Enter') commitText(); }} />
      </label>
      <label className="custom-color__picker" title="Pick a color">
        <Icon name="pencil" size={12} />
        <input ref={picker} type="color" aria-label="Pick a custom color" value={preview ?? parsed ?? '#1884fc'}
          onChange={e => { const c = normalizeHex(e.target.value); if (c) { setPreview(c); setText(c.slice(1)); } }} />
      </label>
    </div>
  );
}

function DetailsTab({ state, bot, onOpenConnect, onChoosePrimary }: { state: AppState; bot: Bot; onOpenConnect(): void; onChoosePrimary(mode: 'intro' | 'choose'): void }) {
  const [instructions, setInstructions] = useState(bot.instructions ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [changingModel, setChangingModel] = useState(false);
  useEffect(() => { setInstructions(bot.instructions ?? ''); setConfirmDelete(false); setChangingModel(false); }, [bot.id]);
  const info = RUNTIME_INFO[bot.runtime];
  const busy = bot.status === 'working' || bot.status === 'waiting';
  const ready = runtimeReady(state, bot.runtime);

  return (
    <div className="details-tab">
      <section className="settings-section">
        <h3 className="settings-section__title">Agent</h3>
        <div className="settings-card">
          {/* Runtime and model change only through the dialog: a switch starts a fresh task (see ChangeModelDialog). */}
          <div className="settings-row">
            <span className="settings-row__stack"><span>Model</span><span className="text-secondary">{info.title} · {bot.model ?? 'Default'}</span></span>
            <button className="pill-button pill-button--small" disabled={busy} title={busy ? `${bot.name} is working. Stop it first.` : undefined} onClick={() => setChangingModel(true)}>Change…</button>
          </div>
          {!ready.ok && (
            <div className="settings-row settings-row--note">
              <span className="text-tertiary">{ready.detail}</span>
              <button className="pill-button pill-button--small" onClick={onOpenConnect}>Set up</button>
            </div>
          )}
          <div className="settings-row"><span>Permissions</span><Select ariaLabel="Agent permissions" disabled={busy} value={bot.permissions ?? 'standard'} options={PERMISSION_OPTIONS} onChange={permissions => api().updateBot(bot.id, { permissions })} /></div>
          {info.kind === 'agent' && (
            <div className="settings-row">
              <span>Folder</span>
              <button className="combo" disabled={busy} title={bot.cwd} onClick={async () => { const dir = await api().chooseDirectory(); if (dir) api().updateBot(bot.id, { cwd: dir }); }}>
                <span className="combo__value">{bot.cwd ? bot.cwd.split(/[\\/]/).pop() : 'Choose…'}</span>
                <Icon name="chevron-down" size={12} />
              </button>
            </div>
          )}
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">{bot.role ? 'Additional instructions' : 'Instructions'}</h3>
        {bot.role && <details className="role-instructions"><summary>From {bot.role.title}</summary><p>{bot.role.instructions || 'This role has no instructions yet. Edit its template in Settings > Roles.'}</p></details>}
        <textarea className="field field--area" disabled={busy} aria-label="Agent instructions" value={instructions} placeholder={`How should ${bot.name} work? Role, tone, standards…`}
          onChange={e => setInstructions(e.target.value)} onBlur={() => instructions !== (bot.instructions ?? '') && api().updateBot(bot.id, { instructions })} />
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Session</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="text-secondary">{bot.sessionRef ? `${info.title} session ${bot.sessionRef.slice(0, 8)}…` : 'No session yet'}</span>
            <button className="pill-button pill-button--small" disabled={busy || !bot.sessionRef} onClick={() => api().resetSession(bot.id)}><Icon name="pencil-square" size={14} /> New session</button>
          </div>
        </div>
      </section>
      <div className="details-tab__danger">
        {state.settings.primaryAgentId === bot.id ? (
          // Grok Bot: the primary Bot can't be deleted, only replaced.
          <>
            <span className="text-secondary">{bot.name} is your primary agent.</span>
            <button className="pill-button pill-button--small" onClick={() => onChoosePrimary('choose')}><Icon name="arrow-left-right" size={14} /> Replace with a different agent</button>
          </>
        ) : confirmDelete ? (
          <>
            <span className="text-secondary">Delete {bot.name} and its chat history?</span>
            <button className="pill-button pill-button--small" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button className="pill-button pill-button--small pill-button--danger" onClick={() => api().deleteBot(bot.id)}>Delete</button>
          </>
        ) : (
          <>
            <button className="text-button" onClick={() => api().setPrimaryAgent(bot.id)}><Icon name="star" size={14} /> Make primary agent</button>
            <button className="text-button text-button--danger" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={14} /> Delete agent</button>
          </>
        )}
      </div>
      {changingModel && <ChangeModelDialog state={state} bot={bot} onClose={() => setChangingModel(false)} />}
    </div>
  );
}

/** Switching runtime/model keeps the agent's setup but starts a fresh task: the old model's conversation isn't carried over. */
function ChangeModelDialog({ state, bot, onClose }: { state: AppState; bot: Bot; onClose(): void }) {
  const [runtime, setRuntime] = useState<RuntimeKind>(bot.runtime);
  const [model, setModel] = useState<string | undefined>(runtime === bot.runtime ? bot.model : undefined);
  const [error, setError] = useState('');
  const ready = runtimeReady(state, runtime);
  const provider = state.providers[runtime as keyof typeof state.providers];
  const account = runtime === 'codex' ? state.accounts.openai : state.accounts[runtime as keyof typeof state.accounts];
  // Keyed by connection so a model list for one runtime never fills in another's.
  const connection = JSON.stringify([bot.id, runtime, provider?.authMode, provider?.baseUrl, provider?.protocol, provider?.hasKey, provider?.status, account?.signedIn, account?.email, account?.registrationId, account?.planEnabled]);
  const unchanged = runtime === bot.runtime && model === bot.model;
  const save = () => api().updateBot(bot.id, { runtime, model }).then(onClose, e => setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  return (
    <Modal className="confirm-dialog change-model" onClose={onClose} ariaLabel={`Change ${bot.name}'s model`}>
      <h2 className="confirm-dialog__title">Change {bot.name}'s model</h2>
      <p className="confirm-dialog__text">{bot.name} keeps its role, instructions, skills, memories and extensions. Switching starts a new task from the current checkpoint; the conversation so far stays in Task sessions but isn't carried over.</p>
      <div className="settings-card">
        <div className="settings-row">
          <span>Runtime</span>
          <Select value={runtime} ariaLabel="Runtime"
            options={(Object.keys(RUNTIME_INFO) as RuntimeKind[]).map(k => ({ value: k, label: RUNTIME_INFO[k].title, disabled: RUNTIME_INFO[k].comingSoon, hint: RUNTIME_INFO[k].comingSoon ? 'Coming soon' : undefined }))}
            onChange={next => { setRuntime(next); setModel(next === bot.runtime ? bot.model : undefined); }} />
        </div>
        {!ready.ok && <div className="settings-row settings-row--note"><span className="text-tertiary">{ready.detail}</span></div>}
        <ModelSelect key={connection} runtime={runtime} model={model} disabled={false} onChange={setModel} />
      </div>
      {error && <p className="confirm-dialog__error" role="alert">{error}</p>}
      <div className="confirm-dialog__actions">
        <button className="pill-button" onClick={onClose}>Cancel</button>
        <button className="pill-button pill-button--primary" disabled={unchanged} onClick={save}>Switch</button>
      </div>
    </Modal>
  );
}

export function runtimeReady(state: AppState, runtime: RuntimeKind): { ok: boolean; detail: string } {
  if (runtime === 'codex' || (runtime === 'openai' && usesAccount(state, 'openai'))) {
    if (!state.runtimes.codex.available) return { ok: false, detail: 'Install Codex to run this Relay ChatGPT connection.' };
    return state.accounts.openai.planEnabled ? { ok: true, detail: '' } : { ok: false, detail: 'Connect ChatGPT to Relay and authorize ChatGPT plan use.' };
  }
  if (runtime === 'claude-code') return state.runtimes.claudeCode.available ? { ok: true, detail: '' } : { ok: false, detail: 'Claude Code CLI not found.' };
  if (usesAccount(state, runtime)) {
    const a = state.accounts[runtime as 'openai' | 'anthropic'];
    return a.signedIn ? { ok: true, detail: '' } : { ok: false, detail: `Not signed in to your ${runtime === 'openai' ? 'ChatGPT' : 'Claude'} account.` };
  }
  const p = state.providers[runtime];
  if (p.status === 'ok') return { ok: true, detail: '' };
  if (runtime === 'anthropic' && !p.hasKey && p.status !== 'error') return { ok: true, detail: '' }; // may use ANTHROPIC_API_KEY / ant login
  return { ok: false, detail: p.hasKey ? 'Connection not verified yet.' : `${RUNTIME_INFO[runtime].title} isn't connected.` };
}

function LibraryTab({ messages }: { messages: Message[] }) {
  const files = messages.filter(m => m.role === 'tool' && /edit|write|file/i.test(m.tool!.name) && m.tool!.status === 'done');
  if (!files.length) return <p className="details__empty">Files this agent creates or edits will show up here.</p>;
  return (
    <div className="library">
      <div className="library__heading">Recent</div>
      {files.slice().reverse().map(m => (
        <div key={m.id} className="library__item" title={m.tool!.detail}>
          <Icon name="file-text" size={14} />
          <span>{m.tool!.detail.split(/[\\/]/).pop() || m.tool!.detail}</span>
        </div>
      ))}
    </div>
  );
}

/** Placeholder: watching an agent's computer isn't built yet. The working folder is set in the Details tab. */
function ComputerTab({ bot }: { bot: Bot }) {
  return (
    <div className="computer">
      <div className="computer__screen">
        <Icon name="display" size={24} />
        <span className="chip">Coming soon</span>
        <div className="text-tertiary">Watch {bot.name}'s screen while it works.</div>
      </div>
      <div className="computer__caption">{bot.name}'s screen</div>
    </div>
  );
}
