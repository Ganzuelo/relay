import { useEffect, useState } from 'react';
import type { AppState } from '../../shared/types';
import { api, Icon, type IconName } from '../lib/ui';
import { Select, Toggle } from './controls';
import { Modal } from './Modal';
import { RolesSettings } from './Roles';

type Section = 'general' | 'roles' | 'computer' | 'updates';
const SECTIONS: { id: Section; label: string; icon: IconName }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'roles', label: 'Roles', icon: 'person-add' },
  { id: 'computer', label: 'Computer', icon: 'display' },
  { id: 'updates', label: 'Updates', icon: 'cloud-download' },
];

export function SettingsDialog({ state, onClose }: { state: AppState; onClose(): void }) {
  const [section, setSection] = useState<Section>('general');
  return (
    <Modal className="settings" onClose={onClose} ariaLabel="Relay settings">
      <nav className="settings__nav" aria-label="Settings sections">
        {SECTIONS.map(s => (
          <button key={s.id} className={'settings__nav-item' + (section === s.id ? ' is-selected' : '')} onClick={() => setSection(s.id)}>
            <Icon name={s.icon} size={16} /><span>{s.label}</span>
          </button>
        ))}
      </nav>
      <div className="settings__content">
        <button className="settings__close icon-button icon-button--ghost" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        <h2 className="settings__title">{SECTIONS.find(s => s.id === section)!.label}</h2>
        {section === 'general' && <General state={state} />}
        {section === 'roles' && <RolesSettings state={state} />}
        {section === 'computer' && <Computer state={state} />}
        {section === 'updates' && <Updates />}
      </div>
    </Modal>
  );
}

function General({ state }: { state: AppState }) {
  const s = state.settings;
  const [name, setName] = useState(s.userName);
  return (
    <div className="settings__sections">
      <section className="settings-section">
        <h3 className="settings-section__title">Account</h3>
        <div className="settings-card">
          <div className="settings-row settings-row--account">
            <span className="account-badge">{(s.userName || '?').slice(0, 1).toUpperCase()}</span>
            <span className="settings-row__stack">
              <input className="field field--bare" value={name} aria-label="Your name" onChange={e => setName(e.target.value)}
                onBlur={() => name.trim() && name !== s.userName && api().updateSettings({ userName: name.trim() })} />
              <span className="text-secondary">Local profile · data stays on this computer</span>
            </span>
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
      <section className="settings-section">
        <h3 className="settings-section__title">Interactive answers</h3>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-row__stack"><span>Let agents answer with interactive views</span><span className="text-secondary">Charts, calculators and explorable diagrams when they work better than text. Views run in a sandbox with no internet access.</span></span>
            <Toggle ariaLabel="Interactive answers" checked={s.intelligentUi !== false} onChange={intelligentUi => api().updateSettings({ intelligentUi })} />
          </div>
        </div>
      </section>
      <section className="settings-section">
        <h3 className="settings-section__title">Appearance</h3>
        <div className="settings-card">
          <div className="settings-row"><span>Theme</span><Select ariaLabel="Theme" value="dark" options={[{ value: 'dark', label: 'Dark' }]} onChange={() => {}} /></div>
          <div className="settings-row"><span>Accent</span>
            <Select ariaLabel="Accent" value={s.accent} options={[{ value: 'bot', label: 'Agent color' }, { value: 'blue', label: 'Blue' }]} onChange={accent => api().updateSettings({ accent })} />
          </div>
          <div className="settings-row"><span>Check Spelling While Typing</span>
            <Toggle ariaLabel="Check Spelling While Typing" checked={s.spellcheck} onChange={spellcheck => api().updateSettings({ spellcheck })} />
          </div>
        </div>
      </section>
    </div>
  );
}

function Computer({ state }: { state: AppState }) {
  const [checking, setChecking] = useState(false);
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
      <div><button className="pill-button" disabled={checking} onClick={recheck}>{checking ? 'Checking…' : 'Check again'}</button></div>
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
