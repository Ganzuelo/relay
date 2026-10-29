// Windows plans. Every Linux-side step runs inside Relay's own WSL distro `relay-sandbox` (imported from an official Ubuntu download,
// systemd on, no interactive user), as root inside that VM: no UAC, no docker group, and the user's default distro is
// never touched. Setup verifies the download, imports it, and configures systemd before installing Docker.
import type { SandboxActionId } from '../../../shared/sandbox';
import { RELAY_SANDBOX_IMAGE_VERSION, RELAY_VM_NAME } from '../paths';
import { manual, run, type InstallPlan, type PlanContext } from './types';
import { ROOTFUL_GVISOR_DIR } from './linux';
import { cpuArch, fetchVerifiedSh, GVISOR_TARBALL, GVISOR_VERSION, SYSBOX_DEB, SYSBOX_VERSION, UBUNTU_WSL } from './pins';

export const MIN_FREE_GB_VM = 6;
const inVm = (label: string, script: string) => run(label, ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', '/bin/sh', '-c', script]);

export function windowsPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan | undefined {
  const plan = (title: string, commands: InstallPlan['commands'], extra: Partial<InstallPlan> = {}): InstallPlan => ({ actionId, title, commands, restart: 'none', ...extra });
  const arch = cpuArch(ctx.arch);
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
      if (!arch) return undefined;
      return plan('Set up Relay\'s Linux system', [
        ...(!ctx.wslDistroExists ? [
          { kind: 'download' as const, label: 'Download Ubuntu from Canonical', pin: UBUNTU_WSL[arch], file: ctx.paths.wslRootfs },
          { kind: 'mkdir' as const, label: 'Prepare Relay\'s Linux folder', dir: ctx.paths.wslDir },
          run('Create Relay\'s Linux environment', ['wsl.exe', '--import', RELAY_VM_NAME, ctx.paths.wslDir, ctx.paths.wslRootfs, '--version', '2']),
        ] : []),
        inVm('Configure Relay\'s Linux', `set -eu; printf '[boot]\\nsystemd=true\\n[user]\\ndefault=root\\n' > /etc/wsl.conf; printf '${RELAY_SANDBOX_IMAGE_VERSION}\\n' > /etc/relay-sandbox-version`),
        run('Restart Relay\'s Linux to enable systemd', ['wsl.exe', '--terminate', RELAY_VM_NAME]),
        run('Start Relay\'s Linux', ['wsl.exe', '--distribution', RELAY_VM_NAME, '--user', 'root', '--exec', '/bin/true']),
      ], { minFreeGb: MIN_FREE_GB_VM });
    case 'docker':
      return plan('Install Docker Engine in Relay\'s Linux', [inVm(`Install Docker Engine in ${RELAY_VM_NAME}`, 'set -eu; export DEBIAN_FRONTEND=noninteractive; apt-get update; apt-get install -y docker.io')]);
    case 'docker-daemon':
      return plan('Start Docker in Relay\'s Linux', [inVm(`Start Docker in ${RELAY_VM_NAME}`, 'systemctl enable --now docker')]);
    case 'sysbox': {
      if (!arch) return undefined;
      return plan('Install Sysbox in Relay\'s Linux', [inVm(`Install Sysbox ${SYSBOX_VERSION} in ${RELAY_VM_NAME}`,
        `set -e; d=$(mktemp -d); ${fetchVerifiedSh(SYSBOX_DEB[arch], '$d/sysbox.deb')}; apt-get install -y "$d/sysbox.deb"; systemctl enable --now sysbox; rm -rf "$d"`)]);
    }
    case 'gvisor':
      if (!arch) return undefined;
      return plan('Install gVisor in Relay\'s Linux', [inVm(`Install gVisor ${GVISOR_VERSION} in ${RELAY_VM_NAME}`, [
        'set -e', 'd=$(mktemp -d)', fetchVerifiedSh(GVISOR_TARBALL[arch], '$d/gvisor.tar.bz2'),
        `rm -rf ${ROOTFUL_GVISOR_DIR}`, `mkdir -p ${ROOTFUL_GVISOR_DIR}`, `tar -xjf "$d/gvisor.tar.bz2" -C ${ROOTFUL_GVISOR_DIR}`,
        `ln -sf ${ROOTFUL_GVISOR_DIR}/runsc /usr/local/bin/runsc`, `${ROOTFUL_GVISOR_DIR}/runsc install`, 'systemctl restart docker', 'rm -rf "$d"',
      ].join('; '))]);
    default:
      return undefined;
  }
}
