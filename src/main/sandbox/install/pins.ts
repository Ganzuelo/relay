// Exact versions and SHA-256 checksums for everything Relay downloads. Never "latest": a new release is a reviewed
// change to this file. Relay verifies the hash before anything uses a file, and root scripts verify it again after
// copying the file somewhere only root can write.

export interface PinnedFile {
  url: string;
  sha256: string;
  /** Where the checksum comes from. */
  source: string;
}

export type CpuArch = 'x86_64' | 'aarch64';
export const cpuArch = (nodeArch: string): CpuArch | undefined => nodeArch === 'x64' ? 'x86_64' : nodeArch === 'arm64' ? 'aarch64' : undefined;

/** Official Ubuntu 24.04.4 WSL rootfs archives; .wsl files are importable tar archives. */
export const UBUNTU_WSL: Record<CpuArch, PinnedFile> = {
  x86_64: { url: 'https://releases.ubuntu.com/24.04.4/ubuntu-24.04.4-wsl-amd64.wsl', sha256: '9b2f7730dc68227dd04a9f3e5eab86ad85caf556b8606ad94f1f29ff5c4fd3f5', source: 'Official: https://releases.ubuntu.com/24.04.4/SHA256SUMS' },
  aarch64: { url: 'https://cdimage.ubuntu.com/releases/24.04.4/release/ubuntu-24.04.4-wsl-arm64.wsl', sha256: '6b244d89f412a68f51e58f396fab65bed3b5896a25c045a99bef9c78a07df507', source: 'Official: https://cdimage.ubuntu.com/releases/24.04.4/release/SHA256SUMS' },
};

// Docker doesn't publish checksums for its static tarballs (no .sha256 next to them on download.docker.com, and the
// moby GitHub release has no assets). These hashes were computed from HTTPS downloads of download.docker.com on
// Oct 24, 2026, so they pin the exact bytes but aren't an official checksum.
const DOCKER_SOURCE = 'Not published by Docker: computed from an HTTPS download of download.docker.com on 2026-10-24.';
export const DOCKER_STATIC_VERSION = '29.9.2';
export const DOCKER_STATIC: Record<CpuArch, { docker: PinnedFile; rootlessExtras: PinnedFile }> = {
  x86_64: {
    docker: { url: 'https://download.docker.com/linux/static/stable/x86_64/docker-29.9.2.tgz', sha256: '9ac225999fd5e863f7694c728ef23d480616b1e5639328fa309befd4243d69eb', source: DOCKER_SOURCE },
    rootlessExtras: { url: 'https://download.docker.com/linux/static/stable/x86_64/docker-rootless-extras-29.9.2.tgz', sha256: 'f2663b230a7afc13dea88fc589685331d01f5f3fc458b92ab40e2388db452ed2', source: DOCKER_SOURCE },
  },
  aarch64: {
    docker: { url: 'https://download.docker.com/linux/static/stable/aarch64/docker-29.9.2.tgz', sha256: '873b3e0207857c3b2f28392fb922f3ea6efe37620c16d4d4aaf2fef409c90b73', source: DOCKER_SOURCE },
    rootlessExtras: { url: 'https://download.docker.com/linux/static/stable/aarch64/docker-rootless-extras-29.9.2.tgz', sha256: '6b7da07c75eee49353657fdc3b9d7e8f4abe44bdd3fd735eaa8e1b0bc3fbc797', source: DOCKER_SOURCE },
  },
};

const SYSBOX_SOURCE = 'Official: the "Checksums" section of the v0.7.1 release notes and GitHub\'s asset digest (github.com/nestybox/sysbox/releases/tag/v0.7.1).';
export const SYSBOX_VERSION = '0.7.1';
export const SYSBOX_DEB: Record<CpuArch, PinnedFile> = {
  x86_64: { url: 'https://github.com/nestybox/sysbox/releases/download/v0.7.1/sysbox-ce_0.7.1.linux_amd64.deb', sha256: '9d6d5484f980d0a17f86c492c1262015c2afb66280bdb97215b79fde6a0261c5', source: SYSBOX_SOURCE },
  aarch64: { url: 'https://github.com/nestybox/sysbox/releases/download/v0.7.1/sysbox-ce_0.7.1.linux_arm64.deb', sha256: '04ca894ae0b53f0fa54eaacc173ce40363c9a95ea5450f773716a84ef650a69b', source: SYSBOX_SOURCE },
};

// The release tarball holds runsc, containerd-shim-runsc-v1 and gvisor-bin/, so it's extracted whole.
const GVISOR_SOURCE = 'Official: the SHA256SUMS asset and GitHub\'s asset digest of github.com/google/gvisor/releases/tag/release-20261019.0.';
export const GVISOR_VERSION = 'release-20261019.0';
export const GVISOR_TARBALL: Record<CpuArch, PinnedFile> = {
  x86_64: { url: 'https://github.com/google/gvisor/releases/download/release-20261019.0/gvisor-x86_64.tar.bz2', sha256: '1298e8ed9c3fee900f00d2ea96ec2d79d80ed93f2175812f29b7e7da718041a3', source: GVISOR_SOURCE },
  aarch64: { url: 'https://github.com/google/gvisor/releases/download/release-20261019.0/gvisor-aarch64.tar.bz2', sha256: '5790f89dc94b091b5aa0f0b6596aa4391606b3fe5f069e68f440576f3388abd8', source: GVISOR_SOURCE },
};

export const ALL_PINS: PinnedFile[] = [
  ...Object.values(UBUNTU_WSL),
  ...Object.values(DOCKER_STATIC).flatMap(d => [d.docker, d.rootlessExtras]),
  ...Object.values(SYSBOX_DEB),
  ...Object.values(GVISOR_TARBALL),
];

// The shell helpers below are separate statements for scripts that start with `set -e`, so a failed download, copy or
// check stops the script before anything is installed (inside `a && b`, a failing `a` wouldn't).
/** Shell: download `url` to `out` and check its SHA-256 before anything uses it (for steps that run inside a VM). */
export const fetchVerifiedSh = (pin: PinnedFile, out: string) => `curl -fsSL -o "${out}" "${pin.url}"; echo "${pin.sha256}  ${out}" | sha256sum -c -`;
/** Shell (as root): copy a verified download somewhere only root can write and check it again, so it can't be swapped in between. */
export const rootCopyVerifiedSh = (srcArg: string, pin: PinnedFile, dest: string) => `install -m 0644 "${srcArg}" "${dest}"; echo "${pin.sha256}  ${dest}" | sha256sum -c -`;
