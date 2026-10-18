// Which steps wait for which, and the order "Install everything" runs them in (wizard spec §13 Q8).
import type { SandboxPlatform, SandboxPreferences, SandboxStepId } from '../../shared/sandbox';

export interface StepGraph { order: SandboxStepId[]; deps: Partial<Record<SandboxStepId, SandboxStepId[]>> }

export function stepGraph(platform: SandboxPlatform, prefs: SandboxPreferences): StepGraph {
  if (prefs.engine === 'docker-desktop') return { order: ['os', 'docker-desktop'], deps: { 'docker-desktop': ['os'] } };
  switch (platform) {
    case 'linux':
      return prefs.linuxMode === 'rootless'
        ? {
          order: ['os', 'docker', 'docker-daemon', 'gvisor', 'virtualization'],
          deps: { docker: ['os'], 'docker-daemon': ['docker'], gvisor: ['docker-daemon'], virtualization: ['os'] },
        }
        : {
          order: ['os', 'virtualization', 'docker', 'docker-daemon', 'sysbox', 'gvisor'],
          deps: { virtualization: ['os'], docker: ['os'], 'docker-daemon': ['docker'], sysbox: ['docker-daemon'], gvisor: ['docker-daemon'] },
        };
    case 'win32':
      return {
        order: ['os', 'virtualization', 'wsl', 'relay-vm', 'docker', 'docker-daemon', 'sysbox', 'gvisor'],
        deps: { virtualization: ['os'], wsl: ['virtualization'], 'relay-vm': ['wsl'], docker: ['relay-vm'], 'docker-daemon': ['docker'], sysbox: ['docker-daemon'], gvisor: ['docker-daemon'] },
      };
    case 'darwin':
      return prefs.macEngine === 'lima'
        ? { order: ['os', 'virtualization', 'rosetta', 'lima', 'relay-vm'], deps: { virtualization: ['os'], rosetta: ['virtualization'], lima: ['os'], 'relay-vm': ['lima', 'virtualization'] } }
        : { order: ['os', 'virtualization', 'relay-vm'], deps: { virtualization: ['os'], 'relay-vm': ['virtualization'] } };
    case 'other':
      return { order: ['os'], deps: {} };
    default: { const never: never = platform; throw new Error(`Unknown platform ${never}`); }
  }
}
