// Linux host plans. Two modes until Q4 is decided (wizard spec §13 Q4):
// - rootless: Docker runs as the user (socket in $XDG_RUNTIME_DIR); admin rights only for missing prerequisites; no docker group.
// - rootful-sysbox: the distribution's Docker Engine + Sysbox; joining the docker group needs explicit consent and a sign-out.
// Downloads are pinned (pins.ts) and verified by Relay before use. Rootless Docker was tested end to end on Ubuntu 26.04.1 x64; other install paths remain unverified. Spec §5.1 wants the
// elevated parts behind a polkit helper with an allow-list of verbs; until that ships, they're inline scripts with
// arguments passed as $1, $2…
import path from 'node:path';
import type { SandboxActionId } from '../../../shared/sandbox';
import { cpuArch, DOCKER_STATIC, DOCKER_STATIC_VERSION, GVISOR_TARBALL, GVISOR_VERSION, rootCopyVerifiedSh, SYSBOX_DEB, SYSBOX_VERSION, type PinnedFile } from './pins';
import { manual, missingElevatedPrereqs, rootSh, run, userSh, type InstallCommand, type InstallPlan, type LinuxPackageManager, type PlanContext } from './types';

export const MIN_FREE_GB_LINUX = 2;
/** Where rootful gVisor is unpacked (runsc plus its helpers); runsc is linked into /usr/local/bin. */
export const ROOTFUL_GVISOR_DIR = '/usr/local/lib/relay-gvisor';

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

export const cacheFile = (ctx: PlanContext, pin: PinnedFile) => path.join(ctx.paths.cacheDir, path.posix.basename(new URL(pin.url).pathname));
const download = (ctx: PlanContext, label: string, pin: PinnedFile): InstallCommand => ({ kind: 'download', label, pin, file: cacheFile(ctx, pin) });

export function linuxPlan(actionId: SandboxActionId, ctx: PlanContext): InstallPlan | undefined {
  const plan = (title: string, commands: InstallPlan['commands'], extra: Partial<InstallPlan> = {}): InstallPlan => ({ actionId, title, commands, restart: 'none', ...extra });
  const rootless = ctx.prefs.linuxMode === 'rootless';
  const pm = ctx.linuxPackageManager;
  const p = ctx.paths;
  const arch = cpuArch(ctx.arch);
  const noBuild = (what: string) => plan(what, [manual('Not available', `${what} has no pinned build for this processor (${ctx.arch}).`)]);
  switch (actionId) {
    case 'virtualization':
      // Only gVisor's optional KVM platform uses it; containers don't. Off the default flow.
      return plan('Turn on KVM (optional)', [
        rootSh('Load the KVM module and add you to the kvm group', 'modprobe kvm && (modprobe kvm_intel || modprobe kvm_amd) && usermod -aG kvm "$1"', ctx.user),
        manual('Sign in again', 'Sign out and back in so the new kvm group membership applies.'),
      ], { restart: 'relogin' });

    case 'docker': {
      if (rootless) {
        if (!arch) return noBuild('Rootless Docker');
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
        const files = DOCKER_STATIC[arch];
        return plan('Install rootless Docker', [
          ...(prereqs.length ? [rootSh(`Add what rootless Docker needs (${missing.join(', ')})`, prereqs.join(' && '), ctx.user, p.linuxDockerDir)] : []),
          download(ctx, `Download Docker ${DOCKER_STATIC_VERSION}`, files.docker),
          download(ctx, `Download Docker ${DOCKER_STATIC_VERSION} rootless extras`, files.rootlessExtras),
          userSh('Unpack Docker for your account', 'set -e; mkdir -p "$1/bin"; tar -xzf "$2" --strip-components=1 -C "$1/bin"; tar -xzf "$3" --strip-components=1 -C "$1/bin"',
            [p.linuxDockerDir, cacheFile(ctx, files.docker), cacheFile(ctx, files.rootlessExtras)]),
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

    case 'sysbox': {
      if (rootless) return plan('Sysbox', [manual('Not used in rootless mode', 'Sysbox needs a root-run Docker, so it isn\'t used with rootless Docker. Relay\'s rootful-sysbox mode uses it.')]);
      if (pm !== 'apt') return plan('Install Sysbox', [manual('Install Sysbox', 'Sysbox ships packages for Debian and Ubuntu only. See https://github.com/nestybox/sysbox for other distributions.')]);
      if (!arch) return noBuild('Sysbox');
      const deb = SYSBOX_DEB[arch];
      return plan('Install Sysbox', [
        manual('Docker restarts', 'Installing Sysbox restarts Docker, so running containers stop.'),
        download(ctx, `Download Sysbox ${SYSBOX_VERSION}`, deb),
        rootSh(`Install Sysbox ${SYSBOX_VERSION}`,
          `set -e; d=$(mktemp -d); ${rootCopyVerifiedSh('$1', deb, '$d/sysbox.deb')}; apt-get install -y "$d/sysbox.deb"; systemctl enable --now sysbox; rm -rf "$d"`,
          cacheFile(ctx, deb)),
      ]);
    }

    case 'gvisor': {
      if (!arch) return noBuild('gVisor');
      const tarball = GVISOR_TARBALL[arch];
      if (rootless) {
        // Rootless Docker reads ~/.config/docker/daemon.json, not /etc/docker/daemon.json; rootless runsc needs --ignore-cgroups (experimental).
        return plan('Add gVisor (rootless)', [
          download(ctx, `Download gVisor ${GVISOR_VERSION}`, tarball),
          userSh('Unpack gVisor for your account', 'set -e; rm -rf "$1"; mkdir -p "$1"; tar -xjf "$2" -C "$1"', [p.linuxGvisorDir, cacheFile(ctx, tarball)]),
          { kind: 'json-merge', label: 'Register runsc with your Docker', file: p.rootlessDaemonJson, merge: { runtimes: { runsc: { path: `${p.linuxGvisorDir}/runsc`, runtimeArgs: ['--ignore-cgroups'] } } } },
          run('Restart your Docker', ['systemctl', '--user', 'restart', 'docker']),
        ]);
      }
      return plan('Install gVisor', [
        download(ctx, `Download gVisor ${GVISOR_VERSION}`, tarball),
        rootSh('Install runsc and register it with Docker', [
          'set -e', 'd=$(mktemp -d)', rootCopyVerifiedSh('$1', tarball, '$d/gvisor.tar.bz2'),
          `rm -rf ${ROOTFUL_GVISOR_DIR}`, `mkdir -p ${ROOTFUL_GVISOR_DIR}`, `tar -xjf "$d/gvisor.tar.bz2" -C ${ROOTFUL_GVISOR_DIR}`,
          `ln -sf ${ROOTFUL_GVISOR_DIR}/runsc /usr/local/bin/runsc`, `${ROOTFUL_GVISOR_DIR}/runsc install`,
          'systemctl reload docker 2>/dev/null || systemctl restart docker', 'rm -rf "$d"',
        ].join('; '), cacheFile(ctx, tarball)),
      ]);
    }

    default:
      return undefined;
  }
}
