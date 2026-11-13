// Adding a project from a folder on this computer. Behaviour from the old Create project dialog: the folder comes from
// the system picker and names the project until a name is typed; names are required, at most 40 characters and
// without @; instructions are optional. Consent stays where the old flow had it:
// - Folder trust: the main process asks with a native dialog during createProject. "Not now" still saves the project.
// - Git safe.directory: when Git refuses a repository another account owns, nothing changes until the user presses
//   "Trust repository", which adds it to Git's list and then creates the project.
// Not ported: cloning a repository, SSH (remote) folders, dropping a folder on the form, and the icon and color picker.
import { useId, useState } from 'react';
import { Folder, FolderOpen } from 'lucide-react';
import type { ProjectInput } from '../../../shared/types';
import { relay } from '../../bridge';
import { Card, ghostButton, solidButton, textField } from '../../components/controls';
import { Page } from '../../components/Page';
import { cn } from '../../lib/cn';
import { navigate } from '../../state/ui';
import { errorText } from '../conversation/errors';

type Field = 'name' | 'path' | 'instructions' | 'form';
type Errors = Partial<Record<Field, string>>;

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
const nameProblem = (name: string) => (!name.trim() ? 'Enter a name.' : name.includes('@') ? 'Project names can’t contain @.' : '');
/** Which field an error from the main process belongs to (the same matching as the old dialog). */
function errorField(message: string): Field {
  if (/name/i.test(message)) return 'name';
  if (/folder|repository|ENOENT|no such file/i.test(message)) return 'path';
  if (/instructions/i.test(message)) return 'instructions';
  return 'form';
}

export function NewProject() {
  const id = useId();
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  // Git refused the folder's repository because another account owns it (usual on network drives).
  const [untrustedRepo, setUntrustedRepo] = useState(false);

  const choose = async () => {
    setErrors(e => ({ ...e, path: undefined, form: undefined }));
    try {
      const folder = await relay().chooseDirectory();
      if (!folder) return;
      setPath(folder); setUntrustedRepo(false);
      if (!nameEdited) { setName(folderName(folder).slice(0, 40)); setErrors(e => ({ ...e, name: undefined })); }
    } catch (e) { setErrors(x => ({ ...x, path: errorText(e) })); }
  };

  const create = async () => {
    const local: Errors = { path: path ? undefined : 'Choose a folder.', name: nameProblem(name) || undefined };
    if (local.path || local.name) { setErrors(local); return; }
    setSaving(true); setErrors({}); setUntrustedRepo(false);
    // Asks the folder-trust question in a native dialog before it resolves.
    const input: ProjectInput = { name: name.trim(), path, instructions, instructionFilePolicy: 'ask', icon: 'folder', color: 'black' };
    try {
      const project = await relay().createProject(input);
      navigate({ feature: 'projects', id: project.id });
    } catch (e) {
      setSaving(false);
      const message = errorText(e);
      setUntrustedRepo(/doesn’t trust this repository/.test(message));
      setErrors({ [errorField(message)]: /ENOENT|no such file/i.test(message) ? 'This folder doesn’t exist.' : message });
    }
  };

  const trustRepository = async () => {
    setSaving(true); setErrors({});
    try { await relay().trustRepository(path); }
    catch (e) { setSaving(false); setErrors({ path: errorText(e) }); return; }
    await create();
  };

  const described = (field: Field, hint?: string) => [errors[field] ? `${id}-${field}-error` : '', hint ?? ''].filter(Boolean).join(' ') || undefined;
  const error = (field: Field) => errors[field] && <p id={`${id}-${field}-error`} role="alert" className="text-[13px] text-danger">{errors[field]}</p>;

  return (
    <Page title="New project" subtitle="A folder on this computer">
      <form noValidate className="flex max-w-160 flex-col gap-5" onSubmit={e => { e.preventDefault(); if (!saving) void create(); }}>
        <Card>
          <div className="flex flex-col gap-5 p-5">
            <div className="flex flex-col gap-1.5">
              <span id={`${id}-path-label`} className="text-[13px] font-medium">Folder</span>
              <div className="flex items-center gap-3 rounded-sm border border-dashed px-3 py-2.5">
                <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  {path
                    ? <><span className="block truncate text-[13px]">{folderName(path) || path}</span><span className="block truncate text-xs text-muted-foreground" title={path}>{path}</span></>
                    : <span className="text-[13px] text-muted-foreground">No folder chosen</span>}
                </span>
                <button type="button" className={ghostButton} disabled={saving} aria-describedby={described('path')} onClick={() => void choose()}>
                  <FolderOpen aria-hidden className="size-3.75" />{path ? 'Change…' : 'Choose folder…'}
                </button>
              </div>
              {error('path')}
              {untrustedRepo && (
                <div className="flex flex-wrap items-center gap-3 rounded-sm border px-3 py-2.5 text-[13px]">
                  <p className="min-w-0 flex-1 text-muted-foreground">Trusting it adds this folder to Git’s safe.directory list for your account.</p>
                  <button type="button" className={ghostButton} disabled={saving} onClick={() => void trustRepository()}>Trust repository</button>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Name</label>
              <input id={`${id}-name`} className={textField} value={name} maxLength={40} spellCheck={false} disabled={saving} autoComplete="off"
                aria-invalid={!!errors.name} aria-describedby={described('name')}
                onChange={e => { setName(e.target.value); setNameEdited(true); setErrors(x => ({ ...x, name: e.target.value.includes('@') ? nameProblem(e.target.value) : undefined })); }} />
              {error('name')}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-instructions`} className="text-[13px] font-medium">Instructions <span className="font-normal text-muted-foreground">(optional)</span></label>
              <textarea id={`${id}-instructions`} className={cn(textField, 'min-h-20 resize-y leading-normal')} rows={3} maxLength={8000} value={instructions} disabled={saving}
                placeholder="What agents should know when working in this folder" aria-invalid={!!errors.instructions} aria-describedby={described('instructions')}
                onChange={e => setInstructions(e.target.value)} />
              {error('instructions')}
            </div>
          </div>
        </Card>

        <p id={`${id}-trust-note`} className="max-w-prose text-[13px] text-muted-foreground">
          Relay then asks whether to trust this folder. If you trust it, agents on this project can read files here without asking each time.
          “Not now” still adds the project, and you can trust the folder later.
        </p>
        {error('form')}
        <div className="flex items-center gap-2">
          <button type="submit" className={solidButton} disabled={saving} aria-describedby={`${id}-trust-note`}>{saving ? 'Adding…' : 'Add project'}</button>
          <button type="button" className={ghostButton} disabled={saving} onClick={() => navigate({ feature: 'projects' })}>Cancel</button>
        </div>
      </form>
    </Page>
  );
}
