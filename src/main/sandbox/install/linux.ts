// Linux host plans. Two modes until Q4 is decided (wizard spec §13 Q4):
// - rootless: Docker runs as the user (socket in $XDG_RUNTIME_DIR); admin rights only for missing prerequisites; no docker group.
// - rootful-sysbox: the distribution's Docker Engine + Sysbox; joining the docker group needs explicit consent and a sign-out.
// ⚠️ Unverified URLs, versions and checksums: none of these has run end to end. Spec §5.1 wants the elevated parts behind a
// polkit helper with an allow-list of verbs; until that ships, they're inline scripts with arguments passed as $1, $2…
import type { SandboxActionId } from '../../../shared/sandbox';
import { manual, missingElevatedPrereqs, rootSh, run, userSh, type InstallPlan, type LinuxPackageManager, type PlanContext } from './types';

export const SYSBOX_VERSION = '0.7.1';
export const DOCKER_STATIC_VERSION = '27.3.1';
export const MIN_FREE_GB_LINUX = 2;

const sysboxDeb = (arch: string) => `sysbox-ce_${SYSBOX_VERSION}-0.linux_${arch === 'arm64' ? 'arm64' : 'amd64'}.deb`;
const sysboxUrl = (arch: string) => `https://downloads.nestybox.com/sysbox/releases/v${SYSBOX_VERSION}/${sysboxDeb(arch)}`;
const dockerArch = (arch: string) => arch === 'arm64' ? 'aarch64' : 'x86_64';
const DOCKER_PACKAGES: Record<LinuxPackageManager, string> = {
  apt: 'apt-get update && apt-get install -y docker.io',
  dnf: 'dnf install -y moby-engine',
  pacman: 'pacman -S --noconfirm docker',
  zypper: 'zypper --non-interactive install docker',
};
const PREREQ_PACKAGES: Record<LinuxPackageManager, string> = {
  apt: 'apt-get install -y uidmap dbus-user-session',
  dnf: 'dnf install -y shadow-utils',
  pacman: 'pacman -S --noconfirm --needed shadow',
  zypper: 'zypper --non-interactive install shadow',
};
/** Downloads runsc and its shim into $1 as the user. */
const GVISOR_USER_DOWNLOAD = [
  'set -e', 'mkdir -p "$1"', 'cd "$1"',
  'URL=https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)',
  'curl -fsSLO "$URL/runsc" -O "$URL/runsc.sha512" -O "$URL/containerd-shim-runsc-v1" -O "$URL/containerd-shim-runsc-v1.sha512"',
  'sha512sum -c runsc.sha512 containerd-shim-runsc-v1.sha512',
  'chmod 755 runsc containerd-shim-runsc-v1',
].join('; ');

export function linuxPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan | undefined {
  const plan = (title: string, commands: InstallPlan['commands'], extra: Partial<InstallPlan> = {}): InstallPlan => ({ actionId, title, commands, restart: 'none', ...extra });
  const rootless = ctx.prefs.linuxMode === 'rootless';
  const pm = ctx.linuxPackageManager;
  const p = ctx.paths;
  switch (actionId) {
    case 'virtualization':
      // Only gVisor's optional KVM platform uses it; containers don't. Off the default flow.
      return plan('Turn on KVM (optional)', [
        rootSh('Load the KVM module and add you to the kvm group', 'modprobe kvm && (modprobe kvm_intel || modprobe kvm_amd) && usermod -aG kvm "$1"', ctx.user),
        manual('Sign in again', 'Sign out and back in so the new kvm group membership applies.'),
      ], { restart: 'relogin' });

    case 'docker': {
      if (rootless) {
        const missing = ctx.linuxPrereqs ? missingElevatedPrereqs(ctx.linuxPrereqs) : ['uidmap', 'subuid', 'subgid', 'linger'];
        const prereqs: string[] = [];
        if (missing.includes('uidmap')) {
          if (!pm) return plan('Install rootless Docker', [manual('Install uidmap', 'Relay doesn\'t know this distribution\'s package manager. Install the newuidmap and newgidmap tools (package "uidmap"), then check again.')]);
          prereqs.push(PREREQ_PACKAGES[pm]);
        }
        if (missing.includes('subuid')) prereqs.push('grep -q "^$1:" /etc/subuid || echo "$1:100000:65536" >> /etc/subuid');
        if (missing.includes('subgid')) prereqs.push('grep -q "^$1:" /etc/subgid || echo "$1:100000:65536" >> /etc/subgid');
        if (missing.includes('userns')) prereqs.push('sysctl -w kernel.unprivileged_userns_clone=1 user.max_user_namespaces=28633');
        if (missing.includes('apparmor')) prereqs.push('printf "%s\\n" "abi <abi/4.0>," "include <tunables/global>" "\\"$2/bin/rootlesskit\\" flags=(unconfined) { userns, }" > /etc/apparmor.d/relay-rootlesskit && apparmor_parser -r /etc/apparmor.d/relay-rootlesskit');
        if (missing.includes('linger')) prereqs.push('loginctl enable-linger "$1"');
        const v = DOCKER_STATIC_VERSION, a = dockerArch(ctx.arch);
        return plan('Install rootless Docker', [
          ...(prereqs.length ? [rootSh(`Add what rootless Docker needs (${missing.join(', ')})`, prereqs.join(' && '), ctx.user, p.linuxDockerDir)] : []),
          userSh(`Download Docker ${v} for your account`, [
            'set -e', 'mkdir -p "$1/bin"', 'cd "$1"',
            `curl -fsSLO https://download.docker.com/linux/static/stable/${a}/docker-${v}.tgz`,
            `curl -fsSLO https://download.docker.com/linux/static/stable/${a}/docker-rootless-extras-${v}.tgz`,
            `tar -xzf docker-${v}.tgz --strip-components=1 -C bin`,
            `tar -xzf docker-rootless-extras-${v}.tgz --strip-components=1 -C bin`,
          ].join('; '), [p.linuxDockerDir]),
          run('Set up Docker for your account only', [`${p.linuxDockerDir}/bin/dockerd-rootless-setuptool.sh`, 'install', '--skip-iptables'],
            { env: { PATH: `${p.linuxDockerDir}/bin:/usr/bin:/bin`, HOME: ctx.home } }),
        ], { minFreeGb: MIN_FREE_GB_LINUX });
      }
      if (!pm) return plan('Install Docker Engine', [manual('Install Docker Engine', 'Relay doesn\'t know this distribution\'s package manager. Install Docker Engine from https://docs.docker.com/engine/install/.')]);
      if (ctx.inDockerGroup) return plan('Install Docker Engine', [rootSh('Install Docker Engine', DOCKER_PACKAGES[pm])], { minFreeGb: MIN_FREE_GB_LINUX });
      // The docker group is root-equivalent: screen 04c asks for explicit consent, then a sign-out applies it.
      return plan('Install Docker Engine', [
        rootSh('Install Docker Engine and add you to the docker group', `${DOCKER_PACKAGES[pm]} && usermod -aG docker "$1"`, ctx.user),
        manual('Sign in again', 'Sign out and back in so the new docker group membership applies.'),
      ], { consent: 'docker-group', restart: 'relogin', minFreeGb: MIN_FREE_GB_LINUX });
    }

    case 'docker-daemon':
      return rootless
        ? plan('Start rootless Docker', [run('Start your Docker now and when you sign in', ['systemctl', '--user', 'enable', '--now', 'docker'])])
        : plan('Start Docker', [rootSh('Start Docker now and at boot', 'systemctl enable --now docker')]);

    case 'sysbox':
      if (rootless) return plan('Sysbox', [manual('Not used in rootless mode', 'Sysbox needs a root-run Docker, so it isn\'t used with rootless Docker. Relay\'s rootful-sysbox mode uses it.')]);
      if (pm !== 'apt') return plan('Install Sysbox', [manual('Install Sysbox', 'Sysbox ships packages for Debian and Ubuntu only. See https://github.com/nestybox/sysbox for other distributions.')]);
      return plan('Install Sysbox', [
        manual('Docker restarts', 'Installing Sysbox restarts Docker, so running containers stop.'),
        rootSh(`Install Sysbox ${SYSBOX_VERSION}`, `set -e; cd "$(mktemp -d)"; curl -fsSLO ${sysboxUrl(ctx.arch)}; apt-get install -y ./${sysboxDeb(ctx.arch)}; systemctl enable --now sysbox`),
      ]);

    case 'gvisor':
      if (rootless) {
        // Rootless Docker reads ~/.config/docker/daemon.json, not /etc/docker/daemon.json; rootless runsc needs --ignore-cgroups (experimental).
        return plan('Add gVisor (rootless)', [
          userSh('Download runsc for your account', GVISOR_USER_DOWNLOAD, [p.linuxGvisorDir]),
          { kind: 'json-merge', label: 'Register runsc with your Docker', file: p.rootlessDaemonJson, merge: { runtimes: { runsc: { path: `${p.linuxGvisorDir}/runsc`, runtimeArgs: ['--ignore-cgroups'] } } } },
          run('Restart your Docker', ['systemctl', '--user', 'restart', 'docker']),
        ]);
      }
      return plan('Install gVisor', [rootSh('Install runsc and register it with Docker', [
        'set -e', 'cd "$(mktemp -d)"',
        'URL=https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)',
        'curl -fsSLO "$URL/runsc" -O "$URL/runsc.sha512"', 'sha512sum -c runsc.sha512',
        'install -m 755 runsc /usr/local/bin/runsc', '/usr/local/bin/runsc install', 'systemctl reload docker 2>/dev/null || systemctl restart docker',
      ].join('; '))]);

    default:
      return undefined;
  }
}
