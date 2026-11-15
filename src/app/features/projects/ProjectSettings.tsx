// Project settings in the new renderer. For a remote (SSH) project this is where its own copy of the server
// details, its remote folder, connection test and per-agent SSH access live — the backing connection is
// project infrastructure, never a plugin. Local projects get name and instructions here; folder trust and
// worktree settings stay with their existing flows.
import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { InstructionFilePolicy, Project, SshHostKey } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { cn } from '../../lib/cn';
import { SelectField } from '../../components/ui/select';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { HostKeyConfirm, RemoteFolderBrowser, SshAgentAccess, SshConnectionStatus, SshServerFields, type SshServer } from './ssh';

const POLICIES: { value: InstructionFilePolicy; label: string }[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'allow', label: 'Allow' },
  { value: 'never', label: 'Never' },
];

export function ProjectSettings({ project }: { project: Project }) {
  const connections = useApp(s => s.mcpConnections);
  const remote = !!project.location;
  const connection = remote ? connections.find(c => c.id === project.location!.connectionId) : undefined;

  const [name, setName] = useState(project.name);
  const [folder, setFolder] = useState(project.path);
  const [server, setServer] = useState<SshServer>(connection?.ssh ?? { host: '' });
  const [instructions, setInstructions] = useState(project.instructions);
  const [policy, setPolicy] = useState<InstructionFilePolicy>(project.instructionFilePolicy);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [hostKey, setHostKey] = useState<{ host: string; keys: SshHostKey[] } | null>(null);
  const [afterTrust, setAfterTrust] = useState<'save' | 'test'>('save');
  const [trusting, setTrusting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  const serverChanged = !!connection && JSON.stringify(server) !== JSON.stringify(connection.ssh ?? { host: '' });
  const dirty = name !== project.name || folder !== project.path || serverChanged || instructions !== project.instructions || policy !== project.instructionFilePolicy;

  const remoteProblem = (): string => {
    if (remote && !connection) return 'The SSH connection for this project is unavailable.';
    if (remote && !server.host.trim()) return 'Enter the remote server host.';
    if (remote && server.port !== undefined && (!Number.isInteger(server.port) || server.port < 1 || server.port > 65535)) return 'Enter an SSH port between 1 and 65535.';
    if (remote && !/^(\/|~\/|~$)/.test(folder.trim())) return 'Enter a remote folder, such as ~/projects/app or /srv/app.';
    if (!name.trim()) return 'Enter a project name.';
    return '';
  };

  const save = async () => {
    const problem = remoteProblem();
    if (problem) { setError(problem); return; }
    setSaving(true); setError(''); setSaved(false); setHostKey(null);
    try {
      let path = folder;
      if (remote) {
        if (serverChanged || folder !== project.path) {
          const check = await relay().checkSshProject(server, folder);
          if ('hostKey' in check) { setAfterTrust('save'); setHostKey(check.hostKey); setSaving(false); return; }
          path = check.path;
        }
        if (serverChanged && connection) await relay().saveMcpConnection({ ...connection, ssh: server }, connection.id);
      }
      await relay().updateProject(project.id, { name: name.trim(), path, instructions, instructionFilePolicy: policy });
      if (remote && connection && (path !== project.path || serverChanged)) void relay().testMcpConnection(connection.id).catch(() => {});
      setFolder(path); setSaved(true);
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };

  const test = async () => {
    const problem = remoteProblem();
    if (problem) { setTested({ ok: false, text: problem }); return; }
    setTested(null); setHostKey(null);
    try {
      const check = await relay().checkSshProject(server, folder);
      if ('hostKey' in check) { setAfterTrust('test'); setHostKey(check.hostKey); return; }
      setTested({ ok: true, text: `Connected to ${check.path}` });
      if (!serverChanged && connection && check.path === project.path) void relay().testMcpConnection(connection.id).catch(() => {});
    } catch (e) { setTested({ ok: false, text: errorText(e) }); }
  };

  const trustServer = async (fingerprint: string) => {
    setTrusting(true); setError('');
    try { await relay().trustSshServer(server, fingerprint); setHostKey(null); }
    catch (e) { setError(errorText(e)); setTrusting(false); return; }
    setTrusting(false);
    await (afterTrust === 'test' ? test() : save());
  };

  const remove = async () => {
    setRemoving(true); setError('');
    try { await relay().removeProject(project.id); navigate({ feature: 'projects' }); }
    catch (e) { setError(errorText(e)); setRemoving(false); }
  };

  const setEnabled = async (enabled: boolean) => {
    if (!connection) return;
    setError('');
    try { await relay().saveMcpConnection({ ...connection, enabled }, connection.id); }
    catch (e) { setError(errorText(e)); }
  };

  return (
    <Page title="Project settings" subtitle={project.name}
      actions={<Button type="button" className={ghostButton} onClick={() => navigate({ feature: 'projects', id: project.id })}><ArrowLeft aria-hidden className="size-3.5" /> Overview</Button>}>
      <div className="flex max-w-160 flex-col gap-5">
        <Card title="General">
          <div className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ps-name" className="text-[13px] font-medium">Name</label>
              <Input id="ps-name" className={textField} value={name} maxLength={40} disabled={saving} onChange={e => { setName(e.target.value); setSaved(false); }} />
            </div>
            {remote && connection && <SshServerFields value={server} disabled={saving} onChange={next => { setServer(next); setHostKey(null); setTested(null); setSaved(false); }} />}
            {remote && !connection && <p role="alert" className="text-[13px] text-danger">This project's SSH connection is missing. Its server can't be edited until it's set up again.</p>}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ps-folder" className="text-[13px] font-medium">{remote ? 'Remote folder' : 'Folder'}</label>
              <div className="flex items-center gap-2">
                <Input id="ps-folder" className={cn(textField, 'flex-1')} value={folder} disabled={saving || !remote} spellCheck={false} placeholder={remote ? '~/projects/app' : undefined}
                  onChange={e => { setFolder(e.target.value); setHostKey(null); setTested(null); setSaved(false); }} />
                {remote && <Button type="button" className={ghostButton} disabled={saving || !connection || !server.host.trim()} onClick={() => setBrowsing(true)}>Browse…</Button>}
              </div>
              <p className="text-xs text-muted-foreground">{remote ? 'SSH commands run here. Server files aren\u2019t moved.' : 'Folder changes for local projects stay with the trust flow on the project page.'}</p>
            </div>
            {hostKey && (
              <div className="rounded-md border p-4">
                <p className="mb-2 text-[13px] font-medium">Confirm this server</p>
                <HostKeyConfirm scan={hostKey} busy={trusting} error={error} onTrust={fp => void trustServer(fp)} />
              </div>
            )}
            {remote && connection && (
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-[13px]">Connection turned on</span>
                <Switch on={connection.enabled} label={`Turn on ${project.name}'s SSH connection`} disabled={saving} onChange={next => void setEnabled(next)} />
              </div>
            )}
            {dirty && (
              <div className="flex items-center gap-2">
                <Button type="button" className={solidButton} disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
                <Button type="button" className={ghostButton} disabled={saving} onClick={() => { setName(project.name); setFolder(project.path); setServer(connection?.ssh ?? { host: '' }); setInstructions(project.instructions); setPolicy(project.instructionFilePolicy); setError(''); setHostKey(null); }}>Cancel</Button>
              </div>
            )}
            {saved && !dirty && <p className="text-[13px] text-muted-foreground">Saved.</p>}
          </div>
        </Card>

        {remote && (
          <Card title="Connection">
            <div className="p-5">
              {connection
                ? <SshConnectionStatus connection={connection} />
                : <p className="text-[13px] text-muted-foreground">This project's SSH connection is missing.</p>}
              {tested && <p role={tested.ok ? undefined : 'alert'} className={cn('mt-2 text-[13px]', tested.ok ? 'text-muted-foreground' : 'text-danger')}>{tested.text}</p>}
              {remote && connection && <div className="mt-3"><Button type="button" className={ghostButton} disabled={saving} onClick={() => void test()}>Check server and folder</Button></div>}
            </div>
          </Card>
        )}

        <Card title="Instructions">
          <div className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ps-instructions" className="text-[13px] font-medium">Project instructions</label>
              <Textarea id="ps-instructions" className={cn(textField, 'min-h-20 resize-y leading-normal')} rows={3} maxLength={8000} value={instructions} disabled={saving}
                placeholder="What agents should know when working in this folder" onChange={e => { setInstructions(e.target.value); setSaved(false); }} />
            </div>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">Edit AGENTS.md and CLAUDE.md</span>
                <span className="block text-xs text-muted-foreground">Whether agents may change the instruction files in this folder.</span>
              </span>
              <SelectField aria-label="Edit AGENTS.md and CLAUDE.md" className="w-36" value={policy} disabled={saving} options={POLICIES} onValueChange={v => { setPolicy(v as InstructionFilePolicy); setSaved(false); }} />
            </div>
          </div>
        </Card>

        {remote && (
          <Card title="Agent access">
            <div className="p-5">
              {connection ? <SshAgentAccess connection={connection} /> : <p className="text-[13px] text-muted-foreground">This project's SSH connection is missing, so no agent can be given access.</p>}
            </div>
          </Card>
        )}

        <Card title="Remove">
          <div className="flex items-center gap-3 p-5">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">Remove project</span>
              <span className="block text-xs text-muted-foreground">Removes the project{remote ? ' and its SSH connection' : ''} from Relay. {remote ? 'Files on the server stay where they are.' : 'Its folder, files, branches and Git history stay where they are.'}</span>
            </span>
            {confirmingRemove
              ? <>
                <Button type="button" className={ghostButton} disabled={removing} onClick={() => setConfirmingRemove(false)}>Keep</Button>
                <Button type="button" className={solidButton} disabled={removing} onClick={() => void remove()}>{removing ? 'Removing…' : 'Remove project'}</Button>
              </>
              : <Button type="button" className={ghostButton} onClick={() => setConfirmingRemove(true)}>Remove…</Button>}
          </div>
        </Card>
        {error && !hostKey && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
      {browsing && remote && <RemoteFolderBrowser server={server} start={folder} onPick={next => { setFolder(next); setSaved(false); }} onClose={() => setBrowsing(false)} />}
    </Page>
  );
}
