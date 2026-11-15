import { Button } from '../../components/ui/button';
// How agents work together and what they may do on their own. Ported from the old General and Memory settings.
// Memory shows the count and "Delete all" only; the full browser is the Memory section.
import { useId, useRef, useState } from 'react';
import { relay } from '../../bridge';
import { Modal } from '../../components/Modal';
import { Card, ghostButton } from '../../components/controls';
import { AgentAvatar } from '../../components/identity';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { closeSettings, navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { Alert, ChoiceRow, Row, Rows, SwitchRow, saveSettings } from './rows';

function PrimaryAgent() {
  const agents = useApp(s => s.bots);
  const primaryId = useApp(s => s.settings.primaryAgentId);
  const errorId = useId();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const create = async () => {
    if (creating) return;
    setCreating(true); setError('');
    try {
      const agent = await relay().createPrimaryAgent();
      navigate({ feature: 'agents', id: agent.id });
      closeSettings();
    } catch (e) { setError(errorText(e)); }
    finally { setCreating(false); }
  };
  const createButton = (
    <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} disabled={creating} aria-describedby={error ? errorId : undefined} onClick={() => void create()}>
      {creating ? 'Creating…' : 'Create a primary agent'}
    </Button>
  );
  if (!agents.length) {
    return <Row title="Primary agent" hint="Your main point of contact. It coordinates work with your other agents." control={createButton} error={error} errorId={errorId} />;
  }
  return (
    <div>
      <ChoiceRow title="Primary agent" hint="Your main point of contact. It coordinates work with your other agents." value={primaryId}
        onSave={id => relay().setPrimaryAgent(id)}
        choices={agents.map(a => ({ value: a.id, label: a.name, leading: <AgentAvatar avatar={a.avatar} size={24} />, hint: a.label || undefined }))} />
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5">
        {createButton}
      </div>
      <Alert id={errorId} className="px-4 pb-3.5">{error}</Alert>
    </div>
  );
}

/** Saved settings from before the collaboration choice existed have none; the main process reads that as below. */
function collaboration(saved: string | undefined, primaryDelegation: boolean | undefined) {
  if (saved === 'authorized-task' || saved === 'new-contact') return saved;
  return primaryDelegation === false ? 'new-contact' : 'authorized-task';
}

function Memory() {
  const id = useId();
  const on = useApp(s => s.settings.memory) !== false;
  const count = useApp(s => s.memoryCount);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);

  const cancel = () => { setConfirming(false); requestAnimationFrame(() => trigger.current?.focus()); };
  const clear = async () => {
    setClearing(true); setError('');
    try { await relay().clearMemories(); setConfirming(false); }
    catch (e) { setError(errorText(e)); }
    finally { setClearing(false); }
  };

  return (
    <>
      <SwitchRow title="Let agents remember" on={on} onSave={memory => saveSettings({ memory })}
        hint={on
          ? 'Agents save facts worth keeping, like your preferences, decisions and project details, and get the relevant ones at the start of each turn. A card in the chat shows each save, and you can undo it there. Memories stay on this computer.'
          : 'Memory is off: agents don’t save memories or see saved ones. Saved memories are kept until you delete them.'} />
      <Row title={count === 1 ? '1 saved memory' : `${count} saved memories`} hintId={`${id}-hint`}
        hint={count ? 'Deleting removes every saved memory, for every agent. It can’t be undone.' : 'When an agent learns something worth keeping, it’s counted here.'}
        error={error} errorId={`${id}-error`}
        control={count > 0 && <Button variant="outline" size="default" ref={trigger} type="button" className={cn(ghostButton, 'h-7.5')} aria-describedby={`${id}-hint`} onClick={() => setConfirming(true)}>Delete all</Button>} />
      {confirming && count > 0 && (
        <Modal title="Delete all memories?" onClose={cancel}
          footer={<>
            <span className="flex-1" />
            <Button type="button" className={ghostButton} autoFocus disabled={clearing} onClick={cancel}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={clearing} onClick={() => void clear()}>{clearing ? 'Deleting…' : 'Delete all'}</Button>
          </>}>
          <p className="text-[13px] leading-normal">This removes every saved memory, for every agent. It can't be undone.</p>
          {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        </Modal>
      )}
    </>
  );
}

export function AgentsSettings() {
  const s = useApp(st => st.settings);
  return (
    <>
      <Card title="Working together">
        <Rows>
          <PrimaryAgent />
          <SwitchRow title="Let the primary agent message other agents without asking" on={s.primaryDelegation !== false}
            hint="Your primary agent can hand work to other agents without an approval each time. Turning this off brings back those approvals."
            onSave={primaryDelegation => saveSettings({ primaryDelegation })} />
          <ChoiceRow title="Task collaboration" value={collaboration(s.taskCollaboration, s.primaryDelegation)}
            hint="File, plugin and command approvals apply either way."
            onSave={taskCollaboration => saveSettings({ taskCollaboration })}
            choices={[
              { value: 'authorized-task', label: 'Collaborate within authorized tasks', hint: 'Agents can work together within your task.' },
              { value: 'new-contact', label: 'Ask before each new contact', hint: 'You approve each time an agent contacts another one.' },
            ]} />
        </Rows>
      </Card>
      <Card title="Memory">
        <Rows><Memory /></Rows>
      </Card>
      <Card title="Skills and answers">
        <Rows>
          <ChoiceRow title="When agents find skills for their role" value={s.skillAutonomy ?? 'suggest'}
            hint="Agents look for skills when you give them a role. Skills agents write themselves always wait for your approval."
            onSave={skillAutonomy => saveSettings({ skillAutonomy })}
            choices={[
              { value: 'suggest', label: 'Suggest them', hint: 'You decide which to add.' },
              { value: 'auto-trusted', label: 'Add trusted ones', hint: 'Skills from trusted sources are added on their own.' },
            ]} />
          <SwitchRow title="Let agents answer with interactive views" on={s.intelligentUi !== false}
            hint="Charts, calculators and explorable diagrams when they work better than text. Views run in a sandbox with no internet access."
            onSave={intelligentUi => saveSettings({ intelligentUi })} />
        </Rows>
      </Card>
    </>
  );
}
