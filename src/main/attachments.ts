import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Attachment } from '../shared/types';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TOTAL } from '../shared/attachments';

const directory = () => path.join(app.getPath('userData'), 'relay', 'attachments');
const imageTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const validId = (id: string) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);

export function attachmentPath(id: string): string {
  if (!validId(id)) throw new Error('Invalid attachment.');
  return path.join(directory(), id);
}

/** Copy bytes into Relay, so queued messages survive source files moving or changing. */
export function importAttachments(files: { name: string; bytes: Uint8Array }[]): Attachment[] {
  if (!Array.isArray(files) || !files.length || files.length > MAX_ATTACHMENTS) throw new Error(`Attach up to ${MAX_ATTACHMENTS} files.`);
  let total = 0;
  const prepared = files.map(file => {
    if (typeof file.name !== 'string' || !(file.bytes instanceof Uint8Array)) throw new Error('Invalid file.');
    const name = path.basename(file.name.replace(/\\/g, '/')).slice(0, 240);
    const ext = path.extname(name).toLowerCase();
    if (!ATTACHMENT_ACCEPT.split(',').includes(ext)) throw new Error(`${name}: this file type is not supported. Use images, PDFs, or text/code files.`);
    const bytes = Buffer.from(file.bytes);
    if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`${name}: files must be between 1 byte and 20 MB.`);
    total += bytes.length;
    const mime = imageTypes[ext] ?? (ext === '.pdf' ? 'application/pdf' : 'text/plain');
    if (mime === 'text/plain') {
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error(`${name}: use a UTF-8 text file.`); }
      if (bytes.includes(0) || bytes.length > 48_000) throw new Error(`${name}: text files must be UTF-8 and at most 48 KB.`);
    }
    const validImage = ext === '.png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : ext === '.jpg' || ext === '.jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : ext === '.webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      : ext === '.gif' ? /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6)) : true;
    if (!validImage || (ext === '.pdf' && bytes.toString('ascii', 0, 5) !== '%PDF-')) throw new Error(`${name}: the contents do not match the file type.`);
    return { attachment: { id: randomUUID(), name, size: bytes.length, mime }, bytes };
  });
  if (total > MAX_ATTACHMENT_TOTAL) throw new Error('Attach at most 50 MB at a time.');
  fs.mkdirSync(directory(), { recursive: true });
  try {
    for (const { attachment, bytes } of prepared) {
      fs.writeFileSync(attachmentPath(attachment.id), bytes, { flag: 'wx' });
      fs.writeFileSync(attachmentPath(attachment.id) + '.json', JSON.stringify(attachment), { flag: 'wx' });
    }
  } catch (e) {
    for (const { attachment } of prepared) {
      fs.rmSync(attachmentPath(attachment.id), { force: true });
      fs.rmSync(attachmentPath(attachment.id) + '.json', { force: true });
    }
    throw e;
  }
  return prepared.map(p => p.attachment);
}

export function resolveAttachments(ids: string[] = []): Attachment[] {
  if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length) throw new Error(`Attach up to ${MAX_ATTACHMENTS} different files.`);
  let total = 0, text = 0;
  return ids.map(id => {
    const file = attachmentPath(id);
    if (!fs.existsSync(file) || !fs.existsSync(file + '.json')) throw new Error('An attachment is missing. Remove it and attach the file again.');
    const a: Attachment = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
    total += a.size;
    if (a.mime === 'text/plain') text += a.size;
    if (total > MAX_ATTACHMENT_TOTAL || text > 48_000) throw new Error('Attachments exceed the 50 MB total or 48 KB text limit.');
    return a;
  });
}

export function attachmentData(a: Attachment): string {
  return `data:${a.mime};base64,${fs.readFileSync(attachmentPath(a.id)).toString('base64')}`;
}

export function attachmentPreview(id: string): string {
  const [a] = resolveAttachments([id]);
  return a.mime.startsWith('image/') ? attachmentData(a) : '';
}

export function attachmentText(text: string, attachments: Attachment[] = [], includePaths = false): string {
  return [text, ...attachments.map(a => a.mime === 'text/plain'
    ? `[Attached file: ${JSON.stringify(a.name)}]\n${fs.readFileSync(attachmentPath(a.id), 'utf8')}\n[End attached file]`
    : includePaths && a.mime === 'application/pdf' ? `[The user attached PDF ${JSON.stringify(a.name)} at ${JSON.stringify(attachmentPath(a.id))}. Read this file to answer their request.]` : '')].filter(Boolean).join('\n\n');
}

export function anthropicContent(text: string, attachments: Attachment[] = []) {
  return [
    { type: 'text' as const, text: attachmentText(text, attachments) || 'Please review the attached files.' },
    ...attachments.filter(a => a.mime !== 'text/plain').map(a => a.mime === 'application/pdf'
      ? { type: 'document' as const, title: a.name, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: fs.readFileSync(attachmentPath(a.id)).toString('base64') } }
      : { type: 'image' as const, source: { type: 'base64' as const, media_type: a.mime as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif', data: fs.readFileSync(attachmentPath(a.id)).toString('base64') } }),
  ];
}
