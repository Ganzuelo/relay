export const ENVIRONMENT_FILE_LIMIT = 512 * 1024;
export interface EnvironmentFileEntry { name: string; kind: 'directory' | 'file' | 'symlink' | 'other'; size: number }
export interface EnvironmentDirectory { path: string; entries: EnvironmentFileEntry[]; truncated: boolean }
export interface EnvironmentPreview { path: string; text: string | null; truncated: boolean; size: number }
export type EnvironmentFileRequest = { action: 'list' | 'preview' | 'download'; path: string } | { action: 'upload'; path: string; data: string };
