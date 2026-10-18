// Windows plans. Every Linux-side step runs inside Relay's own WSL distro `relay-sandbox` (imported from Relay's rootfs,
// systemd on, no interactive user), as root inside that VM: no UAC, no docker group, and the user's default distro is
// never touched. ⚠️ The rootfs isn't built yet; ideally it ships with Docker and Sysbox preinstalled, so steps after
// relay-vm become checks only (spec §13 Q8).
import type { SandboxActionId } from '../../../shared/sandbox';
import { RELAY_VM_NAME } from '../paths';
import { manual, run, type InstallPlan, type PlanContext } from './types';
import { SYSBOX_VERSION } from './linux';

export const MIN_FREE_GB_VM = 6;
const inVm = (label: string, script: string) => run(label, ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', '/bin/sh', '-c', script]);

export function windowsPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan | undefined {
  const plan = (title: string, commands: InstallPlan['commands'], extra: Partial<InstallPlan> = {}): InstallPlan => ({ actionId, title, commands, restart: 'none', ...extra });
  switch (actionId) {
    case 'virtualization':
      return plan('Turn on Windows virtualization', [
        manual('Firmware', 'If your PC has virtualization turned off in its UEFI/BIOS settings, turn on Intel VT-x or AMD SVM there first.'),
        run('Turn on Virtual Machine Platform', ['dism.exe', '/online', '/enable-feature', '/featurename:VirtualMachinePlatform', '/all', '/norestart'], { elevate: true }),
      ], { restart: 'reboot' });
    case 'wsl':
      // No distribution: Relay imports its own next. One UAC prompt per command until the signed relay-elevate.exe helper exists.
      return plan('Install WSL 2', [
        run('Turn on WSL', ['wsl.exe', '--install', '--no-distribution'], { elevate: true }),
        run('Update WSL', ['wsl.exe', '--update'], { elevate: true }),
      ], { restart: 'reboot' });
    case 'relay-vm':
      return plan('Set up Relay\'s Linux system', [
        run(`Import ${RELAY_VM_NAME}`, ['wsl.exe', '--import', RELAY_VM_NAME, ctx.paths.wslDir, ctx.paths.wslRootfs, '--version', '2']),
        run('First start', ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', '/usr/local/bin/relay-sandbox-init']),
      ], { minFreeGb: MIN_FREE_GB_VM });
    case 'docker':
      return plan('Install Docker Engine in Relay\'s Linux', [inVm(`Install Docker Engine in ${RELAY_VM_NAME}`, 'apt-get update && apt-get install -y docker.io')]);
    case 'docker-daemon':
      return plan('Start Docker in Relay\'s Linux', [inVm(`Start Docker in ${RELAY_VM_NAME}`, 'systemctl enable --now docker')]);
    case 'sysbox': {
      const deb = `sysbox-ce_${SYSBOX_VERSION}-0.linux_${ctx.arch === 'arm64' ? 'arm64' : 'amd64'}.deb`;
      return plan('Install Sysbox in Relay\'s Linux', [inVm(`Install Sysbox ${SYSBOX_VERSION} in ${RELAY_VM_NAME}`,
        `set -e; cd "$(mktemp -d)"; curl -fsSLO https://downloads.nestybox.com/sysbox/releases/v${SYSBOX_VERSION}/${deb}; apt-get install -y ./${deb}; systemctl enable --now sysbox`)]);
    }
    case 'gvisor':
      return plan('Install gVisor in Relay\'s Linux', [inVm(`Install runsc in ${RELAY_VM_NAME}`, [
        'set -e', 'cd "$(mktemp -d)"', 'URL=https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)',
        'curl -fsSLO "$URL/runsc" -O "$URL/runsc.sha512"', 'sha512sum -c runsc.sha512',
        'install -m 755 runsc /usr/local/bin/runsc', '/usr/local/bin/runsc install', 'systemctl restart docker',
      ].join('; '))]);
    default:
      return undefined;
  }
}
