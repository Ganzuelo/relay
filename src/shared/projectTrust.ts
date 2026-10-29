export interface ProjectFolderTrust {
  version: 1;
  generation: string;
  projectId: string;
  selectedPath: string;
  root: string;
  device: string;
  inode: string;
  createdNs: string;
  trustedAt: number;
}
