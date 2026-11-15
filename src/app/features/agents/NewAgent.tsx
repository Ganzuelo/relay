// Creating an agent: a short dialog for a name and a color, then a hand-off to the agent's chat.
// - Name (required, at most 40 characters; the main process refuses a name a project already has) and a color: one row
//   of named swatches plus a custom hex, starting on the first preferred color no other agent uses.
// - Then the agent's scripted first chat (shared/onboarding) asks which model family it runs on and which role it
//   takes, as choice cards the user must answer. "Help me decide" continues into guided setup.
import { useEffect, useId, useMemo, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { DEFAULT_AVATAR_SHAPE, type AvatarColor, type AvatarSpec } from '../../../shared/types';
import { modelFamilies } from '../../../shared/onboarding';
import { relay } from '../../bridge';
import { AgentActivityAvatar } from '../../components/AgentActivityAvatar';
import type { AgentPresence } from '../../state/agentActivity';
import { ghostButton, solidButton, textField } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { useApp } from '../../state/store';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';
import { ColorField, FieldError } from './fields';
import { useConnections } from './runtime';

type Field = 'name' | 'color' | 'form';
type Errors = Partial<Record<Field, string>>;

/** The named colors as one row, in spectrum order; the custom hex swatch ends it. Black renders as gray here, so it's left out. */
const PALETTE: AvatarColor[] = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'brown', 'gray'];
/** The order new agents take colors in: clearly different hues first. */
const PREFERRED: AvatarColor[] = ['blue', 'green', 'orange', 'violet', 'magenta', 'cyan', 'red', 'yellow', 'brown', 'gray'];
// The preview listens while it's being named and works while it's being created; otherwise it idles.
const PRESENCE: Record<'idle' | 'listening' | 'working', AgentPresence> = {
  idle: { activity: 'idle', indicator: 'idle', label: '' },
  listening: { activity: 'listening', indicator: 'listening', label: '' },
  working: { activity: 'working', indicator: 'working', label: '' },
};

const errorField = (message: string): Field => (/name/i.test(message) ? 'name' : /color|avatar/i.test(message) ? 'color' : 'form');

export function NewAgent({ onClose }: { onClose(): void }) {
  const id = useId();
  const agents = useApp(s => s.bots);
  const connections = useConnections();
  const ready = useMemo(() => modelFamilies(connections).length > 0, [connections]);

  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(() => PREFERRED.find(c => !agents.some(a => a.avatar.color === c)) ?? PREFERRED[0]);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) return;
    const t = setTimeout(() => setTyping(false), 900);
    return () => clearTimeout(t);
  }, [typing, name]);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const avatar: AvatarSpec = { shape: DEFAULT_AVATAR_SHAPE, color: color as AvatarSpec['color'] };

  const clear = (field: Field) => setErrors(x => ({ ...x, [field]: undefined, form: undefined }));

  const create = async () => {
    if (!name.trim()) { setErrors({ name: 'Enter a name.' }); return; }
    setSaving(true); setErrors({});
    try {
      const agent = await relay().createBot({ name: name.trim(), avatar, onboarding: true });
      navigate({ feature: 'agents', id: agent.id });
      onClose();
    } catch (e) {
      setSaving(false);
      const message = errorText(e);
      setErrors({ [errorField(message)]: message });
    }
  };

  const described = (field: Field) => (errors[field] ? `${id}-${field}-error` : undefined);
  const error = (field: Field) => <FieldError id={`${id}-${field}-error`}>{errors[field]}</FieldError>;

  const footer = <>
    {!ready && (
      <Button variant="link" size="default" type="button" className="h-auto p-0 text-xs" disabled={saving}
        onClick={() => { navigate({ feature: 'settings', id: 'models' }); onClose(); }}>
        <Settings2 aria-hidden className="size-3.5" />Set up a model first
      </Button>
    )}
    <span className="flex-1" />
    <Button variant="outline" size="default" type="button" className={ghostButton} disabled={saving} onClick={onClose}>Cancel</Button>
    <Button variant="default" size="default" type="submit" form={`${id}-form`} className={solidButton} disabled={saving || !ready}>
      {saving ? 'Creating…' : `Create ${name.trim() || 'agent'}`}
    </Button>
  </>;

  return (
    <Modal title="Create New Agent" footer={footer} className="w-[min(92vw,520px)]" onClose={onClose}>
      <form id={`${id}-form`} noValidate className="flex flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!saving && ready) void create(); }}>
        <div className="flex justify-center">
          <AgentActivityAvatar avatar={avatar} size={112} bare badge={false} idleSeconds={7}
            seed="new-agent" presence={PRESENCE[saving ? 'working' : typing ? 'listening' : 'idle']} />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-name`} className="sr-only">Name</label>
          <Input id={`${id}-name`} className={`${textField} text-center`} value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off" autoFocus
            placeholder="Name Your Agent" aria-invalid={!!errors.name} aria-describedby={described('name')}
            onChange={e => { setName(e.target.value); setTyping(true); clear('name'); }} />
          {error('name')}
        </div>

        <div className="flex flex-col gap-1.5">
          <ColorField id={id} value={color} palette={PALETTE} compact className="justify-between" disabled={saving} describedBy={described('color')}
            onChange={c => { setColor(c); clear('color'); }} />
          {error('color')}
        </div>

        {error('form')}
      </form>
    </Modal>
  );
}
