import { useEffect, useRef, useState } from 'react';
import type { AvatarColor, HexColor } from '../../shared/types';
import { AVATAR_COLORS, isHexColor, normalizeHex } from '../../shared/types';
import { Icon, inkColor } from '../lib/ui';

/** The agent palette as round swatches, plus a custom color. Agents and projects share it. */
/** `onAuto` adds a first swatch that clears the choice (value undefined), for colors Relay can pick itself. */
export function ColorSwatches({ value, noun, className, onChange, onAuto }: { value: AvatarColor | HexColor | undefined; noun: string; className?: string; onChange(c: AvatarColor | HexColor): void; onAuto?(): void }) {
  const customColor = value && isHexColor(value) ? value : null;
  const [customOpen, setCustomOpen] = useState(customColor !== null);
  return (
    <>
      <div className={className}>
        {onAuto && <button type="button" aria-label={`Automatic ${noun}`} title="Automatic" className={'swatch swatch--auto' + (value === undefined ? ' is-selected' : '')} onClick={onAuto} />}
        {AVATAR_COLORS.map(color => (
          <button key={color} type="button" aria-label={`${color[0].toUpperCase() + color.slice(1)} ${noun}`} className={'swatch' + (value === color ? ' is-selected' : '')}
            style={{ background: inkColor(color) }} onClick={() => onChange(color)} />
        ))}
        <button type="button" aria-label={`Custom ${noun}`} title="Custom color" aria-expanded={customOpen}
          className={'swatch swatch--custom' + (customColor ? ' is-selected' : '')}
          style={customColor ? { background: customColor } : undefined} onClick={() => setCustomOpen(o => !o)} />
      </div>
      {customOpen && <CustomColor value={customColor} onCommit={onChange} />}
    </>
  );
}

/** Hex entry plus the system color picker. Typing commits on Enter/blur; the picker previews while dragging and commits on close. */
function CustomColor({ value, onCommit }: { value: HexColor | null; onCommit(c: HexColor): void }) {
  const [text, setText] = useState((value ?? '').replace('#', ''));
  const [preview, setPreview] = useState<HexColor | null>(value);
  const picker = useRef<HTMLInputElement>(null);
  const parsed = normalizeHex(text);
  const invalid = text.length > 0 && !parsed;

  useEffect(() => { setText((value ?? '').replace('#', '')); setPreview(value); }, [value]);
  useEffect(() => {
    const el = picker.current; if (!el) return;
    const commit = () => { const c = normalizeHex(el.value); if (c) onCommit(c); };
    el.addEventListener('change', commit);
    return () => el.removeEventListener('change', commit);
  }, [onCommit]);

  const commitText = () => { if (parsed && parsed !== value) onCommit(parsed); };
  return (
    <div className="custom-color">
      <span className="custom-color__preview" style={{ background: preview ?? parsed ?? 'transparent' }} />
      <label className={'custom-color__field' + (invalid ? ' is-invalid' : '')}>
        <span className="text-tertiary">#</span>
        <input aria-label="Custom color hex" placeholder="1884fc" maxLength={7} spellCheck={false} value={text}
          onChange={e => { const v = e.target.value.replace(/[^0-9a-f#]/gi, '').replace(/^#/, ''); setText(v); const c = normalizeHex(v); if (c) setPreview(c); }}
          onBlur={commitText} onKeyDown={e => { if (e.key === 'Enter') commitText(); }} />
      </label>
      <label className="custom-color__picker" title="Pick a color">
        <Icon name="pencil" size={12} />
        <input ref={picker} type="color" aria-label="Pick a custom color" value={preview ?? parsed ?? '#1884fc'}
          onChange={e => { const c = normalizeHex(e.target.value); if (c) { setPreview(c); setText(c.slice(1)); } }} />
      </label>
    </div>
  );
}
