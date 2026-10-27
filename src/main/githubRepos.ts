import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GithubRepo { label: string; url: string }
export interface GithubRepoListing { repos: GithubRepo[]; status: 'ready' | 'unavailable' }

/** `gh` from the usual install, then PATH. Electron often starts without the shell's PATH. */
function githubCli(): string {
  const installed = [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'GitHub CLI', 'gh.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'GitHub CLI', 'gh.exe'),
  ].filter((candidate): candidate is string => !!candidate && fs.existsSync(candidate));
  return installed[0] ?? 'gh';
}

/** Repositories the signed-in GitHub CLI account can see, most recently updated first. */
export function listGithubRepos(): Promise<GithubRepoListing> {
  return new Promise(resolve => {
    execFile(githubCli(), ['api', 'user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member'], {
      timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) { resolve({ repos: [], status: 'unavailable' }); return; }
      try {
        const rows = JSON.parse(stdout);
        if (!Array.isArray(rows)) { resolve({ repos: [], status: 'unavailable' }); return; }
        const repos: GithubRepo[] = [];
        const seen = new Set<string>();
        for (const row of rows) {
          const owner = row?.owner?.login;
          const name = row?.name;
          const url = row?.html_url;
          if (typeof owner !== 'string' || typeof name !== 'string' || typeof url !== 'string') continue;
          if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name) || !url.startsWith('https://github.com/')) continue;
          const label = `${owner}/${name}`;
          if (seen.has(label)) continue;
          seen.add(label);
          repos.push({ label, url });
        }
        resolve({ repos, status: 'ready' });
      } catch { resolve({ repos: [], status: 'unavailable' }); }
    });
  });
}
