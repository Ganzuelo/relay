// Executed only in the container. Descriptor-relative operations reject symlinks at every path component,
// including during concurrent renames. No host path or container-supplied path is ever used by the host filesystem.
export const ENVIRONMENT_FILES_PY = String.raw`
import os, sys, json, stat, base64
q = json.load(sys.stdin)
parts = q['path'].split('/') if q['path'] else []
if len(q['path']) > 4096 or any(p in ('', '.', '..') or '\x00' in p for p in parts):
    raise ValueError('Use a relative workspace path without dot segments.')
root = os.open('/home/agent', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
def directory(items):
    fd = os.dup(root)
    try:
        for part in items:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        return fd
    except:
        os.close(fd)
        raise
if q['action'] == 'list':
    fd = directory(parts)
    entries = []
    truncated = False
    try:
        with os.scandir(fd) as scan:
            for e in scan:
                if len(entries) >= 500:
                    truncated = True
                    break
                try: s = e.stat(follow_symlinks=False)
                except FileNotFoundError: continue
                kind = 'symlink' if stat.S_ISLNK(s.st_mode) else 'directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else 'other'
                entries.append(dict(name=e.name, kind=kind, size=s.st_size))
    finally: os.close(fd)
    entries.sort(key=lambda e: (e['kind'] != 'directory', e['name'].lower()))
    result = dict(path=q['path'], entries=entries, truncated=truncated)
else:
    if not parts: raise ValueError('Select a file.')
    parent = directory(parts[:-1])
    try:
        if q['action'] == 'upload':
            data = base64.b64decode(q['data'], validate=True)
            if len(data) > 524288: raise ValueError('File transfers are limited to 512 KiB.')
            fd = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            try:
                with os.fdopen(fd, 'wb') as f: f.write(data)
            except:
                os.unlink(parts[-1], dir_fd=parent)
                raise
            result = dict(path=q['path'], size=len(data))
        else:
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            with os.fdopen(fd, 'rb') as f:
                s = os.fstat(f.fileno())
                if not stat.S_ISREG(s.st_mode): raise ValueError('Only regular files can be opened.')
                limit = 65536 if q['action'] == 'preview' else 524288
                data = f.read(limit + 1)
                truncated = len(data) > limit
                if q['action'] == 'download' and truncated: raise ValueError('File transfers are limited to 512 KiB.')
                data = data[:limit]
                if q['action'] == 'preview':
                    try: text = data.decode('utf-8', errors='strict') if b'\x00' not in data else None
                    except UnicodeDecodeError: text = None
                    result = dict(path=q['path'], text=text, size=s.st_size, truncated=truncated)
                else:
                    result = dict(path=q['path'], data=base64.b64encode(data).decode('ascii'), size=len(data))
    finally: os.close(parent)
os.close(root)
print(json.dumps(result))
`;
