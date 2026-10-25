import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeCredentials } from './openaiAuth';

export function codexExecutable(): string {
  const explicit = process.env.RELAY_CODEX_EXECUTABLE;
  if (explicit) {
    if (!path.isAbsolute(explicit) || !fs.statSync(explicit).isFile() || (process.platform === 'win32' && !explicit.toLowerCase().endsWith('.exe'))) throw new Error('RELAY_CODEX_EXECUTABLE must name an absolute Codex executable.');
    return explicit;
  }
  for (const folder of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(folder.replace(/^"|"$/g, ''), process.platform === 'win32' ? 'codex.exe' : 'codex');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error('Codex executable not found. Install Codex or set RELAY_CODEX_EXECUTABLE to its absolute path.');
}

/** No shell interpolation; credentials only in the child environment, never argv/config. */
export function codexLaunch(credentials: RuntimeCredentials, baseUrl = 'https://api.openai.com/v1') {
  fs.mkdirSync(credentials.home, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {};
  // Start from OS necessities, not the parent application's credentials/control environment.
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'TERM']) if (process.env[key]) env[key] = process.env[key];
  env.CODEX_HOME = credentials.home;
  env.ACCESS_TOKEN = credentials.accessToken;
  const config: Record<string, string | number | boolean | string[]> = {
    sqlite_home: path.join(credentials.home, 'sqlite'), log_dir: path.join(credentials.home, 'logs'),
    cli_auth_credentials_store: 'ephemeral', model_provider: 'openai_chatgpt_plan',
    'model_providers.openai_chatgpt_plan.name': 'ChatGPT plan',
    'model_providers.openai_chatgpt_plan.base_url': baseUrl,
    'model_providers.openai_chatgpt_plan.env_key': 'ACCESS_TOKEN',
    'model_providers.openai_chatgpt_plan.wire_api': 'responses',
    'model_providers.openai_chatgpt_plan.requires_openai_auth': false,
    'model_providers.openai_chatgpt_plan.supports_websockets': false,
    'model_providers.openai_chatgpt_plan.request_max_retries': 0,
    'model_providers.openai_chatgpt_plan.stream_max_retries': 0,
    'shell_environment_policy.exclude': ['ACCESS_TOKEN'],
  };
  return { env, config, args: ['app-server', '--listen', 'stdio://', ...Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`])] };
}
