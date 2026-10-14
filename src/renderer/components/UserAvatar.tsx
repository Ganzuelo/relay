import { useRef } from 'react';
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

/** The user's avatar as a button: hover shows a camera, click picks a new photo (center-cropped, stored in settings). */
export function UserAvatarPicker({ settings, size = 56, onError }: { settings: Settings; size?: number; onError(message: string): void }) {
  const input = useRef<HTMLInputElement>(null);
  const a = settings.userAvatar ?? { color: USER_AVATAR_COLORS[0] };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    onError('');
    try { await api().updateSettings({ userAvatar: { ...a, image: await toAvatarDataUrl(file) } }); }
    catch { onError('That image could not be read.'); }
  };
  return <>
    <button type="button" className="user-avatar-picker" aria-label={a.image ? 'Change photo' : 'Upload photo'} title={a.image ? 'Change photo' : 'Upload photo'}
      style={{ width: size, height: size }} onClick={() => input.current?.click()}>
      <UserAvatar settings={settings} size={size} />
      <span className="user-avatar-picker__overlay" aria-hidden="true"><Icon name="camera" size={Math.round(size * 0.36)} /></span>
    </button>
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
      onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
  </>;
}
