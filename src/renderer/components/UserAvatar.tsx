import { useRef, useState } from 'react';
import type { Settings } from '../../shared/types';
import { api, Icon } from '../lib/ui';

export const USER_AVATAR_COLORS = ['#3a3a3a', '#d97757', '#e5a03a', '#3fae6a', '#2f8fdd', '#6366f1', '#905afb', '#e0518c'];
const MAX_SIDE = 160;

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function UserAvatar({ settings, size = 36 }: { settings: Settings; size?: number }) {
  const a = settings.userAvatar ?? { color: USER_AVATAR_COLORS[0] };
  if (a.image) return <img className="user-avatar" src={a.image} alt="" style={{ width: size, height: size }} />;
  return (
    <span className="user-avatar" aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: `linear-gradient(140deg, ${a.color}, color-mix(in srgb, ${a.color} 55%, #000))` }}>
      {initials(settings.userName)}
    </span>
  );
}

/** Center-crops and downscales a picked image so it stays small inside state.json. */
async function toAvatarDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(MAX_SIDE, side);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = out;
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  bitmap.close();
  return canvas.toDataURL('image/webp', 0.88);
}

export function UserAvatarEditor({ settings }: { settings: Settings }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const a = settings.userAvatar ?? { color: USER_AVATAR_COLORS[0] };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try { await api().updateSettings({ userAvatar: { ...a, image: await toAvatarDataUrl(file) } }); }
    catch { setError('That image could not be read.'); }
  };
  return (
    <div className="user-avatar-editor">
      <div className="user-avatar-editor__swatches" role="radiogroup" aria-label="Avatar color">
        {USER_AVATAR_COLORS.map(c => (
          <button key={c} role="radio" aria-checked={!a.image && a.color === c} aria-label={`Color ${c}`}
            className={'user-avatar-editor__swatch' + (!a.image && a.color === c ? ' is-selected' : '')} style={{ background: c }}
            onClick={() => api().updateSettings({ userAvatar: { color: c } })} />
        ))}
      </div>
      <div className="user-avatar-editor__actions">
        <button className="pill-button pill-button--small" onClick={() => input.current?.click()}>{a.image ? 'Change photo' : 'Upload photo'}</button>
        {a.image && <button className="icon-button icon-button--ghost icon-button--sm" aria-label="Remove photo" title="Remove photo" onClick={() => api().updateSettings({ userAvatar: { color: a.color } })}><Icon name="trash" size={14} /></button>}
        {error && <span className="text-danger">{error}</span>}
      </div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
        onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
