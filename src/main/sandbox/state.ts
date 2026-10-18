// The saved wizard run (spec §13 Q3): <userData>/sandbox/setup-state.json, written atomically with mode 0600 after every
// transition. Never holds passwords, tokens, environment variables or stderr dumps. Relaunch hooks only start Relay
// again after a restart or sign-in; this file is what says where to resume.
import fs from 'node:fs';
import path from 'node:path';
import type { SandboxSetupSaved } from '../../shared/sandbox';
import { RESUME_FLAG, type RelayPaths } from './paths';

export class RunStore {
  constructor(private file: string, private platform: SandboxSetupSaved['platform']) {}

  load(): SandboxSetupSaved | undefined {
    let saved: SandboxSetupSaved;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return undefined; }
    // A different schema or a profile copied from another OS can't be resumed safely.
    if (saved?.schema !== 1 || saved.platform !== this.platform || typeof saved.runId !== 'string') { this.discard(); return undefined; }
    return saved;
  }

  save(saved: SandboxSetupSaved): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(saved, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  discard(): void { fs.rmSync(this.file, { force: true }); }
}

export const RUN_ONCE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';
export const RUN_ONCE_VALUE = 'RelaySandboxResume';

/** How Relay gets started again after a restart (Windows RunOnce, no admin) or a new sign-in (Linux XDG autostart). */
export function relaunchHook(platform: SandboxSetupSaved['platform'], p: RelayPaths, relaunch: string[]) {
  const args = [...relaunch, RESUME_FLAG];
  if (platform === 'win32') {
    const cmdline = args.map(a => /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a).join(' ');
    return {
      kind: 'run-once' as const,
      add: ['reg.exe', 'add', RUN_ONCE_KEY, '/v', RUN_ONCE_VALUE, '/t', 'REG_SZ', '/d', cmdline, '/f'],
      remove: ['reg.exe', 'delete', RUN_ONCE_KEY, '/v', RUN_ONCE_VALUE, '/f'],
    };
  }
  if (platform === 'linux') {
    const exec = args.map(a => /[\s"\\$`]/.test(a) ? `"${a.replace(/(["\\$`])/g, '\\$1')}"` : a).join(' ');
    return {
      kind: 'autostart' as const,
      file: p.autostartFile,
      contents: ['[Desktop Entry]', 'Type=Application', 'Name=Relay (finish sandbox setup)', `Exec=${exec}`, 'NoDisplay=true', 'X-GNOME-Autostart-enabled=true', ''].join('\n'),
    };
  }
  return undefined;
}
