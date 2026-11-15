import { Button } from '../../components/ui/button';
// The notification chime and the system-wide quick capture shortcut. The shortcut uses the old app's recorder:
// press the button, then the keys. It must include Ctrl (Command on a Mac) or Alt so it can't swallow ordinary typing.
import { useId, useState, type KeyboardEvent } from 'react';
import { Card, ghostButton } from '../../components/controls';
import { cn } from '../../lib/cn';
import { playChime } from '../../lib/sound';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { Row, Rows, SwitchRow, saveSettings } from './rows';

const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+K';
const mac = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

/** An Electron accelerator as the user reads it: Ctrl+Shift+K, or ⌘⇧K on a Mac. */
function shortcutLabel(accelerator: string) {
  return accelerator.split('+')
    .map(k => (k === 'CommandOrControl' || k === 'CmdOrCtrl' ? (mac ? '⌘' : 'Ctrl') : k === 'Shift' && mac ? '⇧' : k === 'Alt' && mac ? '⌥' : k))
    .join(mac ? '' : '+');
}

function CaptureShortcut() {
  const id = useId();
  const saved = useApp(s => s.settings.captureShortcut);
  // Never saved means the default; '' means the user turned it off.
  const current = saved ?? DEFAULT_SHORTCUT;
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async (captureShortcut: string) => {
    setSaving(true); setError('');
    try { await saveSettings({ captureShortcut }); }
    catch (e) { setError(errorText(e)); }
    finally { setSaving(false); }
  };

  const record = (e: KeyboardEvent) => {
    // Tab still moves focus, and ends recording on the way out.
    if (e.key === 'Tab') return;
    e.preventDefault();
    if (e.key === 'Escape') { setRecording(false); return; }
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return;
    const primary = mac ? e.metaKey : e.ctrlKey;
    if (!primary && !e.altKey) { setError(`Include ${mac ? '⌘' : 'Ctrl'} or ${mac ? '⌥' : 'Alt'}, so it doesn’t get in the way of typing.`); return; }
    const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : /^F\d{1,2}$/.test(e.key) ? e.key : '';
    if (!key) { setError('Use a letter, number or function key.'); return; }
    setRecording(false);
    void save([primary && 'CommandOrControl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+'));
  };

  return (
    <Row title="Quick capture shortcut" hintId={`${id}-hint`} error={error} errorId={`${id}-error`}
      hint={recording ? 'Press the new shortcut, or Escape to keep the current one.' : 'Works from any app: Relay comes forward so you can write a ticket.'}
      control={<>
        {current && !recording && <Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} disabled={saving} onClick={() => void save('')}>Turn off</Button>}
        <Button variant="outline" size="default" type="button" aria-label={`Quick capture shortcut: ${recording ? 'recording' : current ? shortcutLabel(current) : 'off'}. Press to change.`}
          aria-describedby={[`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ')}
          className={cn(ghostButton, 'h-7.5 min-w-24 font-mono', recording && 'border-ring bg-accent')}
          onClick={() => { setError(''); setRecording(true); }} onKeyDown={recording ? record : undefined} onBlur={() => setRecording(false)}>
          {recording ? 'Press keys…' : current ? shortcutLabel(current) : 'Off'}
        </Button>
      </>} />
  );
}

export function Notifications() {
  const sound = useApp(s => s.settings.notificationSound) !== false;
  return (
    <Card>
      <Rows>
        <SwitchRow title="Play a sound" on={sound} hint="A short chime for agent pings and approval requests when Relay isn’t focused."
          extra={<Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} onClick={playChime}>Preview</Button>}
          onSave={async notificationSound => { await saveSettings({ notificationSound }); if (notificationSound) playChime(); }} />
        <CaptureShortcut />
      </Rows>
    </Card>
  );
}
