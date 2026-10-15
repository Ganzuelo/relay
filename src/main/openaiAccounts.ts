import { app, safeStorage } from 'electron';
import path from 'node:path';
import { OpenAIAccounts } from './openaiAuth';

let service: OpenAIAccounts | undefined;
export function openAIAccounts() {
  return service ??= new OpenAIAccounts({
    directory: path.join(app.getPath('userData'), 'relay'),
    encrypt(value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is unavailable. ChatGPT credentials were not saved.');
      return safeStorage.encryptString(value).toString('base64');
    },
    decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
  });
}
