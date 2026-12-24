#!/usr/bin/python3 -I
"""Stands where /usr/bin/bwrap stands on a bench computer.
mode "genuine": the genuine bubblewrap runs with the same mounts, plus the bench's clock and network.
mode "plain":   no namespaces. The program gets the same view of paths from the bench's shim: what is not
                mounted does not exist, read-only stays read-only, no network without --share-net.
This is a stand-in for tests of behavior. It isolates nothing."""
import ctypes, json, os, shutil, signal, socket, stat, sys, time
from pathlib import Path

SYS = Path('@SYS@')
conf = json.loads((SYS / 'bwrap.json').read_text())
args = sys.argv[1:]


def fail(text):
    sys.stderr.write('bwrap: ' + text + '\n')
    sys.exit(1)


if args == ['--version']:
    print('bubblewrap 0.12.0')
    sys.exit(0)

# The table of this computer: seen path to true path.
rows = []
for line in (SYS / 'map').read_text().splitlines():
    bits = line.split('\t')
    if len(bits) == 3:
        rows.append(bits)
rows.sort(key=lambda r: -len(r[1]))


def real(seen):
    seen = os.path.normpath(seen)
    for kind, virt, to in rows:
        if seen == virt or seen.startswith(virt.rstrip('/') + '/'):
            return None if kind == 'h' else to + seen[len(virt):]
    return seen


ZERO = {'--unshare-all', '--share-net', '--unshare-user', '--unshare-user-try', '--unshare-ipc', '--unshare-pid',
        '--unshare-net', '--unshare-uts', '--unshare-cgroup', '--unshare-cgroup-try', '--die-with-parent',
        '--new-session', '--clearenv', '--as-pid-1', '--disable-userns', '--assert-userns-disabled'}
ONE = {'--unsetenv', '--tmpfs', '--dir', '--dev', '--proc', '--mqueue', '--chdir', '--hostname', '--uid', '--gid',
       '--cap-drop', '--cap-add', '--remount-ro', '--perms', '--size', '--seccomp', '--add-seccomp-fd', '--lock-file',
       '--sync-fd', '--block-fd', '--info-fd', '--json-status-fd', '--argv0', '--args', '--userns', '--userns2', '--pidns',
       '--userns-block-fd', '--exec-label', '--file-label'}
TWO = {'--setenv', '--ro-bind', '--ro-bind-try', '--bind', '--bind-try', '--dev-bind', '--dev-bind-try', '--symlink',
       '--file', '--bind-data', '--ro-bind-data', '--chmod'}
steps, i = [], 0
while i < len(args):
    a = args[i]
    if a == '--':
        i += 1
        break
    if a in ZERO:
        steps.append((a,))
        i += 1
    elif a in ONE:
        if i + 1 >= len(args):
            fail(a + ' takes an argument')
        if a == '--args':
            with os.fdopen(int(args[i + 1]), 'rb') as f:
                args[i:i + 2] = [x.decode() for x in f.read().split(b'\0')[:-1]]
            continue
        steps.append((a, args[i + 1]))
        i += 2
    elif a in TWO:
        if i + 2 >= len(args):
            fail(a + ' takes two arguments')
        steps.append((a, args[i + 1], args[i + 2]))
        i += 3
    elif a.startswith('--'):
        fail('Unknown option ' + a)
    else:
        break
command = args[i:]
if not command:
    fail('no command specified')
flags = {s[0] for s in steps if len(s) == 1}
nonet = ('--unshare-net' in flags or '--unshare-all' in flags) and '--share-net' not in flags
libc = ctypes.CDLL(None, use_errno=True)


def source(option, path):
    # This program sees the computer's paths itself, so it looks there and only then names the true place.
    seen = os.path.realpath(path)
    if not os.path.exists(seen):
        if option.endswith('-try'):
            return None
        fail("Can't find source path " + path + ': No such file or directory')
    return real(seen)


if conf['mode'] == 'genuine':
    out = ['bwrap']
    for s in steps:
        if s[0] in ('--ro-bind', '--ro-bind-try', '--bind', '--bind-try', '--dev-bind', '--dev-bind-try'):
            to = source(s[0], s[1])
            if to is not None:
                out += [s[0].removesuffix('-try'), to, s[2]]
        else:
            out += s
    empty = SYS / 'empty-map'
    empty.write_text('')
    for name, to in (('bench.so', SYS / 'bench.so'), ('ctl', SYS / 'ctl'), ('map', empty), ('ca.pem', SYS / 'ca.pem')):
        out += ['--ro-bind', str(to), '/bench/' + name]
    for key, name in (('LD_PRELOAD', 'bench.so'), ('GB_SO', 'bench.so'), ('GB_CTL', 'ctl'), ('GB_MAP', 'map'), ('GB_CA', 'ca.pem')):
        out += ['--setenv', key, '/bench/' + name]
    # The shim keeps itself out of this one program: bubblewrap sees this machine as it is.
    os.execve(str(SYS / 'genuine'), [*out, *command], {**os.environ, 'GB_OFF': '1'})

box = SYS / 'boxes' / (str(int(time.time() * 1000)) + '-' + os.urandom(4).hex())
box.mkdir(parents=True, mode=0o700)
mounts, count = [], 0


def fresh(kind):
    global count
    count += 1
    to = box / (kind + str(count))
    return to


def place(virt, to, ro=False, folder=True):
    virt = os.path.normpath(virt)
    # As in bubblewrap, the mount point shows up in the folder around it.
    around = [m for m in mounts if virt.startswith(m[0].rstrip('/') + '/') and m[3]]
    if around:
        parent = max(around, key=lambda m: len(m[0]))
        spot = Path(parent[1] + virt[len(parent[0].rstrip('/')):])
        spot.parent.mkdir(parents=True, exist_ok=True)
        if not spot.exists():
            spot.mkdir() if folder else spot.touch()
    mounts[:] = [m for m in mounts if m[0] != virt and not m[0].startswith(virt.rstrip('/') + '/')]
    mounts.append([virt, str(to), ro, str(to).startswith(str(box))])


top = fresh('root')
top.mkdir()
mounts.append(['/', str(top), False, True])
env = dict(os.environ)
cwd, mode = None, None
for s in steps:
    option = s[0]
    if option == '--clearenv':
        env = {'PWD': '/'}
    elif option == '--setenv':
        env[s[1]] = s[2]
    elif option == '--unsetenv':
        env.pop(s[1], None)
    elif option == '--chdir':
        cwd = s[1]
    elif option == '--perms':
        mode = int(s[1], 8)
    elif option in ('--ro-bind', '--ro-bind-try', '--bind', '--bind-try', '--dev-bind', '--dev-bind-try'):
        to = source(option, s[1])
        if to is not None:
            place(s[2], to, option.startswith('--ro'), os.path.isdir(s[1]))
            # As in bubblewrap, what has a place of its own below it comes along: Node.js in /usr/local/bin of this computer.
            base = os.path.realpath(s[1]).rstrip('/')
            for kind, virt, true in reversed(rows):
                if kind != 'h' and virt.startswith(base + '/'):
                    place(s[2].rstrip('/') + virt[len(base):], true, kind == 'r' or option.startswith('--ro'), os.path.isdir(true))
    elif option == '--tmpfs' or option == '--dir':
        if option == '--dir' and any(os.path.normpath(s[1]) == m[0] for m in mounts):
            continue
        to = fresh('dir')
        to.mkdir(mode=mode or 0o755)
        place(s[1], to)
        mode = None
    elif option in ('--dev', '--proc'):
        place(s[1], '/dev' if option == '--dev' else '/proc')
        if option == '--proc' and nonet:
            lo = fresh('netdev')
            lo.write_text('Inter-|   Receive                                                |  Transmit\n'
                          ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n'
                          '    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0\n')
            mounts.append([s[1].rstrip('/') + '/net/dev', str(lo), True, False])
    elif option == '--remount-ro':
        for m in mounts:
            if m[0] == os.path.normpath(s[1]):
                m[2] = True
    elif option in ('--seccomp', '--add-seccomp-fd'):
        os.close(int(s[1]))
    elif option == '--symlink':
        place(s[2], real(os.path.normpath(os.path.join(os.path.dirname(s[2]), s[1]))) or '/gb-nothing-here')
    elif option in ('--file', '--bind-data', '--ro-bind-data'):
        to = fresh('file')
        with os.fdopen(int(s[1]), 'rb') as f:
            to.write_bytes(f.read())
        to.chmod(mode or 0o600)
        place(s[2], to, option == '--ro-bind-data', False)
        mode = None
view = box / 'map'
view.write_text('\n'.join(['root\t' + conf['root'], 'strict', *(['nonet'] if nonet else []),
                           *(('r' if ro else '-') + '\t' + virt + '\t' + to for virt, to, ro, _ in mounts)]) + '\n')
env['GB_NEXT'] = str(view)


def see(path):
    best = max((m for m in mounts if path == m[0] or path.startswith(m[0].rstrip('/') + '/')), key=lambda m: len(m[0]))
    return best[1].rstrip('/') + '/' + path[len(best[0].rstrip('/')):].lstrip('/')


start = see(os.path.normpath(cwd or '/'))
if not os.path.isdir(start):
    fail("Can't chdir to " + str(cwd) + ': No such file or directory')
libc.prctl(36, 1, 0, 0, 0)
parent = os.getpid()
# AgenC closes the folders of a command when its room stands (stream 3), and then lets it begin. The genuine room has them open by
# then. Here their paths are all there is, so this program stands between the two and opens the way again before the command begins.
closes = [d for d in {os.path.dirname(os.path.dirname(s[1])) for s in steps if s[0] == '--bind'} if os.path.basename(d).startswith('.room-')]
ours, theirs = socket.socketpair() if closes and stat.S_ISSOCK(os.fstat(3).st_mode) else (None, None)
child = os.fork()
if child == 0:
    if theirs:
        os.dup2(theirs.fileno(), 3)
    if '--die-with-parent' in flags:
        libc.prctl(1, signal.SIGKILL, 0, 0, 0)
        if os.getppid() != parent:
            os._exit(1)
    if '--new-session' in flags:
        os.setsid()
    os.chdir(start)
    os.execve(conf['enter'], ['enter', *command], env)


def family(pid):
    out = []
    try:
        for task in os.listdir('/proc/%d/task' % pid):
            for kid in Path('/proc/%d/task/%s/children' % (pid, task)).read_text().split():
                out += [int(kid), *family(int(kid))]
    except OSError:
        pass
    return out


if '--die-with-parent' in flags:
    libc.prctl(1, signal.SIGKILL, 0, 0, 0)
if theirs:
    theirs.close()
    stands = ours.recv(1)
    if stands and os.write(3, stands) and os.read(3, 1):
        for d in closes:
            os.chmod(d, 0o100)
        ours.send(b'\n')
    ours.close()
    os.close(3)
while True:
    pid, status = os.wait()
    if pid == child:
        break
if '--unshare-pid' in flags or '--unshare-all' in flags:
    for pid in family(os.getpid()):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
shutil.rmtree(box, ignore_errors=True)
code = os.waitstatus_to_exitcode(status)
sys.exit(code if code >= 0 else 128 - code)
