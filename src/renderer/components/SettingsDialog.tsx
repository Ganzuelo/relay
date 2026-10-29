import { useEffect, useState } from 'react';
import type { AppState } from '../../shared/types';
import { api, Icon, type IconName } from '../lib/ui';
import { playChime } from '../lib/sound';
import { Select, Toggle } from './controls';
import { Modal } from './Modal';
import { RolesSettings } from './Roles';
import { BotAvatar } from './BotAvatar';
import { UserAvatarPicker } from './UserAvatar';
import { MemorySettings } from './Memory';
import { ConnectDialog } from './ConnectApps';
import { SkillBrowser } from './Skills';
import { SandboxDebug } from './SandboxDebug';
import { CaptureShortcutSetting } from './Tickets';
import { SshSettings } from './SshConnections';
import { FONT_OPTIONS } from '../lib/appearance';

export type SettingsSection = 'general' | 'appearance' | 'models' | 'extensions' | 'skills' | 'roles' | 'memory' | 'computer' | 'ssh' | 'updates';
type Section = SettingsSection;
const SECTIONS: { id: Section; label: string; icon: IconName }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'appearance', label: 'Appearance', icon: 'display' },
  { id: 'models', label: 'Models', icon: 'cpu' },
  { id: 'extensions', label: 'Extensions', icon: 'plug' },
  { id: 'skills', label: 'Skills', icon: 'cube' },
  { id: 'roles', label: 'Roles', icon: 'person-add' },
  { id: 'memory', label: 'Memory', icon: 'brain' },
  { id: 'computer', label: 'Computer', icon: 'display' },
  { id: 'ssh', label: 'SSH', icon: 'server' },
  { id: 'updates', label: 'Updates', icon: 'cloud-download' },
];

/**
 * Sections that are also standalone dialogs. Here they render without their dialog header and close button and
 * manage their own scrolling (a fixed search row above a scrolling list), under the same page header as the rest.
 */
const PANES = new Set<Section>(['models', 'extensions', 'skills']);

export function SettingsDialog({ state, onClose, onChoosePrimary, onViewSkill, initialSection }: { state: AppState; onClose(): void; onChoosePrimary?(mode: 'intro' | 'choose'): void; onViewSkill?(id: string): void; initialSection?: Section }) {
  const [section, setSection] = useState<Section>(initialSection ?? 'general');
  const pane = PANES.has(section);
  return (
    <Modal className="settings" onClose={onClose} ariaLabel="Relay settings">
      <nav className="settings__nav" aria-label="Settings sections">
        {SECTIONS.map(s => (
          <button key={s.id} className={'settings__nav-item' + (section === s.id ? ' is-selected' : '')} onClick={() => setSection(s.id)}>
            <Icon name={s.icon} size={16} /><span>{s.label}</span>
          </button>
        ))}
      </nav>
      {/* Every section: the same page header and close button, then its content (a scrolling body, or a pane). */}
      <div className="settings__content">
        <button className="settings__close icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        <header className="settings__header"><h2 className="settings__title">{SECTIONS.find(s => s.id === section)!.label}</h2></header>
        {pane ? (
          <div className="settings__pane" key={section}>
            {section === 'models' && <ConnectDialog embedded state={state} view="providers" onClose={onClose} />}
            {section === 'extensions' && <ConnectDialog embedded state={state} view="connectors" onClose={onClose} />}
            {section === 'skills' && <SkillBrowser embedded state={state} onClose={onClose} onView={id => onViewSkill?.(id)} />}
          </div>
        ) : (
          <div className="settings__body" key={section}>
            {section === 'general' && <General state={state} onChoosePrimary={onChoosePrimary} />}
            {section === 'appearance' && <Appearance state={state} />}
            {section === 'roles' && <RolesSettings state={state} />}
            {section === 'memory' && <MemorySettings state={state} />}
            {section === 'computer' && <Computer state={state} />}
            {section === 'ssh' && <SshSettings state={state} />}
            {section === 'updates' && <Updates />}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The primary agent (Grok Bot's "primary Bot") and whether it may delegate without asking. */
function PrimarySettings({ state, onChoose }: { state: AppState; onChoose(mode: 'intro' | 'choose'): void }) {
  const s = state.settings;
  const primary = state.bots.find(b => b.id === s.primaryAgentId);
  return (
    <section className="settings-section">
      <h3 className="settings-section__title">Primary agent</h3>
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-row__stack">
            {primary ? <span className="primary-setting"><BotAvatar bot={primary} size={20} />{primary.name}</span> : <span>None</span>}
            <span className="text-secondary">Your main point of contact. It coordinates work with your other agents.</span>
          </span>
          <button className="pill-button pill-button--small" onClick={() => onChoose(primary ? 'choose' : 'intro')}>{primary ? 'Change' : 'Set up'}</button>
        </div>
        <div className="settings-row">
          <span className="settings-row__stack"><span>Delegate without asking</span><span className="text-secondary">Your primary agent can hand work to other agents without an approval each time. Specialist contact follows the task collaboration setting below. Turning this off preserves primary-agent delegation approvals.</span></span>
          <Toggle ariaLabel="Delegate without asking" checked={s.primaryDelegation !== false} onChange={primaryDelegation => api().updateSettings({ primaryDelegation })} />
        </div>
        <div className="settings-row"><span className="settings-row__stack"><span>Collaborate within authorized tasks</span><span className="text-secondary">Enabled by default. Agents can work together within your task. File, connector and execution approvals still apply. Turn off to approve new contacts.</span></span>
          <Toggle ariaLabel="Collaborate within authorized tasks" checked={s.taskCollaboration === 'authorized-task'} onChange={enabled => api().updateSettings({ taskCollaboration: enabled ? 'authorized-task' : 'new-contact' })} />
        </div>
      </div>
    </section>
  );
}

function General({ state, onChoosePrimary }: { state: AppState; onChoosePrimary?(mode: 'intro' | 'choose'): void }) {
  const s = state.settings;
  const [name, setName] = useState(s.userName);
  const [org, setOrg] = useState(s.userOrg ?? '');
  const [photoError, setPhotoError] = useState('');
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">Account</h3>
        <div className="settings-card">
          <div className="settings-row settings-row--account">
            <UserAvatarPicker settings={s} onError={setPhotoError} />
            <span className="settings-row__stack">
              <span className="account-summary__name">{s.userName || 'Your name'}</span>
              {s.userOrg && <span className="text-secondary">{s.userOrg}</span>}
              {photoError ? <span className="text-danger">{photoError}</span>
                : s.userAvatar?.image && <button className="text-button account-summary__remove" onClick={() => api().updateSettings({ userAvatar: { color: s.userAvatar!.color } })}>Remove photo</button>}
            </span>
          </div>
          <div className="settings-row">
            <span>Name</span>
            <input className="field field--wide" value={name} aria-label="Your name" placeholder="Your name" onChange={e => setName(e.target.value)}
              onBlur={() => { if (name.trim() && name.trim() !== s.userName) api().updateSettings({ userName: name.trim() }); else setName(s.userName); }}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          </div>
          <div className="settings-row">
            <span>Organization</span>
            <input className="field field--wide" value={org} aria-label="Organization" placeholder="Company or team"
              onChange={e => setOrg(e.target.value)} onBlur={() => org.trim() !== (s.userOrg ?? '') && api().updateSettings({ userOrg: org.trim() })}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          </div>
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Skills</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>When agents find skills for their role</span><span className="text-secondary">Agents look for skills when you give them a label. Skills agents write themselves always wait for your approval.</span></span>
            <Select ariaLabel="Skill autonomy" value={s.skillAutonomy ?? 'suggest'} onChange={skillAutonomy => api().updateSettings({ skillAutonomy })}
              options={[{ value: 'suggest', label: 'Suggest them' }, { value: 'auto-trusted', label: 'Add trusted ones' }]} />
          </div>
        </div>
      </section>
      {onChoosePrimary && <PrimarySettings state={state} onChoose={onChoosePrimary} />}
      <section className="settings-section">
        <h3 className="settings-section__title">Notifications</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Play a sound</span><span className="text-secondary">A short chime for agent pings and approval requests when Relay is unfocused.</span></span>
            <span className="settings-row__controls">
              <button className="text-button" onClick={playChime}>Preview</button>
              <Toggle ariaLabel="Notification sound" checked={s.notificationSound !== false}
                onChange={notificationSound => { api().updateSettings({ notificationSound }); if (notificationSound) playChime(); }} />
            </span>
          </div>
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Tickets</h3>
        <div className="settings-card">
          <CaptureShortcutSetting settings={s} />
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Interactive answers</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Let agents answer with interactive views</span><span className="text-secondary">Charts, calculators and explorable diagrams when they work better than text. Views run in a sandbox with no internet access.</span></span>
            <Toggle ariaLabel="Interactive answers" checked={s.intelligentUi !== false} onChange={intelligentUi => api().updateSettings({ intelligentUi })} />
          </div>
        </div>
      </section>
    </div>
  );
}

function Appearance({ state }: { state: AppState }) {
  const s = state.settings;
  const knownFont = FONT_OPTIONS.some(f => f.value === (s.fontFamily ?? ''));
  const [custom, setCustom] = useState(!knownFont);
  const [family, setFamily] = useState(s.fontFamily ?? '');
  const [error, setError] = useState('');
  const saveFont = () => {
    const value = family.trim();
    if (!value) { setError('Enter the name of an installed font.'); return; }
    setError('');
    api().updateSettings({ fontFamily: value }).catch(() => setError('Could not save the font. Try again.'));
  };
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">Theme</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Color mode</span><span className="text-secondary">System follows your computer’s appearance.</span></span>
            <Select ariaLabel="Theme" value={s.theme ?? 'dark'} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }]}
              onChange={theme => api().updateSettings({ theme })} />
          </div>
          <div className="settings-row"><span>Accent</span>
            <Select ariaLabel="Accent" value={s.accent} options={[{ value: 'bot', label: 'Agent color' }, { value: 'blue', label: 'Blue' }]} onChange={accent => api().updateSettings({ accent })} />
          </div>
          <div className="settings-row"><span>Check Spelling While Typing</span>
            <Toggle ariaLabel="Check Spelling While Typing" checked={s.spellcheck} onChange={spellcheck => api().updateSettings({ spellcheck })} />
          </div>
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Font</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>App font</span><span className="text-secondary">Applies to the interface and conversations. Code keeps its monospace font.</span></span>
            <Select ariaLabel="App font" value={custom ? '__custom' : s.fontFamily ?? ''}
              options={[...FONT_OPTIONS, { value: '__custom', label: 'Custom font…' }]}
              onChange={value => { setCustom(value === '__custom'); setError(''); if (value !== '__custom') { setFamily(value); api().updateSettings({ fontFamily: value }); } }} />
          </div>
          {custom && <div className="settings-row appearance-font-row">
            <label className="settings-row__stack" htmlFor="custom-font"><span>Font family</span><span className="text-secondary">Enter a font installed on this computer. Unavailable fonts use the system default.</span></label>
            <div className="appearance-font-controls">
              <input id="custom-font" className="field field--wide" aria-describedby={error ? 'font-error' : undefined} aria-invalid={!!error} value={family} maxLength={100} placeholder="e.g. Aptos" onChange={e => setFamily(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveFont(); }} />
              <button className="pill-button pill-button--small" onClick={saveFont}>Apply</button>
            </div>
          </div>}
        </div>
        {error && <p id="font-error" className="text-danger" role="alert">{error}</p>}
        <div className="appearance-preview"><span className="text-secondary">Font preview</span><p>The quick brown fox jumps over the lazy dog.</p><span>ABCDEFGHIJKLMNOPQRSTUVWXYZ · 0123456789</span></div>
      </section>
    </div>
  );
}

function Computer({ state }: { state: AppState }) {
  const [checking, setChecking] = useState(false);
  const [sandboxAvailable, setSandboxAvailable] = useState(false);
  useEffect(() => {
    let mounted = true;
    void api().sandboxAvailable().then(available => { if (mounted) setSandboxAvailable(available); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  const recheck = async () => { setChecking(true); try { await api().detectRuntimes(); } finally { setChecking(false); } };
  const rows = [
    { name: 'Claude Code', r: state.runtimes.claudeCode, help: 'Install Claude Code and sign in with `claude`.' },
    { name: 'Codex', r: state.runtimes.codex, help: 'Install the Codex CLI and sign in with `codex login`.' },
  ];
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">Agents on this computer</h3>
        <div className="settings-card">
          {rows.map(({ name, r, help }) => (
            <div key={name} className="settings-row">
              <span className="settings-row__stack">
                <span>{name}</span>
                <span className="text-secondary">{r.available ? r.version : (r.detail ? `${r.detail}. ${help}` : 'Not checked yet')}</span>
              </span>
              <span className={r.available ? 'text-success' : 'text-tertiary'}>{r.available ? 'Detected' : 'Not found'}</span>
            </div>
          ))}
        </div>
        <p className="settings-section__note">Agents run on this computer with your own sign-in. Agents ask you before running commands or editing files.</p>
      </section>
      <div><button className="pill-button" disabled={checking} onClick={recheck}><Icon name="refresh-cw" size={14} /> {checking ? 'Checking…' : 'Check again'}</button></div>
      {sandboxAvailable && <SandboxDebug />}
    </div>
  );
}

function Updates() {
  const [version, setVersion] = useState('');
  useEffect(() => { setVersion(import.meta.env.VITE_APP_VERSION ?? '0.1.0'); }, []);
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">Version</h3>
        <div className="settings-card">
          <div className="settings-row"><span>Relay</span><span className="text-secondary">{version}</span></div>
        </div>
        <p className="settings-section__note">This build updates from its source folder. Run <code>npm run build</code> after pulling changes.</p>
      </section>
    </div>
  );
}
