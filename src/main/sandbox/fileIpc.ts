import { dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ENVIRONMENT_FILE_LIMIT, type EnvironmentFileRequest } from '../../shared/environmentFiles';

type FileHost = { environmentFiles(agentId: string, request: EnvironmentFileRequest): Promise<any> };
type Handle = (channel: string, fn: (...args: any[]) => unknown) => void;
export function registerEnvironmentFileIpc(handle: Handle, host: FileHost) {
  handle('listEnvironmentFiles', (id: string, folder: string) => host.environmentFiles(id, { action: 'list', path: folder }));
  handle('previewEnvironmentFile', (id: string, file: string) => host.environmentFiles(id, { action: 'preview', path: file }));
  handle('uploadEnvironmentFile', async (id: string, folder: string) => {
    // Validate the agent and folder before opening a dialog or reading any host file.
    await host.environmentFiles(id, { action: 'list', path: folder });
    const picked = await dialog.showOpenDialog({ title: 'Upload to private workspace (512 KiB maximum)', properties: ['openFile'] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const source = picked.filePaths[0];
    const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let data: Buffer;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > ENVIRONMENT_FILE_LIMIT) throw new Error('Choose a regular file up to 512 KiB.');
      const buffer = Buffer.alloc(ENVIRONMENT_FILE_LIMIT + 1);
      let count = 0, n = 0;
      while (count < buffer.length && (n = fs.readSync(fd, buffer, count, buffer.length - count, null)) > 0) count += n;
      if (count > ENVIRONMENT_FILE_LIMIT) throw new Error('File transfers are limited to 512 KiB.');
      data = buffer.subarray(0, count);
    } finally { fs.closeSync(fd); }
    const name = path.basename(source);
    const file = folder ? `${folder}/${name}` : name;
    await host.environmentFiles(id, { action: 'upload', path: file, data: data.toString('base64') });
    return name;
  });
  handle('downloadEnvironmentFile', async (id: string, file: string) => {
    const result = await host.environmentFiles(id, { action: 'download', path: file });
    const data = Buffer.from(result.data, 'base64');
    if (data.length > ENVIRONMENT_FILE_LIMIT) throw new Error('File transfers are limited to 512 KiB.');
    const picked = await dialog.showSaveDialog({ title: 'Download from private workspace', defaultPath: path.posix.basename(file) });
    if (picked.canceled || !picked.filePath) return false;
    const temp = path.join(path.dirname(picked.filePath), `.relay-download-${randomUUID()}`);
    try {
      fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, picked.filePath);
    } finally { fs.rmSync(temp, { force: true }); }
    return true;
  });
}
