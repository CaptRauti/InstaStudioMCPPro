"""Read-only Windows first-use inventory. Never starts Studio or grants permission."""
import ctypes as c
from ctypes import wintypes as w
import configparser, json, os, shutil, stat, sys
from pathlib import Path


def require(value):
    if not value:
        raise ValueError('unverified')
    return value


def local(path, file=False):
    p = Path(path)
    require(p.is_absolute() and len(p.drive) == 2 and p.drive.lower() != 'e:')
    require('..' not in p.parts and not any(':' in s for s in p.parts[1:]))
    require(c.windll.kernel32.GetDriveTypeW(p.anchor) == 3)
    for component in [*reversed(p.parents), p]:
        s = component.lstat()
        require(not s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    require(p.resolve(strict=True) == p)
    if file:
        require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_size > 0)
        with p.open('rb') as stream:
            require(stream.read(1))
    else:
        require(stat.S_ISDIR(s.st_mode))
    return p


def folder(number):
    buf = c.create_unicode_buffer(260)
    require(c.windll.shell32.SHGetFolderPathW(None, number, None, 0, buf) == 0)
    return local(buf.value)


def account():
    # Query only the current process. Include deny-only Administrators membership.
    adv, kernel = c.windll.advapi32, c.windll.kernel32
    token = w.HANDLE()
    require(adv.OpenProcessToken(w.HANDLE(-1), 8, c.byref(token)))
    def info(kind):
        n = w.DWORD()
        adv.GetTokenInformation(token, kind, None, 0, c.byref(n))
        require(0 < n.value < 1048576)
        data = c.create_string_buffer(n.value)
        require(adv.GetTokenInformation(token, kind, data, n, c.byref(n)))
        return data
    class Entry(c.Structure):
        _fields_ = [('sid', c.c_void_p), ('flags', w.DWORD)]
    class Groups(c.Structure):
        _fields_ = [('count', w.DWORD), ('entries', Entry * 1)]
    try:
        elevation = w.DWORD.from_buffer(info(18)).value
        elevated = w.DWORD.from_buffer(info(20)).value
        raw = info(2)
        size = w.DWORD.from_buffer(raw).value
        require(size > 0)
        entries = (Entry * size).from_buffer(raw, Groups.entries.offset)
        def member(kind, enabled=False):
            return any(adv.IsWellKnownSid(c.c_void_p(e.sid), kind) and
                       (not enabled or e.flags & 4) for e in entries)
        return dict(defaultToken=elevation == 1, notElevated=elevated == 0,
                    noAdminGroup=not member(26), usersEnabled=member(27, True),
                    interactive=member(11, True), unrestricted=not adv.IsTokenRestricted(token))
    finally:
        kernel.CloseHandle(token)


def console():
    session = w.DWORD()
    k = c.windll.kernel32
    require(k.ProcessIdToSessionId(os.getpid(), c.byref(session)))
    return session.value > 0 and session.value == k.WTSGetActiveConsoleSessionId()


def stopped():
    import psutil
    for process in psutil.process_iter():
        try:
            if process.name().lower().startswith(('insta360', 'studio-', 'studio.exe')):
                return False
        except psutil.NoSuchProcess:
            continue
    return True


def no_update(base):
    cfg = configparser.ConfigParser(interpolation=None)
    cfg.read_string(local(base/'configure.ini', True).read_text(encoding='utf-8-sig'))
    return bool(cfg['General']['current_version'].strip()) and not cfg['General']['new_version'].strip()


def main():
    checks = {}
    def check(key, fn):
        try:
            checks[key] = bool(fn())
        except Exception:
            checks[key] = None
    try:
        checks.update(account())
    except Exception:
        checks['account'] = None
    check('activeConsole', console)
    check('studioStopped', stopped)
    check('quiet', lambda: os.getenv('INSTA360_QUIET', '1') == '1')
    check('noStudioOverrides', lambda: not any(k.startswith('INSTA360_') and k != 'INSTA360_QUIET' for k in os.environ))
    def own(p):
        home = folder(40)
        return p != home and p.is_relative_to(home)
    check('profileMatches', lambda: folder(40) == local(os.environ['USERPROFILE']))
    check('localAppData', lambda: own(folder(28)) and folder(28) == local(os.environ['LOCALAPPDATA']))
    check('ownDocuments', lambda: own(folder(5)))
    check('ownDesktop', lambda: own(folder(16)))
    def scratch():
        p = Path(sys.argv[1])
        require(own(p) and '..' not in p.parts)
        local(p)
        app = folder(28)/'Insta360'
        return len(sys.argv) == 2 and own(p) and not p.is_relative_to(app) and not app.is_relative_to(p) and not any(p.iterdir())
    check('emptyOwnScratch', scratch)
    def pristine():
        parent = local(folder(28)/'Insta360')
        return not any(p.name.lower() == 'insta360 studio' for p in parent.iterdir())
    check('noExistingStudioProfile', pristine)
    def install():
        base = folder(28)
        require(own(base))
        return base/'Insta360/Apps/Insta360 Studio'
    for name in ('Insta360 Studio.exe', 'studio_worker.dll'):
        check(name, lambda: local(install()/'current'/name, True))
    check('noPendingVersion', lambda: no_update(install()))
    # Windows system binaries can be serviced via hard links. Check the
    # canonical system location separately; never apply this to kit files.
    def system_shell():
        exe = local(folder(37)/'WindowsPowerShell/v1.0')/'powershell.exe'
        located = shutil.which('powershell.exe')
        require(located is not None and Path(located) == exe)
        s = exe.lstat()
        require(stat.S_ISREG(s.st_mode) and not s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        with exe.open('rb') as stream:
            return stream.read(2) == b'MZ'
    check('systemShellReadable', system_shell)
    for name in ('node.exe','ffprobe.exe','ffmpeg.exe'):
        check(name, lambda: local(shutil.which(name), True))
    repo = Path(__file__).absolute().parents[1]
    for name in ('src/server.mjs','src/native-gate.mjs','tests/mcp-call.mjs',
                 'node_modules/@modelcontextprotocol/sdk/package.json','node_modules/zod/package.json'):
        check(name, lambda: local(repo/name, True))
    blockers = [k for k,v in checks.items() if v is not True]
    blockers.extend(['separate-account-approval-unverified','effective-process-paths-unverified','export-dialog-unverified'])
    print(json.dumps(dict(checks=checks, blockers=blockers, activationAllowed=False), indent=2))
    return 1


if __name__ == '__main__':
    sys.exit(main())
