/** True for OpenSSH's "server not in known_hosts" failure, never for a changed key. */
export const isUnknownHostKey = (detail?: string) => !!detail && /host key is known for/i.test(detail) && !/has changed|IDENTIFICATION HAS CHANGED/i.test(detail);
