import { useEffect, useState } from 'react';
import type { Attachment } from '../../shared/types';
import { api, Icon } from '../lib/ui';

export function Attachments({ files, onRemove }: { files: Attachment[]; onRemove?(id: string): void }) {
  return <div className="attachments" aria-label="Attachments">{files.map(file => <AttachmentCard key={file.id} file={file} onRemove={onRemove} />)}</div>;
}

function AttachmentCard({ file, onRemove }: { file: Attachment; onRemove?(id: string): void }) {
  const [preview, setPreview] = useState('');
  useEffect(() => {
    let active = true;
    if (file.mime.startsWith('image/')) void api().attachmentPreview(file.id).then(value => { if (active) setPreview(value); }).catch(() => {});
    return () => { active = false; };
  }, [file.id, file.mime]);
  return <div className="attachment" title={file.name}>
    {preview ? <img className="attachment__preview" src={preview} alt={file.name} /> : <span className="attachment__icon"><Icon name="paperclip" size={20} /></span>}
    <span className="attachment__info"><strong>{file.name}</strong><small>{file.mime === 'application/pdf' ? 'PDF' : file.mime.startsWith('image/') ? 'Image' : 'Text'} · {file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / (1024 * 1024)).toFixed(1)} MB`}</small></span>
    {onRemove && <button type="button" className="attachment__remove" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.id)}><Icon name="close" size={12} /></button>}
  </div>;
}
