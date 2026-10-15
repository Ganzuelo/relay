import { useEffect, useRef, useState } from 'react';
import type { AppState, AvatarColor, AvatarSpec, RuntimeKind } from '../../shared/types';
import { AVATAR_COLORS, AVATAR_SHAPES, DEFAULT_AVATAR_SHAPE, RUNTIME_INFO } from '../../shared/types';
import type { MotionState } from '../lib/avatarMotion';
import { api, Avatar, Icon, inkColor } from '../lib/ui';
import { runtimeReady } from './DetailsPanel';
import { ModelSelect } from './ModelSelect';

/** The agent creation stepper. 'first-run' is the full-window walkthrough for the user's first agent; 'new-agent'
 * (the + menu) asks only what the agent can't decide for itself: who it is, and which runtime and model it runs on. */

const FIRST_RUN_STEPS = ['name', 'look', 'role', 'runtime', 'ready'] as const;
const NEW_AGENT_STEPS = ['identity', 'model'] as const;
type Step = (typeof FIRST_RUN_STEPS)[number] | (typeof NEW_AGENT_STEPS)[number];
/** Same order the coordinator uses, so the preview shows the color the agent would get anyway. */
const COLOR_ORDER: AvatarColor[] = ['blue', 'orange', 'green', 'violet', 'cyan', 'red', 'magenta', 'yellow', 'brown'];

const NAME_IDEAS = ['Ada', 'Atlas', 'Nova', 'Sage', 'Juno'];
/** Selectable runtimes, best first; the first ready one is preselected. */
const RUNTIMES = (Object.keys(RUNTIME_INFO) as RuntimeKind[]).filter(k => !RUNTIME_INFO[k].comingSoon);
const RUNTIME_ORDER: RuntimeKind[] = ['claude-code', 'codex', 'anthropic', 'openai'];

interface Props {
  state: AppState; onDone(botId: string | null): void; onSetUp(runtime: RuntimeKind): void;
  mode?: 'first-run' | 'new-agent'; initialName?: string; onCancel?(): void;
}

export function Onboarding({ state, onDone, onSetUp, mode = 'first-run', initialName = '', onCancel }: Props) {
  const newAgent = mode === 'new-agent';
  const STEPS: readonly Step[] = newAgent ? NEW_AGENT_STEPS : FIRST_RUN_STEPS;
  const [step, setStep] = useState<Step>(STEPS[0]);
  const [name, setName] = useState(initialName);
  const [avatar, setAvatar] = useState<AvatarSpec>(() => ({ shape: DEFAULT_AVATAR_SHAPE,
    color: COLOR_ORDER.find(c => !state.bots.some(b => b.avatar.color === c)) ?? 'blue' }));
  const [roleId, setRoleId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeKind | null>(null);
  const [model, setModel] = useState<string | undefined>();
  const [cwd, setCwd] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [typing, setTyping] = useState(false);
  const size = useAvatarSize();

  const index = STEPS.indexOf(step);
  const agentName = name.trim() || 'Your agent';
  const role = state.roles.find(r => r.id === roleId);
  // Until the user picks, follow the role's preference, then the first runtime that is ready to go.
  const suggested = role?.preferredRuntime ?? RUNTIME_ORDER.find(k => runtimeReady(state, k).ok) ?? 'claude-code';
  const chosenRuntime = runtime ?? suggested;
  const canContinue = (step !== 'name' && step !== 'identity') || name.trim().length > 0;
  const lastStep = step === STEPS[STEPS.length - 1];

  // The agent reacts while it's being named, and celebrates at the end.
  useEffect(() => {
    if (!typing) return;
    const t = setTimeout(() => setTyping(false), 700);
    return () => clearTimeout(t);
  }, [typing, name]);
  const motion: MotionState = step === 'ready' || creating ? 'finished' : typing ? 'streaming' : 'idle';

  const go = (delta: number) => { setError(''); setStep(STEPS[Math.min(Math.max(index + delta, 0), STEPS.length - 1)]); };
  const next = () => { if (canContinue) go(1); };
  const finish = async () => {
    setCreating(true); setError('');
    try {
      const bot = await api().createBot({ name: name.trim(), avatar, runtime: chosenRuntime, roleId: roleId ?? undefined,
        cwd: RUNTIME_INFO[chosenRuntime].kind === 'agent' ? cwd ?? undefined : undefined, ...(newAgent ? { model, setup: true } : {}) });
      if (!newAgent) await api().updateSettings({ onboarded: true });
      onDone(bot.id);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  };
  // First run: skip creating anything. New agent: create a plain agent now and set it up later (no plan usage).
  const skip = async () => {
    if (!newAgent) { await api().updateSettings({ onboarded: true }); onDone(null); return; }
    setCreating(true); setError('');
    try { onDone((await api().createBot(name.trim() ? { name: name.trim(), avatar } : { avatar })).id); }
    catch (e) { setError((e as Error).message); setCreating(false); }
  };

  // Enter advances from anywhere except text areas and buttons (which handle Enter themselves).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || (e.target as HTMLElement).closest('button, textarea, [role="dialog"]')) return;
      e.preventDefault();
      if (lastStep) { if (!creating && canContinue) void finish(); } else next();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });

  return (
    <section className={'onboarding' + (newAgent ? ' onboarding--pane' : '')} aria-label={newAgent ? 'Create a new agent' : 'Create your first agent'}>
      <header className="onboarding__top">
        <span className="onboarding__brand">{newAgent ? 'New agent' : 'Relay'}</span>
        <ol className="onboarding__progress" aria-label={`Step ${index + 1} of ${STEPS.length}`}>
          {STEPS.map((s, i) => <li key={s} className={i < index ? 'is-done' : i === index ? 'is-current' : ''} />)}
        </ol>
        <button className="text-button onboarding__skip" disabled={creating} onClick={skip}
          title={newAgent ? 'Create the agent now with default settings' : undefined}>{newAgent ? 'Skip, set up later' : 'Skip setup'}</button>
      </header>

      <div className="onboarding__scroll">
        <div className="onboarding__stage">
          <div className="onboarding__avatar" style={{ ['--glow' as string]: inkColor(avatar.color) }}>
            <Avatar avatar={avatar} size={size} motion={motion} seed="onboarding" followPointer />
          </div>

          <div key={step} className="onboarding__step">
            {step === 'identity' && <>
              <h1>Create a new agent</h1>
              <p className="onboarding__lead">Give it a name and a look. Once it's created, it asks you a few questions and proposes how to set itself up.</p>
              <NameField value={name} onChange={v => { setName(v); setTyping(true); }} />
              <LookPicker avatar={avatar} onChange={setAvatar} />
            </>}

            {step === 'model' && <>
              <h1>Choose how {agentName} runs</h1>
              <p className="onboarding__lead">This is the one thing {agentName} can't decide for itself. Local agents can read and edit files on your computer, with your approval. Chat models just talk.</p>
              <RuntimeOptions state={state} chosen={chosenRuntime} suggested={suggested} onSetUp={onSetUp} onChoose={k => { setRuntime(k); setModel(undefined); }} />
              {runtimeReady(state, chosenRuntime).ok && (
                <div className="settings-card onboarding__model">
                  <ModelSelect key={`${chosenRuntime}:${state.accounts.openai.registrationId ?? ''}:${state.accounts.openai.planEnabled ?? false}:${state.providers.openai.authMode ?? 'account'}`} runtime={chosenRuntime} model={model} disabled={creating} onChange={setModel} />
                </div>
              )}
              {RUNTIME_INFO[chosenRuntime].kind === 'agent' && <FolderPicker cwd={cwd} agentName={agentName} onChange={setCwd} />}
            </>}

            {step === 'name' && <>
              <h1>Meet your first agent</h1>
              <p className="onboarding__lead">Agents work alongside you: they chat, write code, research and hand work to each other. Start by giving this one a name.</p>
              <NameField value={name} onChange={v => { setName(v); setTyping(true); }} />
              <div className="onboarding__ideas" aria-label="Name ideas">
                <span className="text-tertiary">Need an idea?</span>
                {NAME_IDEAS.map(n => <button key={n} className="onboarding__idea" onClick={() => { setName(n); setTyping(true); }}>{n}</button>)}
              </div>
            </>}

            {step === 'look' && <>
              <h1>Give {agentName} a look</h1>
              <p className="onboarding__lead">Pick a shape and a color. It helps you tell agents apart at a glance.</p>
              <LookPicker avatar={avatar} onChange={setAvatar} />
            </>}

            {step === 'role' && <>
              <h1>What will {agentName} do?</h1>
              <p className="onboarding__lead">A role gives {agentName} instructions and default skills. You can change it, or write your own, any time.</p>
              <div className="onboarding__options onboarding__options--grid" role="radiogroup" aria-label="Role">
                {state.roles.filter(r => !r.adHoc).map(r => (
                  <Option key={r.id} selected={roleId === r.id} onSelect={() => setRoleId(r.id)} title={r.title}
                    detail={r.instructions.split(/(?<=\.)\s/)[0] || 'Custom role'} badge={r.permissions === 'read-only' ? 'Read only' : r.permissions === 'auto' ? 'Auto' : undefined} />
                ))}
                <Option selected={roleId === null} onSelect={() => setRoleId(null)} title="No role yet" detail="A general-purpose agent. Assign a role later from its details." />
              </div>
            </>}

            {step === 'runtime' && <>
              <h1>Choose how {agentName} runs</h1>
              <p className="onboarding__lead">Local agents can read and edit files on your computer, with your approval. Chat models just talk.</p>
              <RuntimeOptions state={state} chosen={chosenRuntime} suggested={suggested} onSetUp={onSetUp} onChoose={setRuntime} />
              {RUNTIME_INFO[chosenRuntime].kind === 'agent' && <FolderPicker cwd={cwd} agentName={agentName} onChange={setCwd} />}
            </>}

            {step === 'ready' && <>
              <h1>{agentName} is ready</h1>
              <p className="onboarding__lead">Here's your new teammate. Everything below can be changed later in the agent's details.</p>
              <dl className="onboarding__summary">
                <div><dt>Name</dt><dd>{agentName}</dd></div>
                <div><dt>Role</dt><dd>{role?.title ?? 'None yet'}</dd></div>
                <div><dt>Runs on</dt><dd>{RUNTIME_INFO[chosenRuntime].title}{runtimeReady(state, chosenRuntime).ok ? '' : <span className="text-tertiary"> · needs setup</span>}</dd></div>
                {RUNTIME_INFO[chosenRuntime].kind === 'agent' && <div><dt>Folder</dt><dd title={cwd ?? undefined}>{cwd ? cwd.split(/[\\/]/).pop() : 'Private folder'}</dd></div>}
              </dl>
              {role && <p className="onboarding__note text-tertiary">{agentName} will look for skills that suit a {role.title} and suggest them to you.</p>}
            </>}

            {error && <p className="onboarding__error" role="alert">{error}</p>}
          </div>
        </div>
      </div>

      <footer className="onboarding__footer">
        {index > 0 ? <button className="pill-button" disabled={creating} onClick={() => go(-1)}>Back</button>
          : onCancel ? <button className="pill-button" disabled={creating} onClick={onCancel}>Cancel</button> : <span />}
        {lastStep
          ? <button className="pill-button pill-button--primary onboarding__cta" disabled={creating || !canContinue} onClick={finish}>
              {creating ? 'Creating…' : newAgent ? `Create ${agentName}` : `Start chatting with ${agentName}`}</button>
          : <button className="pill-button pill-button--primary onboarding__cta" disabled={!canContinue} onClick={next}>Continue</button>}
      </footer>
    </section>
  );
}

function LookPicker({ avatar, onChange }: { avatar: AvatarSpec; onChange(a: AvatarSpec): void }) {
  return <>
    <div className="onboarding__shapes" role="radiogroup" aria-label="Shape">
      {AVATAR_SHAPES.map(shape => (
        <button key={shape} role="radio" aria-checked={avatar.shape === shape} aria-label={`${shape} shape`}
          className={'shape-option' + (avatar.shape === shape ? ' is-selected' : '')} onClick={() => onChange({ ...avatar, shape })}>
          <Avatar avatar={{ shape, color: avatar.color }} size={40} />
        </button>
      ))}
    </div>
    <div className="onboarding__colors" role="radiogroup" aria-label="Color">
      {AVATAR_COLORS.map(color => (
        <button key={color} role="radio" aria-checked={avatar.color === color} aria-label={`${color[0].toUpperCase() + color.slice(1)} color`}
          className={'swatch' + (avatar.color === color ? ' is-selected' : '')} style={{ background: inkColor(color) }}
          onClick={() => onChange({ ...avatar, color })} />
      ))}
    </div>
  </>;
}

function RuntimeOptions({ state, chosen, suggested, onChoose, onSetUp }: {
  state: AppState; chosen: RuntimeKind; suggested: RuntimeKind; onChoose(k: RuntimeKind): void; onSetUp(k: RuntimeKind): void;
}) {
  return (
    <div className="onboarding__options" role="radiogroup" aria-label="Runtime">
      {RUNTIMES.map(k => {
        const ready = runtimeReady(state, k);
        return (
          <Option key={k} selected={chosen === k} onSelect={() => onChoose(k)} title={RUNTIME_INFO[k].title}
            detail={RUNTIME_INFO[k].description} badge={RUNTIME_INFO[k].kind === 'agent' ? 'Local agent' : 'Chat'}
            status={ready.ok ? { ok: true, text: 'Ready' } : { ok: false, text: ready.detail }}
            action={ready.ok ? undefined : { label: 'Set up', onClick: () => onSetUp(k) }}
            recommended={k === suggested && ready.ok} />
        );
      })}
    </div>
  );
}

function FolderPicker({ cwd, agentName, onChange }: { cwd: string | null; agentName: string; onChange(dir: string | null): void }) {
  return (
    <div className="onboarding__folder">
      <div>
        <div className="onboarding__folder-title">Working folder <span className="text-tertiary">(optional)</span></div>
        <div className="text-tertiary">{cwd ?? `Without one, ${agentName} gets its own private folder.`}</div>
      </div>
      {cwd && <button className="text-button" onClick={() => onChange(null)}>Clear</button>}
      <button className="pill-button pill-button--small" onClick={async () => { const dir = await api().chooseDirectory(); if (dir) onChange(dir); }}>
        {cwd ? 'Change…' : 'Choose folder…'}
      </button>
    </div>
  );
}

function NameField({ value, onChange }: { value: string; onChange(v: string): void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <input ref={ref} className="onboarding__name" aria-label="Agent name" placeholder="Name your agent" maxLength={40} spellCheck={false}
      value={value} onChange={e => onChange(e.target.value)} />
  );
}

function Option({ title, detail, selected, onSelect, badge, status, action, recommended }: {
  title: string; detail: string; selected: boolean; onSelect(): void; badge?: string;
  status?: { ok: boolean; text: string }; action?: { label: string; onClick(): void }; recommended?: boolean;
}) {
  return (
    <div className={'onboarding__option' + (selected ? ' is-selected' : '')}>
      <button className="onboarding__option-main" role="radio" aria-checked={selected} onClick={onSelect}>
        <span className="onboarding__radio" aria-hidden="true">{selected && <Icon name="check" size={10} />}</span>
        <span className="onboarding__option-text">
          <span className="onboarding__option-title">
            {title}
            {badge && <span className="chip">{badge}</span>}
            {recommended && <span className="chip chip--accent">Recommended</span>}
          </span>
          <span className="onboarding__option-detail">{detail}</span>
          {status && <span className={'onboarding__option-status ' + (status.ok ? 'text-success' : 'text-tertiary')}>{status.text}</span>}
        </span>
      </button>
      {action && <button className="pill-button pill-button--small onboarding__option-action" onClick={action.onClick}>{action.label}</button>}
    </div>
  );
}

/** Large avatar, scaled down on short windows so every step fits without scrolling at the minimum size. */
function useAvatarSize() {
  const pick = () => (window.innerHeight < 640 ? 88 : window.innerHeight < 760 ? 120 : 152);
  const [size, setSize] = useState(pick);
  useEffect(() => {
    const resize = () => setSize(pick());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return size;
}
