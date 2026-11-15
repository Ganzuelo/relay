// Introduces the primary agent once, when there is a team to coordinate and none is primary yet.
import { useMemo, useState } from 'react';
import { relay } from '../../bridge';
import { ghostButton, solidButton } from '../../components/controls';
import { AgentAvatar } from '../../components/identity';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { saveSettings } from '../settings/rows';

export function PrimaryAgentIntro() {
  const agents = useApp(s => s.bots);
  const onboarded = useApp(s => s.settings.onboarded);
  const primaryIntroSeen = useApp(s => s.settings.primaryIntroSeen);
  const primaryId = useApp(s => s.settings.primaryAgentId);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = useMemo(() => [...agents].sort((a, b) => b.lastActivityAt - a.lastActivityAt), [agents]);
  const hasPrimary = agents.some(a => a.id === primaryId);
  const shouldShow = !!onboarded && !primaryIntroSeen && agents.length >= 2 && !hasPrimary;
  if (!shouldShow || dismissed) return null;

  const close = () => {
    setDismissed(true);
    void saveSettings({ primaryIntroSeen: true }).catch(() => {});
  };
  const run = async (action: () => Promise<string>) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const id = await action();
      navigate({ feature: 'agents', id });
      close();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };

  return (
    <Modal title="Introducing your primary agent" onClose={close}
      footer={<>
        <span className="flex-1" />
        <Button type="button" variant="outline" className={ghostButton} disabled={busy} onClick={close}>Not now</Button>
        <Button type="button" className={solidButton} disabled={busy} onClick={() => void run(async () => (await relay().createPrimaryAgent()).id)}>Create primary agent</Button>
      </>}>
      <p className="text-[13px] leading-normal">Your main point of contact. It coordinates work with your other agents, handing parts of a request to the agent whose role fits and bringing the results back to you.</p>
      <div className="mt-5 flex flex-col gap-1.5">
        <p className="text-[13px] font-medium">Choose an existing agent</p>
        <div className="flex flex-col gap-1">
          {candidates.map(agent => (
            <Button key={agent.id} type="button" variant="ghost" disabled={busy} className={cn('h-auto min-h-10 justify-start gap-2.5 px-2.5 py-1.5 text-left')}
              onClick={() => void run(async () => { await relay().setPrimaryAgent(agent.id); return agent.id; })}>
              <AgentAvatar avatar={agent.avatar} size={28} />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{agent.name}</span>
              {agent.label && <span className="truncate text-xs text-muted-foreground">{agent.label}</span>}
            </Button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
    </Modal>
  );
}
