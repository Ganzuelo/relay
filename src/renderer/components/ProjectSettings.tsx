import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction } from 'react';
import type { AppState, DeploymentLink, InstructionFilePolicy, McpConnection, Project, ProjectPatch, SshHostKey } from '../../shared/types';
import { api, Icon } from '../lib/ui';
import { Callout, Select } from './controls';
import { SshFields, type SshServer } from './SshFields';
import { RemoteFolderBrowser } from './RemoteFolderBrowser';
import { ConnectionAccess, HostKeyConfirm } from './McpConnections';
import { DeploymentFields, checkedDeployments } from './ProjectDeployments';
import { IsolateTasksSetting, ProjectFolderAccess } from './ProjectFolderAccess';

const POLICIES: { value: InstructionFilePolicy; label: string }[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'allow', label: 'Allow' },
  { value: 'never', label: 'Never' },
];

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export type ProjectSettingsFocus =
  | 'project-settings-title'
  | 'project-settings-general'
  | 'project-settings-instructions'
  | 'project-settings-folder'
  | 'project-settings-tasks'
  | 'project-settings-access'
  | 'project-settings-links'
  | 'project-settings-remove';

/** Runs project writes one at a time so one section cannot replace another section's newer save. */
export function createProjectSaveQueue() {
  let tail: Promise<void> = Promise.resolve();
  return function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = tail.then(work, work);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}

function useDraft<T>(saved: T, serialize: (value: T) => string): { value: T; setValue: Dispatch<SetStateAction<T>>; adopt(next: T): void } {
  const key = serialize(saved);
  const [value, setValue] = useState(saved);
  const seen = useRef(key);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    if (seen.current === key) return;
    const previous = seen.current;
    seen.current = key;
    setValue(current => serialize(current) === previous ? savedRef.current : current);
  }, [key, serialize]);
  return { value, setValue, adopt(next: T) { seen.current = serialize(next); setValue(next); } };
}

function Heading({ id, title }: { id: string; title: string }) {
  return <h3 id={id} tabIndex={-1} className="settings-section__title">{title}</h3>;
}

function SaveRow({ name, saving, disabled, error, onCancel, onSave }: { name: string; saving: boolean; disabled: boolean; error?: string; onCancel(): void; onSave(): void }) {
  return <>
    {error && <div className="settings-row"><p className="confirm-dialog__error" role="alert">{error}</p></div>}
    <div className="settings-row project-settings__save">
      <span className="settings-row__controls">
        <button type="button" className="pill-button pill-button--small" disabled={saving} aria-label={`Cancel ${name}`} onClick={onCancel}>Cancel</button>
        <button type="button" className="pill-button pill-button--small pill-button--primary" disabled={saving || disabled} aria-label={`Save ${name}`} onClick={onSave}>{saving ? 'Saving…' : 'Save'}</button>
      </span>
    </div>
  </>;
}

type GeneralDraft = { name: string; folder: string; server: SshServer };
const packGeneral = (value: GeneralDraft) => JSON.stringify([value.name, value.folder, value.server.host, value.server.username ?? '', value.server.port ?? '', value.server.identityFile ?? '']);
type InstructionDraft = { instructions: string; policy: InstructionFilePolicy };
const packInstructions = (value: InstructionDraft) => JSON.stringify([value.instructions, value.policy]);
const packLinks = (value: DeploymentLink[]) => JSON.stringify(value);

function remoteProblem(server: SshServer, folder: string, connection: boolean): string {
  if (!connection) return 'The SSH connection for this project is unavailable.';
  if (!server.host.trim()) return 'Enter the remote server host.';
  if (server.port !== undefined && (!Number.isInteger(server.port) || server.port < 1 || server.port > 65535)) return 'Enter an SSH port between 1 and 65535.';
  if (!/^(\/|~\/|~$)/.test(folder.trim())) return 'Enter a remote folder, such as ~/projects/app or /srv/app.';
  return '';
}

function focusSection(id: string) {
  const el = document.getElementById(id);
  el?.scrollIntoView({ block: 'nearest' });
  if (el instanceof HTMLElement) el.focus();
}

export function ProjectSettings({ state, project, folderMissing, connection, busy, perform, enqueue, tile, onChangeIcon, onBack, onRemove, dirtyRef }: {
  state: AppState;
  project: Project;
  folderMissing: boolean;
  connection?: McpConnection;
  busy: boolean;
  perform(action: () => Promise<void>): Promise<void>;
  enqueue: <T>(work: () => Promise<T>) => Promise<T>;
  tile: ReactNode;
  onChangeIcon(anchor: HTMLElement): void;
  onBack(): void;
  onRemove(): void;
  dirtyRef: MutableRefObject<boolean>;
}) {
  const remote = project.location?.type === 'ssh';
  const generalSaved: GeneralDraft = { name: project.name, folder: project.path, server: connection?.ssh ?? { host: '' } };
  const general = useDraft(generalSaved, packGeneral);
  const instructionsSaved: InstructionDraft = { instructions: project.instructions, policy: project.instructionFilePolicy };
  const instructions = useDraft(instructionsSaved, packInstructions);
  const linksSaved = project.deploymentLinks ?? [];
  const links = useDraft(linksSaved, packLinks);
  const generalDirty = packGeneral(general.value) !== packGeneral(generalSaved);
  const instructionsDirty = packInstructions(instructions.value) !== packInstructions(instructionsSaved);
  const linksDirty = packLinks(links.value) !== packLinks(linksSaved);
  dirtyRef.current = generalDirty || instructionsDirty || linksDirty;

  const [generalError, setGeneralError] = useState('');
  const [generalSaving, setGeneralSaving] = useState(false);
  const [hostKey, setHostKey] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [afterTrust, setAfterTrust] = useState<'save' | 'test'>('save');
  const [browsing, setBrowsing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const [instructionError, setInstructionError] = useState('');
  const [instructionSaving, setInstructionSaving] = useState(false);
  const [linksError, setLinksError] = useState('');
  const [linksSaving, setLinksSaving] = useState(false);

  const serverChanged = !!connection && packGeneral({ ...generalSaved, server: general.value.server }) !== packGeneral(generalSaved);
  const generalInvalid = !general.value.name.trim() || !general.value.folder.trim() || (remote && !!remoteProblem(general.value.server, general.value.folder, !!connection));
  const generalReason = !general.value.name.trim() ? 'Enter a project name.' : !general.value.folder.trim() ? 'Enter a project folder.' : remote ? remoteProblem(general.value.server, general.value.folder, !!connection) : '';

  const editGeneral = (next: GeneralDraft) => { general.setValue(next); setHostKey(null); setTested(null); setGeneralError(''); };

  const saveGeneral = async () => {
    setGeneralSaving(true); setGeneralError(''); setHostKey(null);
    try {
      await enqueue(async () => {
        let path = general.value.folder;
        if (remote) {
          const problem = remoteProblem(general.value.server, general.value.folder, !!connection);
          if (problem) throw new Error(problem);
          if (serverChanged || general.value.folder !== project.path) {
            const check = await api().checkSshProject(general.value.server, general.value.folder);
            if ('hostKey' in check) { setAfterTrust('save'); setHostKey(check.hostKey); return; }
            path = check.path;
          }
          if (serverChanged) await api().saveMcpConnection({ ...connection!, ssh: general.value.server }, connection!.id);
        }
        await api().updateProject(project.id, { name: general.value.name, path });
        if (remote && connection && (path !== project.path || serverChanged)) void api().testMcpConnection(connection.id).catch(() => {});
        general.adopt({ ...general.value, folder: path });
      });
    } catch (e) { setGeneralError(cleanError(e)); }
    finally { setGeneralSaving(false); }
  };
  const test = async () => {
    setTesting(true); setTested(null); setGeneralError(''); setHostKey(null);
    try {
      const problem = remoteProblem(general.value.server, general.value.folder, !!connection);
      if (problem) throw new Error(problem);
      const check = await api().checkSshProject(general.value.server, general.value.folder);
      if ('hostKey' in check) { setAfterTrust('test'); setHostKey(check.hostKey); return; }
      setTested({ ok: true, text: `Connected to ${check.path}` });
      if (!serverChanged && check.path === project.path) void api().testMcpConnection(connection!.id).catch(() => {});
    } catch (e) { setTested({ ok: false, text: cleanError(e) }); }
    finally { setTesting(false); }
  };
  const trustServer = async (fingerprint: string) => {
    setGeneralSaving(true); setGeneralError('');
    try { await api().trustSshServer(general.value.server, fingerprint); setHostKey(null); }
    catch (e) { setGeneralError(cleanError(e)); setGeneralSaving(false); return; }
    setGeneralSaving(false);
    await (afterTrust === 'test' ? test() : saveGeneral());
  };

  const saveInstructions = async () => {
    setInstructionSaving(true); setInstructionError('');
    try {
      const patch = { instructions: instructions.value.instructions, instructionFilePolicy: instructions.value.policy };
      await enqueue(() => api().updateProject(project.id, patch));
      instructions.adopt(instructions.value);
    } catch (e) { setInstructionError(cleanError(e)); }
    finally { setInstructionSaving(false); }
  };
  const saveLinks = async () => {
    setLinksSaving(true); setLinksError('');
    try {
      const patch: ProjectPatch = { deploymentLinks: checkedDeployments(links.value) };
      await enqueue(() => api().updateProject(project.id, patch));
      links.adopt(links.value);
    } catch (e) { setLinksError(cleanError(e)); }
    finally { setLinksSaving(false); }
  };

  const generalAlert = generalError || (tested && !tested.ok ? tested.text : '') || (generalDirty && generalReason ? generalReason : '');
  const browse = remote
    ? <button type="button" className="pill-button pill-button--small" disabled={generalSaving || !connection || !general.value.server.host.trim()} onClick={() => setBrowsing(true)}>Browse…</button>
    : <button type="button" className="pill-button pill-button--small" disabled={generalSaving} onClick={() => { void api().chooseDirectory().then(path => { if (path) editGeneral({ ...general.value, folder: path }); }); }}>Browse…</button>;

  return <div className="project-settings">
    <div className="project-settings__header">
      <button type="button" className="text-button project-settings__back" onClick={onBack}><Icon name="chevron-left" size={14} />Overview</button>
      <h2 id="project-settings-title" tabIndex={-1} className="project-settings__title">Project settings</h2>
    </div>
    <div className="settings__sections">
    <section className="settings-section" aria-labelledby="project-settings-general">
      <Heading id="project-settings-general" title="General" />
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-row__stack"><span>Icon and color</span><span className="text-secondary">Changes save immediately.</span></span>
          <span className="settings-row__controls">{tile}<button type="button" className="pill-button pill-button--small" onClick={e => onChangeIcon(e.currentTarget)}>Change</button></span>
        </div>
        <div className="settings-row">
          <span>Name</span>
          <input className="field field--wide" aria-label="Project name" value={general.value.name} maxLength={40} disabled={generalSaving} onChange={e => editGeneral({ ...general.value, name: e.target.value })} />
        </div>
        {remote && <SshFields rows value={general.value.server} onChange={next => editGeneral({ ...general.value, server: next })} disabled={generalSaving || !connection} />}
        <div className="settings-row">
          <span className="settings-row__stack">
            <span>{remote ? 'Remote folder' : 'Folder'}</span>
            <span className="text-secondary">{remote ? 'SSH commands run here. Server files aren’t moved.' : 'New tasks use this folder. Existing workspaces stay put.'}</span>
          </span>
          <span className="settings-row__controls project-settings__field">
            <input className="field field--wide" aria-label="Project location" value={general.value.folder} placeholder={remote ? '~/projects/app' : undefined} disabled={generalSaving} onChange={e => editGeneral({ ...general.value, folder: e.target.value })} />
            {browse}
          </span>
        </div>
        {hostKey && <div className="settings-row"><Callout tone="warn" title="Confirm this server"><HostKeyConfirm scan={hostKey} busy={generalSaving} onTrust={fp => void trustServer(fp)} /></Callout></div>}
        {remote && <div className="settings-row">
          <span className="settings-row__stack"><span>Connection</span><span className="text-secondary">Check this server before saving a new host or folder.</span></span>
          <button type="button" className={'pill-button pill-button--small project-dialog__test' + (tested ? (tested.ok ? ' is-ok' : ' is-error') : '') + (testing ? ' is-busy' : '')} disabled={generalSaving || testing || !connection}
            title={tested?.ok ? tested.text : undefined} aria-live="polite" onClick={() => void test()}>
            <Icon name={testing ? 'refresh-cw' : tested ? (tested.ok ? 'circle-check' : 'circle-alert') : 'plug-zap'} size={14} />
            {testing ? 'Testing…' : tested ? (tested.ok ? 'Connected' : 'Failed') : 'Test connection'}
          </button>
        </div>}
        {!generalDirty && generalAlert && <div className="settings-row"><p className="confirm-dialog__error" role="alert">{generalAlert}</p></div>}
        {generalDirty && <SaveRow name="general" saving={generalSaving} disabled={generalInvalid} error={generalAlert} onCancel={() => { general.adopt(generalSaved); setGeneralError(''); setHostKey(null); setTested(null); }} onSave={() => void saveGeneral()} />}
      </div>
    </section>

    <section className="settings-section" aria-labelledby="project-settings-instructions">
      <Heading id="project-settings-instructions" title="Instructions" />
      <div className="settings-card">
        <div className="settings-row is-block">
          <span className="settings-row__stack">
            <span>Project instructions</span>
            <span className="text-secondary">Agents read these whenever they work in {project.name}, on top of the folder's own AGENTS.md or CLAUDE.md.</span>
          </span>
          <textarea className="field field--area" aria-label="Project instructions" value={instructions.value.instructions} maxLength={8000} disabled={instructionSaving}
            placeholder="What agents should know when working in this folder" onChange={e => { instructions.setValue({ ...instructions.value, instructions: e.target.value }); setInstructionError(''); }} />
        </div>
        <div className="settings-row">
          <span className="settings-row__stack">
            <span>Edit AGENTS.md and CLAUDE.md</span>
            <span className="text-secondary">Whether agents may change the instruction files in this folder.</span>
          </span>
          <Select ariaLabel="Edit AGENTS.md and CLAUDE.md" value={instructions.value.policy} options={POLICIES} disabled={instructionSaving} onChange={v => { instructions.setValue({ ...instructions.value, policy: v as InstructionFilePolicy }); setInstructionError(''); }} />
        </div>
        {instructionsDirty && <SaveRow name="instructions" saving={instructionSaving} disabled={false} error={instructionError} onCancel={() => { instructions.adopt(instructionsSaved); setInstructionError(''); }} onSave={() => void saveInstructions()} />}
      </div>
    </section>

    {!remote && <section className="settings-section" aria-labelledby="project-settings-folder">
      <Heading id="project-settings-folder" title="Folder access" />
      <div className="settings-card"><ProjectFolderAccess project={project} folderMissing={folderMissing} /></div>
    </section>}

    {!remote && <section className="settings-section" aria-labelledby="project-settings-tasks">
      <Heading id="project-settings-tasks" title="Coding tasks" />
      <div className="settings-card"><IsolateTasksSetting project={project} folderMissing={folderMissing} commit={patch => enqueue(() => api().updateProject(project.id, patch))} /></div>
    </section>}

    {remote && <section className="settings-section" aria-labelledby="project-settings-access">
      {connection
        ? <ConnectionAccess state={state} connection={connection} busy={busy} perform={perform} projectOverview headingId="project-settings-access" />
        : <>
          <Heading id="project-settings-access" title="Agent access" />
          <div className="settings-card"><div className="settings-row"><span>This project's SSH connection is missing.</span><button type="button" className="text-button" onClick={() => focusSection('project-settings-general')}>Set it up again in General.</button></div></div>
        </>}
    </section>}

    <section className="settings-section" aria-labelledby="project-settings-links">
      <Heading id="project-settings-links" title="Sites" />
      <div className="settings-card">
        <DeploymentFields projectId={project.id} value={links.value} onChange={next => { links.setValue(next); setLinksError(''); }} disabled={linksSaving} />
        {linksDirty && <SaveRow name="links" saving={linksSaving} disabled={false} error={linksError} onCancel={() => { links.adopt(linksSaved); setLinksError(''); }} onSave={() => void saveLinks()} />}
      </div>
    </section>

    <section className="settings-section" aria-labelledby="project-settings-remove">
      <Heading id="project-settings-remove" title="Remove" />
      <div className="settings-card"><div className="settings-row">
        <span className="settings-row__stack"><span>Remove project</span><span className="text-secondary">This removes the project from Relay. Its folder, files, branches and Git history stay where they are.</span></span>
        <button type="button" className="pill-button pill-button--small pill-button--danger" aria-label="Remove project from Relay" onClick={onRemove}>Remove…</button>
      </div></div>
    </section>
    </div>

    {browsing && remote && <RemoteFolderBrowser server={general.value.server} start={general.value.folder} onPick={next => editGeneral({ ...general.value, folder: next })} onClose={() => setBrowsing(false)} />}
  </div>;
}
