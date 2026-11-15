import { Textarea } from '../../components/ui/textarea';
import { Button } from '../../components/ui/button';
import { RadioChoice, RadioGroup } from '../../components/ui/radio-group';
// Starting a task in a project: pick an agent, write the first message. As in the old app, startProjectTask gives the
// agent a fresh task bound to the project (it needs a trusted local folder and an agent that isn't running), then
// the message goes to that task. A busy agent is refused by the main process; its message is shown here.
import { useCallback, useEffect, useId, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { Project } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, Switch, ghostButton, solidButton, textField } from '../../components/controls';
import { AgentAvatar, Dot } from '../../components/identity';
import { hasRelayTools, useConnections } from '../agents/runtime';
import { Page } from '../../components/Page';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { STATE_LABEL, agentState } from '../../state/tasks';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';

type Trust = 'checking' | 'trusted' | 'untrusted' | 'unknown';

/** Whether the project's saved folder trust still matches its folder, as the main process judges it. */
function useFolderTrust(project: Project) {
  const [trust, setTrust] = useState<Trust>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const check = useCallback(async () => {
    try { setTrust((await relay().listProjects()).find(p => p.id === project.id)?.folderTrustValid ? 'trusted' : 'untrusted'); }
    // Starting the task still checks; its error says what to do.
    catch { setTrust('unknown'); }
  }, [project.id]);
  // A moved folder or a trust change elsewhere (the old app, project settings) changes the revision.
  useEffect(() => { setTrust('checking'); void check(); }, [check, project.path, project.folderTrustRevision]);
  /** Asks in a native dialog; "Not now" leaves the folder untrusted. */
  const confirm = async () => {
    setBusy(true); setError('');
    try { await relay().confirmProjectTrust(project.id); await check(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return { trust, busy, error, confirm };
}

const draftKey = (agentId: string, taskId: string) => `relay-draft:${agentId}:${taskId}`;

export function NewTask({ project }: { project: Project }) {
  const id = useId();
  const agents = useApp(s => s.bots);
  const primaryId = useApp(s => s.settings.primaryAgentId);
  // The old app started project tasks on the primary agent, so it is the default here.
  const [agentId, setAgentId] = useState(() => (agents.some(a => a.id === primaryId) ? primaryId! : agents[0]?.id ?? ''));
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [failedAgent, setFailedAgent] = useState('');
  const [starting, setStarting] = useState(false);
  const { trust, busy: trusting, error: trustError, confirm } = useFolderTrust(project);
  const remote = !!project.location;
  const agent = agents.find(a => a.id === agentId);
  const mcpConnections = useApp(s => s.mcpConnections);
  const runtimeConnections = useConnections();
  const [grant, setGrant] = useState(true);
  const sshConnection = remote ? mcpConnections.find(c => c.id === project.location!.connectionId) : undefined;
  const hasAccess = !!(agent && sshConnection && agent.mcpConnectionIds?.includes(sshConnection.id));
  const supported = agent ? hasRelayTools(runtimeConnections, agent.runtime) : false;

  const start = async () => {
    if (!agent) { setError('Choose an agent.'); return; }
    if (!text.trim()) { setError('Write the first message.'); return; }
    setStarting(true); setError(''); setFailedAgent('');
    // Remote tasks run through the project's SSH connection; starting one needs the agent granted first,
    // and that grant is explicit here, never silent.
    if (remote) {
      try {
        if (!sshConnection) throw new Error(`${project.name}'s SSH connection is missing. Set it up again in Project settings.`);
        if (!sshConnection.enabled) throw new Error(`${project.name}'s SSH connection is turned off. Turn it on in Project settings.`);
        if (!hasAccess && !grant) { setStarting(false); setError(`Give ${agent.name} access to ${project.name} to start this task, or pick an agent that already has it.`); return; }
        if (!hasAccess) await relay().setAgentMcpConnection(agent.id, sshConnection.id, true);
      } catch (e) { setStarting(false); setError(errorText(e)); setFailedAgent(agent.id); return; }
    }
    let taskId: string;
    try { taskId = (await relay().startProjectTask(project.id, agent.id)).sessionId; }
    catch (e) { setStarting(false); setError(errorText(e)); setFailedAgent(agent.id); return; }
    try { await relay().submitPrompt(agent.id, text.trim()); }
    catch {
      // The task exists now, so retrying here would start another. Its composer picks the message up as a draft instead.
      try { localStorage.setItem(draftKey(agent.id, taskId), text); } catch { /* The message is lost only if storage is unavailable. */ }
    }
    navigate({ feature: 'projects', id: project.id, sub: taskId });
  };

  if (remote) {
    return (
      <Page title="New task" subtitle={project.name}>
        <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!starting) void start(); }}>
          <p className="max-w-prose text-[13px] text-muted-foreground">
            {project.name} is on another computer ({project.path}). The agent works there over SSH: every command asks for approval,
            Relay takes no checkpoints of the server, and only one agent writes at a time.
          </p>
          {!sshConnection && <p role="alert" className="text-[13px] text-danger">{project.name}'s SSH connection is missing. Set it up again in Project settings.</p>}
          {sshConnection && !sshConnection.enabled && <p role="alert" className="text-[13px] text-danger">Its SSH connection is turned off. Turn it on in Project settings.</p>}
          <Card>
            <div className="flex flex-col gap-5 p-5">
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-[13px] font-medium">Agent</legend>
                {!agents.length && <p className="text-[13px] text-muted-foreground">No agents yet. Add one in Agents first.</p>}
                <RadioGroup aria-label="Agent" value={agentId} disabled={starting} onValueChange={next => { setAgentId(next); setError(''); setFailedAgent(''); }} className="flex flex-col gap-1">
                  {agents.map(a => {
                    const state = agentState(a);
                    const busy = a.status === 'working' || a.status === 'waiting';
                    const access = !!(sshConnection && a.mcpConnectionIds?.includes(sshConnection.id));
                    return (
                      <RadioChoice key={a.id} value={a.id} className={cn('flex cursor-pointer items-center gap-3 rounded-sm border px-3 py-2 data-[state=checked]:border-ring data-[state=checked]:bg-accent', starting && 'cursor-default opacity-50')}>
                        <AgentAvatar avatar={a.avatar} size={28} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium">{a.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{busy ? 'Busy: stop it or wait before starting' : !hasRelayTools(runtimeConnections, a.runtime) ? 'Runtime can\u2019t use remote projects' : access ? 'Has SSH access to this project' : 'No SSH access yet'}</span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground"><Dot state={state} className="size-1.5" />{STATE_LABEL[state]}</span>
                      </RadioChoice>
                    );
                  })}
                </RadioGroup>
              </fieldset>
              {agent && sshConnection && !hasAccess && (
                <div className="flex items-center gap-3 rounded-sm border px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">Give {agent.name} SSH access to {project.name}</span>
                    <span className="block text-xs text-muted-foreground">Full shell access on the server as your SSH user, with approval for every command. You can take it back in Project settings.</span>
                  </span>
                  <Switch on={grant} label={`Give ${agent.name} SSH access to ${project.name}`} disabled={starting} onChange={setGrant} />
                </div>
              )}
              {agent && !supported && <p className="text-[13px] text-muted-foreground">{agent.name}'s runtime can't use Relay's tools, so it can't work on a remote project. Switch what runs this agent first.</p>}
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-message`} className="text-[13px] font-medium">First message</label>
                <Textarea id={`${id}-message`} className={cn(textField, 'min-h-28 resize-y leading-normal')} rows={5} maxLength={16000} value={text} disabled={starting}
                  placeholder={agent ? `What should ${agent.name} do in ${project.name}?` : 'What should the agent do?'}
                  onChange={e => { setText(e.target.value); if (error && !failedAgent) setError(''); }} />
              </div>
            </div>
          </Card>
          {error && (
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <p role="alert" className="min-w-0 flex-1 text-danger">{error}</p>
              {failedAgent && <Button variant="outline" size="default" type="button" className={ghostButton} onClick={() => navigate({ feature: 'agents', id: failedAgent })}>Open {agents.find(a => a.id === failedAgent)?.name ?? 'agent'}</Button>}
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button variant="default" size="default" type="submit" className={solidButton} disabled={starting || !agents.length || !sshConnection?.enabled}>{starting ? 'Starting…' : 'Start task'}</Button>
            <Button variant="outline" size="default" type="button" className={ghostButton} disabled={starting} onClick={() => navigate({ feature: 'projects', id: project.id })}>Cancel</Button>
          </div>
        </form>
      </Page>
    );
  }

  const blocked = trust === 'untrusted' || trust === 'checking';
  return (
    <Page title="New task" subtitle={project.name}>
      <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!starting && !blocked) void start(); }}>
        {trust === 'untrusted' && (
          <div className="flex flex-wrap items-start gap-3 rounded-md border bg-card p-4 text-[13px]">
            <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">This folder isn’t trusted</p>
              <p className="mt-0.5 text-muted-foreground">Tasks in {project.name} need its folder trusted first. Relay asks you to confirm.</p>
              {trustError && <p role="alert" className="mt-1.5 text-danger">{trustError}</p>}
            </div>
            <Button variant="outline" size="default" type="button" className={ghostButton} disabled={trusting} onClick={() => void confirm()}>Trust folder…</Button>
          </div>
        )}

        <Card>
          <div className="flex flex-col gap-5 p-5">
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-[13px] font-medium">Agent</legend>
              {!agents.length && <p className="text-[13px] text-muted-foreground">No agents yet. Add one in Agents first.</p>}
              <RadioGroup aria-label="Agent" value={agentId} disabled={starting} onValueChange={next => { setAgentId(next); setError(''); setFailedAgent(''); }} className="flex flex-col gap-1">
                {agents.map(a => {
                  const state = agentState(a);
                  const busy = a.status === 'working' || a.status === 'waiting';
                  return (
                    <RadioChoice key={a.id} value={a.id} className={cn('flex cursor-pointer items-center gap-3 rounded-sm border px-3 py-2 data-[state=checked]:border-ring data-[state=checked]:bg-accent', starting && 'cursor-default opacity-50')}>
                      <AgentAvatar avatar={a.avatar} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{a.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{busy ? `${a.label ? `${a.label} · ` : ''}Busy: stop it or wait before starting` : a.label || 'Agent'}</span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground"><Dot state={state} className="size-1.5" />{STATE_LABEL[state]}</span>
                    </RadioChoice>
                  );
                })}
              </RadioGroup>
            </fieldset>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-message`} className="text-[13px] font-medium">First message</label>
              <Textarea id={`${id}-message`} className={cn(textField, 'min-h-28 resize-y leading-normal')} rows={5} maxLength={16000} value={text} disabled={starting}
                placeholder={agent ? `What should ${agent.name} do in ${project.name}?` : 'What should the agent do?'}
                onChange={e => { setText(e.target.value); if (error && !failedAgent) setError(''); }} />
            </div>
          </div>
        </Card>

        {error && (
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            <p role="alert" className="min-w-0 flex-1 text-danger">{error}</p>
            {failedAgent && <Button variant="outline" size="default" type="button" className={ghostButton} onClick={() => navigate({ feature: 'agents', id: failedAgent })}>Open {agents.find(a => a.id === failedAgent)?.name ?? 'agent'}</Button>}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button variant="default" size="default" type="submit" className={solidButton} disabled={starting || blocked || !agents.length}>{starting ? 'Starting…' : 'Start task'}</Button>
          <Button variant="outline" size="default" type="button" className={ghostButton} disabled={starting} onClick={() => navigate({ feature: 'projects', id: project.id })}>Cancel</Button>
        </div>
      </form>
    </Page>
  );
}
