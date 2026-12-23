"""Hosts one program of a bench computer: a terminal or plain pipes. It keeps every process the program
leaves behind, so that a sleep or a power cut reaches all of them. Not part of the product."""
import ctypes, errno, fcntl, json, os, select, signal, struct, sys, termios

PR_SET_PDEATHSIG, PR_SET_CHILD_SUBREAPER = 1, 36
libc = ctypes.CDLL(None, use_errno=True)
want = json.loads(sys.argv[1])
events = os.fdopen(want['events'], 'w', buffering=1)
control = want['control']


def say(**what):
    try:
        events.write(json.dumps(what) + '\n')
    except (BrokenPipeError, ValueError):
        pass


libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
libc.prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
if want.get('comm'):
    # A program looks at its parents to learn whether a window shows it.
    libc.prctl(15, want['comm'].encode(), 0, 0, 0)
size = want.get('size')
master = slave = None
if size:
    master, slave = os.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', size[1], size[0], 0, 0))
child = os.fork()
if child == 0:
    try:
        os.setsid()
        if size:
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            for fd in (0, 1, 2):
                os.dup2(slave, fd)
        os.closerange(3, 256)
        os.chdir(want['cwd'])
        os.umask(want.get('umask', 0o022))
        for sig in (signal.SIGPIPE, signal.SIGINT):
            signal.signal(sig, signal.SIG_DFL)
        os.execve(want['enter'], [want['enter'], *want['argv']], want['env'])
    except BaseException as error:
        os.write(2, ('host: ' + str(error) + '\n').encode())
        os._exit(127)
if size:
    os.close(slave)
say(pid=child)
os.set_blocking(control, False)
if size:
    os.set_blocking(0, False)
    os.set_blocking(master, False)
pending = b''
rest = ''
wake_r, wake_w = os.pipe()
os.set_blocking(wake_w, False)
os.set_blocking(wake_r, False)
signal.set_wakeup_fd(wake_w)
signal.signal(signal.SIGCHLD, lambda *_: None)
open_input = bool(size)
alive = True
while True:
    while True:
        try:
            pid, status = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            if not alive:
                if master is not None:
                    try:
                        while data := os.read(master, 65536):
                            os.write(1, data)
                    except OSError:
                        pass
                say(empty=True)
                sys.exit(0)
            break
        if not pid:
            break
        if pid == child:
            alive = False
            if master is not None:
                try:
                    while data := os.read(master, 65536):
                        os.write(1, data)
                except OSError:
                    pass
            say(exit=os.waitstatus_to_exitcode(status))
    reads = [control, wake_r]
    if master is not None:
        reads.append(master)
        if open_input:
            reads.append(0)
    ready, write, _ = select.select(reads, [master] if master is not None and pending else [], [], 5)
    if wake_r in ready:
        try:
            os.read(wake_r, 4096)
        except BlockingIOError:
            pass
    if master is not None and master in ready:
        try:
            data = os.read(master, 65536)
            if data:
                os.write(1, data)
        except OSError as error:
            if error.errno == errno.EIO:
                os.close(master)
                master = None
    if 0 in ready:
        data = os.read(0, 65536)
        if data:
            pending += data
        else:
            open_input = False
    if master is not None and pending and (write or pending):
        try:
            pending = pending[os.write(master, pending):]
        except BlockingIOError:
            pass
        except OSError:
            pending = b''
    if control in ready:
        data = os.read(control, 65536)
        if not data:
            os._exit(0)
        rest += data.decode()
        *lines, rest = rest.split('\n')
        for line in lines:
            order = json.loads(line)
            if 'size' in order and master is not None:
                fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', order['size'][1], order['size'][0], 0, 0))
            if order.get('close') and master is not None:
                # The window is closed: the system sends the hang-up to the program in it.
                os.close(master)
                master = None
