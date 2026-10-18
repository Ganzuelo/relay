// macOS plans: bundled engines only (no Homebrew, no Terminal). Rosetta is the one step that can show the admin prompt.
import type { SandboxActionId } from '../../../shared/sandbox';
import { MAC_ENGINES } from '../engines';
import { manual, run, type InstallPlan, type PlanContext } from './types';
import { MIN_FREE_GB_VM } from './windows';

export function macPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan | undefined {
  const plan = (title: string, commands: InstallPlan['commands'], extra: Partial<InstallPlan> = {}): InstallPlan => ({ actionId, title, commands, restart: 'none', ...extra });
  const engine = MAC_ENGINES[ctx.prefs.macEngine];
  switch (actionId) {
    case 'virtualization':
      return plan('Hardware virtualization', [manual('Nothing to install', 'Apple Virtualization is built into macOS.')]);
    case 'lima':
      return ctx.prefs.macEngine === 'lima'
        ? plan('Relay\'s Lima engine', engine.enginePlan(ctx.paths))
        : plan('Lima', [manual('Not used', 'Relay uses microsandbox on this Mac, not Lima.')]);
    case 'relay-vm':
      return plan(ctx.prefs.macEngine === 'lima' ? 'Set up Relay\'s sandbox VM' : 'Start Relay\'s sandbox', engine.vmPlan(ctx.paths), { minFreeGb: MIN_FREE_GB_VM });
    case 'rosetta':
      if (ctx.arch !== 'arm64') return plan('Rosetta', [manual('Not needed', 'Rosetta is only for Apple silicon Macs.')]);
      return plan('Install Rosetta', [run('Install Rosetta from Apple', ['/usr/sbin/softwareupdate', '--install-rosetta', '--agree-to-license'], { elevate: true })]);
    default:
      return undefined;
  }
}
