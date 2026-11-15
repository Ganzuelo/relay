// SSH connections saved in Settings: servers a remote project can start from. Each project keeps its own
// copy of the details, so editing a server here does not change projects that already use it; a project's
// own server is edited in that project's settings.
import { useState } from 'react';
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SshConnection } from '../../../shared/types';
import { sshConnectionLabel } from '../../../shared/sshConnection';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton } from '../../components/controls';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui/button';
import { Hint } from '../../components/ui/tooltip';
import { useApp } from '../../state/store';
import { errorText } from '../conversation/errors';
import { SshConnectionDialog } from '../projects/ssh';
import { Alert, Rows, SectionHeading } from './rows';

const iconButton = 'h-8 min-w-8 px-0';

export function SshSettings() {
  const connections = useApp(s => s.sshConnections);
  const [editing, setEditing] = useState<SshConnection | 'new' | null>(null);
  const [confirming, setConfirming] = useState<SshConnection | null>(null);

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="SSH" action={
        <Button type="button" className={solidButton} onClick={() => setEditing('new')}><Plus aria-hidden className="size-3.5" /> Add SSH connection</Button>
      } />
      <p className="-mt-2 mb-2 max-w-prose text-[13px] text-muted-foreground">Servers your remote projects can connect to. Each project keeps its own copy, so editing a server here won't change projects that already use it.</p>
      <Card>
        <Rows>
          {!connections.length && <p className="px-4 py-3.5 text-[13px] text-muted-foreground">No SSH connections yet.</p>}
          {connections.map(connection => (
            <div key={connection.id} className="flex items-center gap-3 px-4 py-3.5">
              <Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{connection.displayName}</span>
                <span className="block truncate text-xs text-muted-foreground">{sshConnectionLabel(connection)}{connection.identityFile ? ' · Identity' : ' · No Auth'}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <Hint label="Edit" side="top">
                  <Button type="button" variant="ghost" className={iconButton} aria-label={`Edit ${connection.displayName}`} onClick={() => setEditing(connection)}><Pencil aria-hidden className="size-4" /></Button>
                </Hint>
                <Hint label="Remove" side="top">
                  <Button type="button" variant="ghost" className={`${iconButton} hover:text-danger`} aria-label={`Remove ${connection.displayName}`} onClick={() => setConfirming(connection)}><Trash2 aria-hidden className="size-4" /></Button>
                </Hint>
              </span>
            </div>
          ))}
        </Rows>
      </Card>
      {editing && <SshConnectionDialog connection={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />}
      {confirming && <ConfirmRemove connection={confirming} onClose={() => setConfirming(null)} />}
    </div>
  );
}

/** Asks before removing a saved connection; stays open with the reason if the removal fails. */
function ConfirmRemove({ connection, onClose }: { connection: SshConnection; onClose(): void }) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');

  const remove = async () => {
    setRemoving(true); setError('');
    try { await relay().removeSshConnection(connection.id); onClose(); }
    catch (e) { setError(errorText(e)); setRemoving(false); }
  };

  return (
    <Modal title="Remove SSH connection?" onClose={() => { if (!removing) onClose(); }}
      footer={<>
        <span className="flex-1" />
        <Button type="button" className={ghostButton} disabled={removing} onClick={onClose}>Cancel</Button>
        <Button type="button" variant="destructive" disabled={removing} onClick={() => void remove()}>{removing ? 'Removing…' : 'Remove'}</Button>
      </>}>
      <div className="flex flex-col gap-2">
        <p className="text-[13px] leading-normal">This removes {connection.displayName} from your saved connections. Projects that already use this server keep their own copy and aren't affected.</p>
        <Alert>{error}</Alert>
      </div>
    </Modal>
  );
}
