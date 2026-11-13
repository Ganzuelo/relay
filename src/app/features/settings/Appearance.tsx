// Theme, font and spellcheck. The shell applies theme and font as soon as the settings event arrives.
// The bridge has no list of installed fonts, so the font list is the old app's short fixed one plus a custom name.
// The old accent setting is left out.
import { useId, useState } from 'react';
import { Card, textField } from '../../components/controls';
import { useApp } from '../../state/store';
import { Alert, ChoiceRow, Rows, SwitchRow, TextRow, saveSettings, useSaver } from './rows';

const FONTS = [
  // Empty means the app's own font (Geist in the new renderer).
  { value: '', label: 'Relay default (Geist)' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Consolas', label: 'Consolas' },
];
const CUSTOM = '__custom';

/** The main process refuses longer names and control characters; say so before sending. */
function fontProblem(name: string) {
  if (!name) return 'Enter the name of a font installed on this computer.';
  if (name.length > 100) return 'Font names can be at most 100 characters.';
  if (/[\x00-\x1f\x7f]/.test(name)) return 'That isn’t a font name.';
  return undefined;
}

function Font() {
  const id = useId();
  const font = useApp(s => s.settings.fontFamily) ?? '';
  const known = FONTS.some(f => f.value === font);
  // Picking "Custom font…" shows the name field before anything is saved; a saved custom name always shows it.
  const [customChosen, setCustomChosen] = useState(false);
  const custom = customChosen || !known;
  const { pending, error, run } = useSaver((fontFamily: string) => saveSettings({ fontFamily }));
  const shown = pending ? pending.value : custom ? CUSTOM : font;

  return (
    <>
      <div className="flex flex-col gap-1.5 px-4 py-3.5">
        <label htmlFor={`${id}-font`} className="text-[13px] font-medium">App font</label>
        <select id={`${id}-font`} className={textField} value={shown}
          aria-describedby={[`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ')}
          onChange={e => {
            const value = e.target.value;
            setCustomChosen(value === CUSTOM);
            if (value !== CUSTOM) void run(value);
          }}>
          {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
          <option value={CUSTOM}>Custom font…</option>
        </select>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">Applies to the interface and conversations. Code keeps its monospace font.</p>
        <Alert id={`${id}-error`}>{error}</Alert>
      </div>
      {custom && (
        <TextRow title="Font family" value={font} placeholder="e.g. Aptos" maxLength={100} validate={fontProblem}
          hint="A font installed on this computer. If it isn’t installed, Relay’s default font is used."
          onSave={fontFamily => saveSettings({ fontFamily })} />
      )}
      <div aria-hidden className="px-4 py-3.5">
        <p className="text-xs text-muted-foreground">Preview</p>
        <p className="mt-1 text-[15px]">The quick brown fox jumps over the lazy dog.</p>
        <p className="text-[13px] text-muted-foreground">ABCDEFGHIJKLMNOPQRSTUVWXYZ · 0123456789</p>
      </div>
    </>
  );
}

export function Appearance() {
  const theme = useApp(s => s.settings.theme) ?? 'dark';
  const spellcheck = useApp(s => s.settings.spellcheck);
  return (
    <>
      <Card>
        <Rows>
          <ChoiceRow title="Theme" hint="Match system follows your computer’s light or dark setting." columns value={theme} onSave={next => saveSettings({ theme: next })}
            choices={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'Match system' }]} />
          <SwitchRow title="Check spelling while typing" on={spellcheck !== false} onSave={next => saveSettings({ spellcheck: next })} />
        </Rows>
      </Card>
      <Card title="Font">
        <Rows><Font /></Rows>
      </Card>
    </>
  );
}
