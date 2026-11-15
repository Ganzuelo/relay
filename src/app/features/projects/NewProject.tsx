import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Button } from '../../components/ui/button';
// Adding a project from a folder on this computer, or from a folder on a server over SSH. Behaviour from the
// old Create project dialog: the folder comes from the system picker (local) or the remote folder browser /
// a typed remote path (SSH) and names the project until a name is typed; names are required, at most 40
// characters and without @; instructions are optional. Consent stays where the old flow had it:
// - Folder trust: the main process asks with a native dialog during createProject. "Not now" still saves the project.
// - Git safe.directory: when Git refuses a repository another account owns, nothing changes until the user presses
//   "Trust repository", which adds it to Git's list and then creates the project.
// - SSH host keys: checking a remote folder on a new server stops to ask for its fingerprint first.
// Not ported: cloning a repository, dropping a folder on the form, and the icon and color picker.
import { useEffect, useId, useState } from 'react';
import { Folder, FolderOpen, Globe } from 'lucide-react';
import type { ProjectInput, SshHostKey, SshServerChoice } from '../../../shared/types';
import { sshServerFromConnection } from '../../../shared/sshConnection';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { HostKeyConfirm, RemoteFolderBrowser, SshConnectionDialog, SshServerFields, type SshServer } from './ssh';
import { SelectField } from '../../components/ui/select';

type Field = 'name' | 'path' | 'instructions' | 'form';
type Errors = Partial<Record<Field, string>>;

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
const nameProblem = (name: string) => (!name.trim() ? 'Enter a name.' : name.includes('@') ? 'Project names can’t contain @.' : '');
/** Which field an error from the main process belongs to (the same matching as the old dialog). */
function errorField(message: string): Field {
  if (/name/i.test(message)) return 'name';
  if (/folder|repository|ENOENT|no such file/i.test(message)) return 'path';
  if (/instructions/i.test(message)) return 'instructions';
  return 'form';
}

export function NewProject() {
  const id = useId();
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  // Git refused the folder's repository because another account owns it (usual on network drives).
  const [untrustedRepo, setUntrustedRepo] = useState(false);
  // Remote (SSH) source: a saved connection, a server offered from other projects or ~/.ssh/config, or typed details.
  const savedConnections = useApp(s => s.sshConnections);
  const [place, setPlace] = useState<'local' | 'remote'>('local');
  const [choices, setChoices] = useState<SshServerChoice[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [manual, setManual] = useState<SshServer>({ host: '' });
  const [useManual, setUseManual] = useState(false);
  const [remoteFolder, setRemoteFolder] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [addingConnection, setAddingConnection] = useState(false);
  const [hostKey, setHostKey] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [trusting, setTrusting] = useState(false);
  useEffect(() => {
    if (place !== 'remote') return;
    let live = true;
    relay().listSshServers().then(list => { if (live) setChoices(list); }, () => { if (live) setChoices([]); });
    return () => { live = false; };
  }, [place]);
  const selectedConnection = savedConnections.find(c => c.id === connectionId) ?? savedConnections[0];
  const chosenChoice = choices.find(c => `${c.label}|${c.server.host}` === connectionId);
  const remoteServer: SshServer | undefined = useManual ? manual : selectedConnection && connectionId !== '' && !chosenChoice ? sshServerFromConnection(selectedConnection) : chosenChoice ? chosenChoice.server : selectedConnection ? sshServerFromConnection(selectedConnection) : undefined;

  const choose = async () => {
    setErrors(e => ({ ...e, path: undefined, form: undefined }));
    try {
      const folder = await relay().chooseDirectory();
      if (!folder) return;
      setPath(folder); setUntrustedRepo(false);
      if (!nameEdited) { setName(folderName(folder).slice(0, 40)); setErrors(e => ({ ...e, name: undefined })); }
    } catch (e) { setErrors(x => ({ ...x, path: errorText(e) })); }
  };

  const create = async () => {
    const local: Errors = { path: path ? undefined : 'Choose a folder.', name: nameProblem(name) || undefined };
    if (local.path || local.name) { setErrors(local); return; }
    setSaving(true); setErrors({}); setUntrustedRepo(false);
    // Asks the folder-trust question in a native dialog before it resolves.
    const input: ProjectInput = { name: name.trim(), path, instructions, instructionFilePolicy: 'ask', icon: 'folder', color: 'black' };
    try {
      const project = await relay().createProject(input);
      navigate({ feature: 'projects', id: project.id });
    } catch (e) {
      setSaving(false);
      const message = errorText(e);
      setUntrustedRepo(/doesn’t trust this repository/.test(message));
      setErrors({ [errorField(message)]: /ENOENT|no such file/i.test(message) ? 'This folder doesn’t exist.' : message });
    }
  };

  const createRemote = async () => {
    const local: Errors = {
      name: nameProblem(name) || undefined,
      path: !/^(\/|~\/|~$)/.test(remoteFolder.trim()) ? 'Enter a remote folder, such as ~/projects/app or /srv/app.' : undefined,
      form: !remoteServer?.host.trim() ? 'Choose an SSH connection or enter the server.' : undefined,
    };
    if (local.name || local.path || local.form) { setErrors(local); return; }
    setSaving(true); setErrors({}); setHostKey(null);
    try {
      const check = await relay().checkSshProject(remoteServer!, remoteFolder.trim());
      if ('hostKey' in check) { setHostKey(check.hostKey); setSaving(false); return; }
      const project = await relay().createSshProject({ name: name.trim(), path: check.path, instructions, instructionFilePolicy: 'ask', icon: 'folder', color: 'black' }, remoteServer!);
      // The check just connected, so mark the connection verified instead of leaving it untested.
      if (project.location) void relay().testMcpConnection(project.location.connectionId).catch(() => {});
      navigate({ feature: 'projects', id: project.id });
    } catch (e) {
      setSaving(false);
      const message = errorText(e);
      setErrors(/^The folder /.test(message) ? { path: message } : { form: message });
    }
  };

  const trustServer = async (fingerprint: string) => {
    if (!remoteServer) return;
    setTrusting(true); setErrors({});
    try { await relay().trustSshServer(remoteServer, fingerprint); setHostKey(null); }
    catch (e) { setErrors({ form: errorText(e) }); setTrusting(false); return; }
    setTrusting(false);
    await createRemote();
  };

  const submit = () => (place === 'remote' ? createRemote() : create());

  const trustRepository = async () => {
    setSaving(true); setErrors({});
    try { await relay().trustRepository(path); }
    catch (e) { setSaving(false); setErrors({ path: errorText(e) }); return; }
    await create();
  };

  const described = (field: Field, hint?: string) => [errors[field] ? `${id}-${field}-error` : '', hint ?? ''].filter(Boolean).join(' ') || undefined;
  const error = (field: Field) => errors[field] && <p id={`${id}-${field}-error`} role="alert" className="text-[13px] text-danger">{errors[field]}</p>;

  return (
    <Page title="New project" subtitle={place === 'remote' ? 'A folder on a server, over SSH' : 'A folder on this computer'}>
      <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!saving) void submit(); }}>
        <div className="flex gap-2" role="group" aria-label="Project location">
          <Button type="button" variant={place === 'local' ? 'default' : 'outline'} className={place === 'local' ? solidButton : ghostButton} aria-pressed={place === 'local'} disabled={saving} onClick={() => setPlace('local')}><Folder aria-hidden className="size-3.5" /> This computer</Button>
          <Button type="button" variant={place === 'remote' ? 'default' : 'outline'} className={place === 'remote' ? solidButton : ghostButton} aria-pressed={place === 'remote'} disabled={saving} onClick={() => setPlace('remote')}><Globe aria-hidden className="size-3.5" /> Remote (SSH)</Button>
        </div>
        <Card>
          <div className="flex flex-col gap-5 p-5">
            {place === 'remote' ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${id}-server`} className="text-[13px] font-medium">SSH connection</label>
                  <SelectField id={`${id}-server`} aria-label="SSH connection" disabled={saving} value={useManual ? '__manual' : connectionId} placeholder="Choose a connection"
                    options={[
                      ...savedConnections.map(c => ({ value: c.id, label: c.displayName })),
                      ...choices.map(c => ({ value: `${c.label}|${c.server.host}`, label: c.detail ? `${c.label} — ${c.detail}` : c.label })),
                      { value: '__manual', label: 'Enter server details…' },
                    ]}
                    onValueChange={v => { setUseManual(v === '__manual'); setConnectionId(v === '__manual' ? '' : v); setHostKey(null); }} />
                  <div>
                    <Button type="button" className={ghostButton} disabled={saving} onClick={() => setAddingConnection(true)}>Add SSH connection</Button>
                  </div>
                </div>
                {useManual && <ManualServer value={manual} disabled={saving} onChange={next => { setManual(next); setHostKey(null); }} />}
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${id}-remote-folder`} className="text-[13px] font-medium">Remote folder</label>
                  <div className="flex items-center gap-2">
                    <Input id={`${id}-remote-folder`} className={cn(textField, 'flex-1')} disabled={saving} spellCheck={false} placeholder="~/projects/app or /srv/app" value={remoteFolder} aria-invalid={!!errors.path} aria-describedby={described('path')}
                      onChange={e => { setRemoteFolder(e.target.value); setHostKey(null); setErrors(x => ({ ...x, path: undefined })); if (!nameEdited && e.target.value) setName(folderName(e.target.value).slice(0, 40)); }} />
                    <Button type="button" className={ghostButton} disabled={saving || !remoteServer?.host.trim()} onClick={() => setBrowsing(true)}>Browse…</Button>
                  </div>
                  {error('path')}
                </div>
                {hostKey && (
                  <div className="rounded-md border p-4">
                    <p className="mb-2 text-[13px] font-medium">Confirm this server</p>
                    <HostKeyConfirm scan={hostKey} busy={trusting} error={errors.form} onTrust={fp => void trustServer(fp)} />
                  </div>
                )}
              </>
            ) : (
            <div className="flex flex-col gap-1.5">
              <span id={`${id}-path-label`} className="text-[13px] font-medium">Folder</span>
              <div className="flex items-center gap-3 rounded-sm border border-dashed px-3 py-2.5">
                <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  {path
                    ? <><span className="block truncate text-[13px]">{folderName(path) || path}</span><span className="block truncate text-xs text-muted-foreground" title={path}>{path}</span></>
                    : <span className="text-[13px] text-muted-foreground">No folder chosen</span>}
                </span>
                <Button variant="outline" size="default" type="button" className={ghostButton} disabled={saving} aria-describedby={described('path')} onClick={() => void choose()}>
                  <FolderOpen aria-hidden className="size-3.75" />{path ? 'Change…' : 'Choose folder…'}
                </Button>
              </div>
              {error('path')}
              {untrustedRepo && (
                <div className="flex flex-wrap items-center gap-3 rounded-sm border px-3 py-2.5 text-[13px]">
                  <p className="min-w-0 flex-1 text-muted-foreground">Trusting it adds this folder to Git’s safe.directory list for your account.</p>
                  <Button variant="outline" size="default" type="button" className={ghostButton} disabled={saving} onClick={() => void trustRepository()}>Trust repository</Button>
                </div>
              )}
            </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Name</label>
              <Input id={`${id}-name`} className={textField} value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off"
                aria-invalid={!!errors.name} aria-describedby={described('name')}
                onChange={e => { setName(e.target.value); setNameEdited(true); setErrors(x => ({ ...x, name: e.target.value.includes('@') ? nameProblem(e.target.value) : undefined })); }} />
              {error('name')}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-instructions`} className="text-[13px] font-medium">Instructions <span className="font-normal text-muted-foreground">(optional)</span></label>
              <Textarea id={`${id}-instructions`} className={cn(textField, 'min-h-20 resize-y leading-normal')} rows={3} maxLength={8000} value={instructions} disabled={saving}
                placeholder="What agents should know when working in this folder" aria-invalid={!!errors.instructions} aria-describedby={described('instructions')}
                onChange={e => setInstructions(e.target.value)} />
              {error('instructions')}
            </div>
          </div>
        </Card>

        <p id={`${id}-trust-note`} className="max-w-prose text-[13px] text-muted-foreground">
          {place === 'remote'
            ? 'Relay connects once to check the folder before adding the project. No commands run on the server. The project keeps its own copy of the connection; agents you grant can then run commands there with your approval.'
            : 'Relay then asks whether to trust this folder. If you trust it, agents on this project can read files here without asking each time. “Not now” still adds the project, and you can trust the folder later.'}
        </p>
        {error('form')}
        <div className="flex items-center gap-2">
          <Button variant="default" size="default" type="submit" className={solidButton} disabled={saving} aria-describedby={`${id}-trust-note`}>{saving ? (place === 'remote' ? 'Checking…' : 'Adding…') : 'Add project'}</Button>
          <Button variant="outline" size="default" type="button" className={ghostButton} disabled={saving} onClick={() => navigate({ feature: 'projects' })}>Cancel</Button>
        </div>
      </form>
      {browsing && remoteServer && <RemoteFolderBrowser server={remoteServer} start={remoteFolder} onClose={() => setBrowsing(false)} onPick={folder => { setRemoteFolder(folder); setErrors(x => ({ ...x, path: undefined })); if (!nameEdited && folder !== '~' && folder !== '/') setName(folderName(folder).slice(0, 40)); }} />}
      {addingConnection && <SshConnectionDialog onClose={() => setAddingConnection(false)} onSaved={saved => { setConnectionId(saved.id); setUseManual(false); setAddingConnection(false); }} />}
    </Page>
  );
}

function ManualServer({ value, disabled, onChange }: { value: SshServer; disabled?: boolean; onChange(next: SshServer): void }) {
  return (
    <div className="flex flex-col gap-4">
      <SshServerFields value={value} disabled={disabled} onChange={onChange} />
    </div>
  );
}
