import { useId, useRef, useState } from 'react';
import type { Bot, Message } from '../../../shared/types';
import { relay } from '../../bridge';
import { ghostButton, solidButton } from '../../components/controls';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card } from '../../components/ui/card';
import { Checkbox } from '../../components/ui/checkbox';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { errorText } from './errors';

/** The agent's proposed role, instructions and skills, editable before applying. */
export function SetupProposalCard({ message, agent }: { message: Message; agent: Bot }) {
  const proposal = message.setup!;
  const id = useId();
  const [role, setRole] = useState(proposal.role);
  const [instructions, setInstructions] = useState(proposal.instructions);
  const [keys, setKeys] = useState(() => new Set(proposal.skills.map(s => s.key)));
  const [pending, setPending] = useState<'apply' | 'skip' | null>(null);
  const [error, setError] = useState('');
  const responding = useRef(false);
  const busy = agent.status === 'working' || agent.status === 'waiting';
  const act = async (kind: 'apply' | 'skip') => {
    if (responding.current) return;
    responding.current = true; setPending(kind); setError('');
    try {
      if (kind === 'apply') await relay().applySetup(agent.id, message.id, { role, instructions, skillKeys: [...keys] });
      else await relay().dismissSetup(agent.id, message.id);
    } catch (e) {
      setError(errorText(e)); responding.current = false; setPending(null);
    }
  };

  if (proposal.status !== 'pending') {
    return <Card className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-4 py-3">
      <p className="min-w-0 break-words text-sm">{agent.name}'s setup{proposal.role ? `: ${proposal.role}` : ''}</p>
      <Badge className="font-normal text-muted-foreground">{proposal.status === 'applied' ? 'Applied' : 'Skipped'}</Badge>
    </Card>;
  }

  return <Card aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-4 break-words p-4">
    <h3 id={`${id}-title`} className="text-sm font-semibold">{agent.name}'s proposed setup</h3>
    {proposal.summary && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{proposal.summary}</p>}
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${id}-role`} className="text-sm font-medium">Role</label>
      <Input id={`${id}-role`} value={role} maxLength={80} onChange={e => setRole(e.target.value)} />
    </div>
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${id}-instructions`} className="text-sm font-medium">How should {agent.name} work?</label>
      <Textarea id={`${id}-instructions`} className="min-h-32 min-w-0" value={instructions} maxLength={4000} onChange={e => setInstructions(e.target.value)} />
    </div>
    {proposal.skills.length > 0 && <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-2 text-sm font-medium">Skills</legend>
      {proposal.skills.map((skill, index) => <div key={skill.key} className="flex min-w-0 items-start gap-2.5">
        <Checkbox id={`${id}-skill-${index}`} className="mt-0.5" checked={keys.has(skill.key)} onCheckedChange={checked => setKeys(previous => {
          const next = new Set(previous);
          if (checked) next.add(skill.key); else next.delete(skill.key);
          return next;
        })} />
        <label htmlFor={`${id}-skill-${index}`} className="min-w-0 text-sm">
          <span className="font-medium">{skill.name}</span>
          {skill.reason && <span className="mt-0.5 block text-xs text-muted-foreground">{skill.reason}</span>}
        </label>
      </div>)}
    </fieldset>}
    {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    {busy && <p id={`${id}-busy`} className="text-xs text-muted-foreground">Wait for {agent.name} to finish its reply</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" className={ghostButton} disabled={!!pending} onClick={() => void act('skip')}>Skip setup</Button>
      <Button className={solidButton} disabled={!!pending || busy || !instructions.trim()} aria-describedby={busy ? `${id}-busy` : undefined} onClick={() => void act('apply')}>{pending === 'apply' ? 'Applying…' : 'Apply setup'}</Button>
    </div>
  </Card>;
}
