/** An IPC failure as the user should read it: without Electron's "Error invoking remote method" prefix. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
}
