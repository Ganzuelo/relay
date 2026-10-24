// One install plan per step and OS. ⚠️ No plan has run end to end yet. The service runs them as a dry run unless an
// unpackaged Relay was started with RELAY_SANDBOX_INSTALL=live. Downloads are pinned in pins.ts.
import type { SandboxActionId } from '../../../shared/sandbox';
import { linuxPlan } from './linux';
import { macPlan } from './mac';
import { manual, notOnThisOs, type InstallPlan, type PlanContext } from './types';
import { windowsPlan } from './windows';

export * from './types';
export * from './elevate';
export * from './execute';
export * from './pins';
export { MIN_FREE_GB_LINUX, ROOTFUL_GVISOR_DIR, cacheFile } from './linux';
export { MIN_FREE_GB_VM } from './windows';

const NAMES: Record<SandboxActionId, string> = {
  os: 'The operating system', virtualization: 'Hardware virtualization', docker: 'Docker', 'docker-daemon': 'Docker', sysbox: 'Sysbox', gvisor: 'gVisor',
  wsl: 'WSL', 'relay-vm': 'Relay\'s sandbox VM', lima: 'Lima', rosetta: 'Rosetta', 'docker-desktop': 'Docker Desktop',
};

export function installPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan {
  const plan = (title: string, commands: InstallPlan['commands']): InstallPlan => ({ actionId, title, commands, restart: 'none' });
  if (actionId === 'os') {
    return plan('Operating system', [manual('Check your operating system', 'Relay can\'t change your operating system.',
      'Agent boxes need 64-bit Linux, Windows 10 version 2004 (build 19041) or newer, or macOS 13 or newer.')]);
  }
  if (actionId === 'docker-desktop') {
    return plan('Docker Desktop', [manual('Relay doesn\'t install Docker Desktop',
      'Docker Desktop is an alternative engine you install yourself. If it\'s installed, choose "Use instead" to run agents there; Sysbox and gVisor aren\'t available with it.')]);
  }
  const specific = ctx.platform === 'linux' ? linuxPlan(actionId, ctx)
    : ctx.platform === 'win32' ? windowsPlan(actionId, ctx)
    : ctx.platform === 'darwin' ? macPlan(actionId, ctx)
    : undefined;
  return specific ?? plan(NAMES[actionId], [notOnThisOs(NAMES[actionId])]);
}
