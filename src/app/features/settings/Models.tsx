import { Input } from '../../components/ui/input';
import { Button } from '../../components/ui/button';
import { SelectField } from '../../components/ui/select';
// What can run agents: the two local runtimes with the account each signs in with, then the chat providers and their
// API keys. Ported from the old Models settings (ConnectDialog), minus xAI and Muse (coming soon there), each
// provider's default model and base URL, and the "You're using your ChatGPT plan" dialog (a line here instead).
//
// API keys go from the input straight to setProviderKey: the field is uncontrolled, read once on submit and cleared
// on success, and a saved key is never read back or shown.
import { useId, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, CircleDashed } from 'lucide-react';
import { RUNTIME_INFO, type AccountStatus, type AuthMode, type RuntimeAvailability } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton, textField } from '../../components/controls';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { Badge } from '../agents/fields';
import { Alert, ChoiceRow, Row, Rows } from './rows';

const smallGhost = cn(ghostButton, 'h-7.5');
const smallSolid = cn(solidButton, 'h-7.5 px-3');

/** A done or not-done line. The words carry the meaning; the icon only echoes it. */
function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  const Icon = ok ? CircleCheck : CircleDashed;
  return (
    <span className="flex items-center gap-1.5">
      <Icon aria-hidden className={cn('size-3.5 shrink-0', ok ? 'text-ok' : 'text-muted-foreground')} />
      <span>{children}</span>
    </span>
  );
}

/** Runs one account or runtime action at a time and keeps its failure. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await fn(); }
    catch (e) { setError(errorText(e)); return undefined; }
    finally { setBusy(false); }
  };
  return { busy, error, run };
}

function Steps({ steps }: { steps: ReactNode[] }) {
  return (
    <ol className="flex list-decimal flex-col gap-1 rounded-sm border bg-background py-2.5 pl-8 pr-3 text-[13px]">
      {steps.map((s, i) => <li key={i}>{s}</li>)}
    </ol>
  );
}

function Installed({ runtime, steps }: { runtime: RuntimeAvailability; steps: ReactNode[] }) {
  const id = useId();
  const { busy, error, run } = useAction();
  return (
    <Row title={<Status ok={runtime.available}>{runtime.available ? 'Installed on this computer' : 'Not installed'}</Status>}
      hint={runtime.available ? runtime.version : runtime.detail || 'Relay didn’t find it on this computer.'} hintId={`${id}-hint`}
      error={error} errorId={`${id}-error`}
      control={<Button variant="outline" size="default" type="button" className={smallGhost} disabled={busy} aria-describedby={`${id}-hint`} onClick={() => void run(() => relay().detectRuntimes())}>{busy ? 'Checking…' : 'Check again'}</Button>}>
      {!runtime.available && <><p className="text-xs font-medium">Set up</p><Steps steps={steps} /></>}
    </Row>
  );
}

function chatgptState(a: AccountStatus) {
  const who = [a.email && ` as ${a.email}`, a.plan && ` (${a.plan})`].filter(Boolean).join('');
  if (a.pending) return 'Finishing sign-in in your browser…';
  if (a.planEnabled) return `ChatGPT connected${who}`;
  if (a.signedIn) return `Signed in${who}, but Relay can’t use your ChatGPT plan yet`;
  return 'ChatGPT not connected';
}

/** Codex runs with the ChatGPT connection Relay signs in to itself (a browser sign-in), not Codex's own login. */
function Codex() {
  const id = useId();
  const runtime = useApp(s => s.runtimes.codex);
  const a = useApp(s => s.accounts.openai);
  const { busy, error, run } = useAction();
  const [welcome, setWelcome] = useState(false);
  const signIn = async (add?: boolean) => {
    const status = await run(() => relay().signInOpenAI(add));
    if (status?.showPlanWelcome) setWelcome(true);
  };
  const locked = busy || !!a.pending;

  let main: ReactNode;
  if (a.pending) main = <Button variant="outline" size="default" type="button" className={smallGhost} onClick={() => void run(() => relay().cancelOpenAISignIn())}>Cancel sign-in</Button>;
  else if (a.signedIn && a.planEnabled) main = <Button variant="outline" size="default" type="button" className={smallGhost} disabled={busy} onClick={() => void run(() => relay().signOutOpenAI())}>Disconnect Relay</Button>;
  else main = <Button variant="default" size="default" type="button" className={smallSolid} disabled={busy} onClick={() => void signIn()}>Continue with ChatGPT</Button>;

  return (
    <Card title={RUNTIME_INFO.codex.title} action={<Badge>Local agent</Badge>}>
      <p className="border-b px-4 py-3 text-[13px] text-muted-foreground">{RUNTIME_INFO.codex.description}</p>
      <Rows>
        <Installed runtime={runtime} steps={['Install the Codex CLI.', 'Connect ChatGPT to Relay below.', 'Choose Codex when you create an agent.']} />
        <Row title={<Status ok={!!a.planEnabled}>{chatgptState(a)}</Status>} hintId={`${id}-hint`} error={error} errorId={`${id}-error`}
          hint={a.detail || 'Eligible requests use your ChatGPT plan. API keys are billed separately and used only in API key mode.'}
          control={<>
            {a.signedIn && !a.planEnabled && !a.pending && <Button variant="outline" size="default" type="button" className={smallGhost} disabled={busy} onClick={() => void run(() => relay().signOutOpenAI())}>Disconnect Relay</Button>}
            {main}
          </>}>
          {welcome && <p role="status" className="text-[13px]">You’re using your ChatGPT plan: eligible requests in Relay use it. You can manage Relay’s access in ChatGPT’s settings.</p>}
          {!!a.registrations?.length && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                <label htmlFor={`${id}-account`} className="text-xs font-medium">ChatGPT account</label>
                <SelectField id={`${id}-account`} value={a.registrationId ?? ''} disabled={locked}
                  onValueChange={value => void run(() => relay().selectOpenAIAccount(value))}
                  options={[...(!a.registrationId ? [{ value: '', label: 'Choose an account', disabled: true }] : []),
                    ...a.registrations.map(r => ({ value: r.id, label: `${r.label}${r.signedIn ? '' : ' (disconnected)'}` }))]} />
              </div>
              <Button variant="outline" size="default" type="button" className={ghostButton} disabled={locked} onClick={() => void signIn(true)}>Add account</Button>
            </div>
          )}
        </Row>
      </Rows>
    </Card>
  );
}

/** Claude Code signs in with `claude` in a terminal; Relay can only check whether that happened. */
function ClaudeCode() {
  const id = useId();
  const runtime = useApp(s => s.runtimes.claudeCode);
  const a = useApp(s => s.accounts.anthropic);
  const { busy, error, run } = useAction();
  const who = [a.email && ` as ${a.email}`, a.plan && ` (${a.plan})`].filter(Boolean).join('');
  return (
    <Card title={RUNTIME_INFO['claude-code'].title} action={<Badge>Local agent</Badge>}>
      <p className="border-b px-4 py-3 text-[13px] text-muted-foreground">{RUNTIME_INFO['claude-code'].description}</p>
      <Rows>
        <Installed runtime={runtime} steps={['Install Claude Code.', <>Run <code className="font-mono text-xs">claude</code> once in a terminal and sign in.</>, 'Choose Claude Code when you create an agent.']} />
        <Row title={<Status ok={a.signedIn}>{a.signedIn ? `Signed in to Claude${who}` : 'Not signed in to Claude'}</Status>} hintId={`${id}-hint`} error={error} errorId={`${id}-error`}
          hint={a.signedIn ? 'Shared with your Claude Code sign-in. Usage counts toward your Claude plan.'
            : runtime.available ? <>To sign in, run <code className="font-mono">claude</code> in a terminal, sign in with your Claude account, then check again.</>
            : a.detail || 'Sign-in runs through Claude Code. Install it first.'}
          control={<Button variant="outline" size="default" type="button" className={smallGhost} disabled={busy} aria-describedby={`${id}-hint`} onClick={() => void run(() => relay().refreshAccounts())}>{busy ? 'Checking…' : 'Check sign-in'}</Button>} />
      </Rows>
    </Card>
  );
}

/** Paste a key and save it. The value lives only in the input until it is sent. */
function KeyForm({ kind, replacing, onDone }: { kind: 'anthropic' | 'openai'; replacing: boolean; onDone(): void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const title = RUNTIME_INFO[kind].title;

  const submit = async () => {
    const field = input.current;
    const key = field?.value.trim();
    if (!field || !key) { setError('Paste a key first.'); return; }
    setSaving(true); setError('');
    try {
      await relay().setProviderKey(kind, key);
      field.value = ''; setFilled(false);
      onDone();
      // As the old app did: check the new key straight away. Its result shows on the Connection row.
      void relay().testProvider(kind).catch(() => {});
    } catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };

  return (
    <form noValidate className="flex flex-col gap-1.5" onSubmit={e => { e.preventDefault(); if (!saving) void submit(); }}>
      <label htmlFor={`${id}-key`} className="text-xs font-medium">{replacing ? `New ${title} API key` : `${title} API key`}</label>
      <div className="flex flex-wrap gap-2">
        <Input ref={input} id={`${id}-key`} type="password" autoComplete="off" spellCheck={false} placeholder="Paste API key" disabled={saving}
          className={cn(textField, 'min-w-48 flex-1')} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
          onInput={e => { setFilled(!!e.currentTarget.value.trim()); setError(''); }} />
        <Button variant="default" size="default" type="submit" className={solidButton} disabled={saving || !filled}>{saving ? 'Saving…' : 'Save key'}</Button>
        {replacing && <Button variant="outline" size="default" type="button" className={ghostButton} disabled={saving} onClick={onDone}>Cancel</Button>}
      </div>
      <Alert id={`${id}-error`}>{error}</Alert>
    </form>
  );
}

const PROVIDER_STATUS = { ok: 'Connected', error: 'Connection failed', untested: 'Not tested yet', unconfigured: 'Not connected' } as const;

function Provider({ kind }: { kind: 'anthropic' | 'openai' }) {
  const id = useId();
  const p = useApp(s => s.providers[kind]);
  const account = useApp(s => s.accounts[kind]);
  const mode: AuthMode = p.authMode ?? 'account';
  const [replacing, setReplacing] = useState(false);
  const remove = useAction();
  const test = useAction();
  const info = RUNTIME_INFO[kind];
  const via = kind === 'openai' ? 'Codex' : 'Claude Code';
  const accountLabel = kind === 'openai' ? 'ChatGPT account' : 'Claude account';
  const accountReady = kind === 'openai' ? !!account.planEnabled : account.signedIn;

  return (
    <Card title={info.title} action={<Badge>Chat</Badge>}>
      <p className="border-b px-4 py-3 text-[13px] text-muted-foreground">{info.description}</p>
      <Rows>
        <ChoiceRow title="Sign in with" value={mode} onSave={authMode => relay().updateProvider(kind, { authMode })}
          choices={[
            { value: 'account', label: accountLabel, hint: `Your subscription, through ${via}. No API key needed.` },
            { value: 'apiKey', label: 'API key', hint: 'A developer key, billed per use.' },
          ]} />
        {mode === 'account' && (
          <Row title={<Status ok={accountReady}>{accountReady ? `${accountLabel} ready` : `${accountLabel} not connected`}</Status>}
            hint={`Sign in under ${via} above.`} />
        )}
        <Row title={<Status ok={p.hasKey}>{p.hasKey ? 'API key saved' : 'No API key saved'}</Status>} hintId={`${id}-key-hint`}
          hint={p.hasKey ? 'Stored securely on this computer. Relay never shows it again.'
            : kind === 'anthropic' ? <>Optional if <code className="font-mono">ANTHROPIC_API_KEY</code> or <code className="font-mono">ant auth login</code> is set up.</>
            : mode === 'apiKey' ? 'Needed in API key mode.' : 'Only used in API key mode.'}
          error={remove.error} errorId={`${id}-remove-error`}
          control={p.hasKey && !replacing && <>
            <Button variant="outline" size="default" type="button" className={smallGhost} disabled={remove.busy} onClick={() => setReplacing(true)}>Replace</Button>
            <Button variant="outline" size="default" type="button" className={smallGhost} disabled={remove.busy} aria-label={`Remove the ${info.title} API key`}
              onClick={() => void remove.run(() => relay().setProviderKey(kind, null))}>{remove.busy ? 'Removing…' : 'Remove'}</Button>
          </>}>
          {(!p.hasKey || replacing) && <KeyForm kind={kind} replacing={p.hasKey} onDone={() => setReplacing(false)} />}
        </Row>
        {mode === 'apiKey' && (
          <Row title={<Status ok={p.status === 'ok'}>{PROVIDER_STATUS[p.status]}</Status>} hint={p.statusDetail} hintId={`${id}-test-hint`}
            error={test.error} errorId={`${id}-test-error`}
            control={<Button variant="outline" size="default" type="button" className={smallGhost} disabled={test.busy} aria-describedby={p.statusDetail ? `${id}-test-hint` : undefined}
              onClick={() => void test.run(() => relay().testProvider(kind))}>{test.busy ? 'Testing…' : 'Test connection'}</Button>} />
        )}
      </Rows>
    </Card>
  );
}

export function Models() {
  return (
    <>
      <p className="max-w-prose text-[13px] text-muted-foreground">
        Agents run on this computer with Codex or Claude Code, or chat through Claude or OpenAI. Agents ask you before running commands or editing files.
      </p>
      <Codex />
      <ClaudeCode />
      <Provider kind="anthropic" />
      <Provider kind="openai" />
    </>
  );
}
