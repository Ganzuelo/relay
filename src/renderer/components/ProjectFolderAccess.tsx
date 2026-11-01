import { useEffect, useRef, useState } from 'react';
import type { Project, ProjectPatch } from '../../shared/types';
import { Toggle } from './controls';
import { Icon, api } from '../lib/ui';

/** Whether this project's saved folder trust still matches the folder. `null` while a trusted folder is being rechecked. */
export function useProjectFolderTrust(project: Project, folderMissing: boolean) {
  const [checked, setChecked] = useState<boolean | null>(() => project.folderTrust && !folderMissing ? null : false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    if (!project.folderTrust || folderMissing) setChecked(false);
    const check = () => {
      const list = api().listProjects;
      if (!list) { if (live) setChecked(!!project.folderTrust && !folderMissing); return; }
      list().then(projects => {
        if (live) setChecked(!!projects.find(p => p.id === project.id)?.folderTrustValid);
      }, () => { if (live) setChecked(false); });
    };
    void check();
    window.addEventListener('focus', check);
    return () => { live = false; window.removeEventListener('focus', check); };
  }, [project.id, project.path, project.folderTrust?.generation, folderMissing]);
  const act = async (revoke: boolean) => {
    setBusy(true); setNotice('');
    try {
      const saved = await (revoke ? api().revokeProjectTrust(project.id) : api().confirmProjectTrust(project.id));
      const info = (await api().listProjects()).find(p => p.id === project.id);
      setChecked(!!info?.folderTrustValid);
      setNotice(revoke && !saved.folderTrust ? `Trust revoked for ${project.name}.` : info?.folderTrustValid ? `Folder trusted for ${project.name}.` : 'Folder is not trusted.');
    } catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  };
  return { checked, busy, notice, trust: () => act(false), revoke: () => act(true) };
}

export function ProjectFolderAccess({ project, folderMissing }: { project: Project; folderMissing: boolean }) {
  const { checked, busy, notice, trust, revoke } = useProjectFolderTrust(project, folderMissing);
  const status = folderMissing ? 'Needs attention: folder not found' : checked ? 'Trusted by you' : project.folderTrust ? 'Needs attention: confirm this folder again' : 'Not trusted';
  const explanation = folderMissing
    ? 'Relay can’t find this folder on this computer.'
    : checked
      ? 'Agents can read files here without asking. Auto agents can also edit here.'
      : project.folderTrust
        ? 'This folder changed after it was trusted. Confirm it before agents rely on it.'
        : 'Trust this folder before agents read it without asking each time.';
  const tone = folderMissing || checked === false ? ' is-attention' : checked ? ' is-trusted' : '';
  return <div className={'settings-row project-folder-access' + tone}>
    <span className="project-folder-access__shield" aria-hidden><Icon name="shield" size={16} /></span>
    <span className="settings-row__stack">
      <span>{status}{checked && project.folderTrust && <span className="text-secondary"> · {new Date(project.folderTrust.trustedAt).toLocaleDateString()}</span>}</span>
      <span className="text-secondary">{explanation}</span>
      {notice && <span role="status">{notice}</span>}
    </span>
    <span className="settings-row__controls">
      {checked !== true && <button type="button" className="pill-button pill-button--small" disabled={busy || folderMissing || checked === null}
        aria-label={`Trust folder for ${project.name}`} onClick={() => void trust()}>Trust folder…</button>}
      {project.folderTrust && <button type="button" className="pill-button pill-button--small pill-button--danger" disabled={busy}
        aria-label={`Revoke trust for ${project.name}`} onClick={() => void revoke()}>Revoke trust…</button>}
    </span>
  </div>;
}

/** Git projects start with this on. Each coding task then gets its own branch and worktree. */
export function IsolateTasksSetting({ project, folderMissing, commit }: {
  project: Project;
  folderMissing: boolean;
  commit?: (patch: Pick<ProjectPatch, 'isolateAgentTasks' | 'integrationBranch'>) => Promise<unknown>;
}) {
  const [branch, setBranch] = useState(project.integrationBranch ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState(false);
  const skipBlur = useRef(false);
  const on = project.isolateAgentTasks !== false;
  useEffect(() => { setBranch(project.integrationBranch ?? ''); }, [project.integrationBranch]);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1600);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const save = async (patch: { isolateAgentTasks?: boolean; integrationBranch?: string }) => {
    setBusy(true); setNotice(''); setSaved(false);
    try {
      await (commit ?? (next => api().updateProject(project.id, next)))(patch);
      if (patch.integrationBranch !== undefined) setSaved(true);
    } catch (error) {
      setNotice((error as Error).message);
      if (patch.integrationBranch !== undefined) setBranch(project.integrationBranch ?? '');
    } finally { setBusy(false); }
  };
  const showBranch = on || /integration branch/i.test(notice);
  return <div className="settings-stack">
    <div className="settings-row">
      <span className="settings-row__stack">
        <span>Isolate coding tasks in worktrees</span>
        <span className="text-secondary">{on ? 'Each coding task gets its own branch and worktree.' : 'Coding tasks share this folder.'}</span>
      </span>
      <Toggle checked={on} disabled={busy || folderMissing} ariaLabel="Isolate coding tasks in worktrees" onChange={value => void save({ isolateAgentTasks: value })} />
    </div>
    {showBranch && <div className={'settings-row' + (on ? ' is-nested' : '')}>
      <span className="settings-row__stack">
        <span>Integration branch</span>
        <span className="text-secondary">{project.integrationBranch
          ? 'Merges after you confirm. Relay never pushes.'
          : 'Origin’s default or main. Never the checked-out branch.'}</span>
      </span>
      <span className="settings-row__controls project-settings__field">
      {saved && <span className="project-settings__saved" role="status">Saved</span>}
      <input className="field field--compact" aria-label="Integration branch" value={branch} placeholder="main" disabled={busy || folderMissing} spellCheck={false}
        onChange={e => { setBranch(e.target.value); setSaved(false); }}
        onBlur={() => {
          if (skipBlur.current) { skipBlur.current = false; return; }
          if (branch.trim() && branch.trim() !== project.integrationBranch) void save({ integrationBranch: branch.trim() });
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            skipBlur.current = true;
            setBranch(project.integrationBranch ?? '');
            e.currentTarget.blur();
          }
        }} />
      </span>
    </div>}
    {notice && <div className="settings-row"><p className="confirm-dialog__error" role="alert">{notice}</p></div>}
  </div>;
}
