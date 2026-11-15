import { Button } from '../../components/ui/button';
// The user as agents and the rail see them. A photo is cropped and shrunk here and saved in settings as a data URL,
// as the old app did, so it needs nothing from the main process. The old app had no way to pick the initials'
// color, so neither does this; removing a photo keeps whatever color is saved.
import { useId, useRef, useState } from 'react';
import { Card, ghostButton } from '../../components/controls';
import { UserAvatar } from '../../components/identity';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { Alert, Rows, TextRow, saveSettings } from './rows';

const MAX_SIDE = 160;

/** Center-crops and downscales a picked image so it stays small inside the saved state. */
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

function Photo() {
  const id = useId();
  const name = useApp(s => s.settings.userName);
  const avatar = useApp(s => s.settings.userAvatar);
  const input = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The old app's first avatar color, used when none is saved, so the old renderer still draws the initials.
  const color = avatar?.color ?? '#3a3a3a';

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setError('');
    let image: string;
    try { image = await toAvatarDataUrl(file); }
    catch { setError('That image couldn’t be read. Try a PNG, JPEG, WebP or GIF.'); setBusy(false); return; }
    try { await saveSettings({ userAvatar: { color, image } }); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setError('');
    try {
      await saveSettings({ userAvatar: { color } });
      // The Remove button is gone now; keep keyboard focus nearby.
      requestAnimationFrame(() => upload.current?.focus());
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex items-center gap-4 px-4 py-4">
      <UserAvatar name={name} avatar={avatar} size={56} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{name || 'Your name'}</div>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">{avatar?.image ? 'Your photo.' : 'Your initials. Upload a photo to use it instead.'}</p>
        <Alert id={`${id}-error`} className="mt-1">{error}</Alert>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="outline" size="default" ref={upload} type="button" className={ghostButton} disabled={busy} aria-describedby={`${id}-hint`} onClick={() => input.current?.click()}>
          {avatar?.image ? 'Change photo' : 'Upload photo'}
        </Button>
        {avatar?.image && <Button variant="outline" size="default" type="button" className={ghostButton} disabled={busy} onClick={() => void remove()}>Remove photo</Button>}
      </div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden tabIndex={-1}
        onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}

export function You() {
  const name = useApp(s => s.settings.userName);
  const org = useApp(s => s.settings.userOrg);
  return (
    <Card>
      <Rows>
        <Photo />
        <TextRow title="Name" value={name} placeholder="Your name" maxLength={80} hint="Agents use it when they talk to you."
          validate={next => (next ? undefined : 'Enter a name.')} onSave={userName => saveSettings({ userName })} />
        <TextRow title="Organization" value={org ?? ''} placeholder="Company or team" maxLength={80} hint="Shown under your name."
          onSave={userOrg => saveSettings({ userOrg })} />
      </Rows>
    </Card>
  );
}
