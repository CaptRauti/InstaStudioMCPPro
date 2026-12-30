"""Private N29 offline kit only. Keep this verifier separate and trusted.
Run with trusted Python -I -S -B. No Studio or arbitrary command launch.
"""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import zipfile

ZIP = '354167a2a97fa628cc17576c7dda2e9956446b9b6df378a12d4b0e3ca7631660'
MANIFEST = 'e5230d732e83ab6a2b4c5ea75c8feb1aba8772875f52054efe0a945cc8131fc9'
MEDIA = 'media/VID_20261119_132538_259.mp4'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def plain(p, folder):
    s = p.lstat()
    require(not s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT, 'redirect')
    require(stat.S_ISDIR(s.st_mode) if folder else stat.S_ISREG(s.st_mode) and s.st_nlink == 1, 'type/link')
    return s


def local(raw):
    require(re.fullmatch(r'[A-Za-z]:[\\/].+', raw) and raw[0].upper() != 'E', 'drive')
    require(all(x and x.strip(' .') == x and ':' not in x for x in re.split(r'[\\/]', raw[3:])), 'component')
    p = Path(raw)
    require(p.is_relative_to(Path.home()) and p != Path.home(), 'profile')
    for parent in reversed(p.parents):
        plain(parent, True)
    require(p.parent.resolve(strict=True) == p.parent, 'alias')
    return p


def pinned(p, expected):
    require(plain(p, False).st_size <= 20000000, 'size')
    data = p.read_bytes()
    require(digest(data) == expected, p.name + ' hash')
    return data


def verify(source, tree, extract):
    plain(source, True)
    manifest = json.loads(pinned(source/'inventory.json', MANIFEST))
    data = pinned(source/'StudioKit-runtime.zip', ZIP)
    dirs = {d.as_posix() for name in manifest for d in Path(name).parents if d != Path('.')}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        require(len(names) == len(set(n.lower() for n in names)) and set(names) == set(manifest), 'inventory')
        for i in z.infolist():
            require(stat.S_ISREG(i.external_attr >> 16) and all(re.fullmatch(r'[\w@-][\w@.-]*', a) for a in i.filename.split('/')), 'member')
            require(digest(z.read(i)) == manifest[i.filename], 'member hash')
        if extract:
            tree.mkdir()
            for d in sorted(dirs):
                (tree/d).mkdir()
            for name in names:
                with (tree/name).open('xb') as f:
                    f.write(z.read(name))
    seen = set()
    pending = [tree]
    while pending:
        parent = pending.pop()
        plain(parent, True)
        for p in parent.iterdir():
            name = p.relative_to(tree).as_posix()
            require(name in dirs or name in manifest, 'unexpected entry')
            seen.add(name)
            if name in dirs:
                pending.append(p)
            else:
                require(plain(p, False).st_size <= 30000000 and digest(p.read_bytes()) == manifest[name], 'file hash')
    require(seen == dirs | manifest.keys(), 'missing entry')
    return len(manifest)


def main(action, src, dest, *args):
    require(os.name == 'nt' and sys.flags.isolated and sys.flags.no_site, 'Windows python -I -S -B')
    require(action in ('extract', 'verify', 'prepare', 'audit', 'source'), 'offline actions only')
    source, tree = local(src), local(dest)
    require(not source.is_relative_to(tree) and not tree.is_relative_to(source), 'separate directories')
    require(len(args) == (2 if action in ('prepare', 'audit', 'source') else 0), 'arguments')
    if args:
        node, root = args
        require(re.fullmatch(r'[A-Za-z]:[\\/].+[\\/]node\.exe', node, re.I) and Path(node).is_file(), 'trusted absolute node.exe required')
        root = local(root)
        plain(root, True)
        require(all(not root.is_relative_to(p) and not p.is_relative_to(root) for p in (tree, source)), 'separate work area')
        require(not any(os.getenv(k) for k in ('NODE_OPTIONS', 'NODE_PATH')) and os.getenv('INSTA360_QUIET', '1') == '1', 'environment')
    count = verify(source, tree, action == 'extract')
    if not args:
        print(json.dumps(dict(files=count, verified=True, activationAllowed=False)))
        return 0
    cmd = ['tests/native-runtime.mjs', root] if action == 'source' else ['tests/native-kit.mjs', action, root]
    if action == 'prepare':
        cmd.append(tree/MEDIA)
    return subprocess.run([node, '--no-global-search-paths', *cmd], cwd=tree, timeout=120).returncode


if __name__ == '__main__':
    try:
        sys.exit(main(*sys.argv[1:]))
    except Exception as error:
        print('STOP:', error, file=sys.stderr)
        sys.exit(2)
