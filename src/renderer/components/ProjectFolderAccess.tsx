import { useEffect, useState } from 'react';
import type { Project } from '../../shared/types';
import { api } from '../lib/ui';

export function ProjectFolderAccess({ project, folderMissing }: { project: Project; folderMissing: boolean }) {
  const [valid, setValid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    const check = () => api().listProjects().then(projects => {
      if (live) setValid(!!projects.find(p => p.id === project.id)?.folderTrustValid);
    }, () => { if (live) setValid(false); });
    void check(); window.addEventListener('focus', check);
    return () => { live = false; window.removeEventListener('focus', check); };
  }, [project.id, project.path, project.folderTrust?.generation, folderMissing]);
  const act = async (revoke: boolean) => {
    setBusy(true); setNotice('');
    try {
      const saved = await (revoke ? api().revokeProjectTrust(project.id) : api().confirmProjectTrust(project.id));
      const info = (await api().listProjects()).find(p => p.id === project.id);
      setValid(!!info?.folderTrustValid);
      setNotice(revoke && !saved.folderTrust ? `Trust revoked for ${project.name}.` : info?.folderTrustValid ? `Folder trusted for ${project.name}.` : 'Folder is not trusted.');
    } catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  };
  const status = folderMissing ? 'Needs attention: folder not found' : valid ? 'Trusted by you' : project.folderTrust ? 'Needs attention: confirm this folder again' : 'Not trusted';
  return <div className="settings-row">
    <span className="settings-row__stack"><span>Folder access</span>
      <span className="text-secondary">{status}</span>
      {valid && project.folderTrust && <span className="text-secondary">{new Date(project.folderTrust.trustedAt).toLocaleDateString()}</span>}
      {notice && <span role="status">{notice}</span>}
    </span>
    {!valid && <button className="pill-button pill-button--small" disabled={busy || folderMissing}
      aria-label={`Trust folder for ${project.name}`} onClick={() => void act(false)}>Trust folder?</button>}
    {project.folderTrust && <button className="pill-button pill-button--small" disabled={busy}
      aria-label={`Revoke trust for ${project.name}`} onClick={() => void act(true)}>Revoke trust</button>}
  </div>;
}
