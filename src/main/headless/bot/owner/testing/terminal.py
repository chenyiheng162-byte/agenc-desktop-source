#!/usr/bin/env python3
"""For tests only: run a program in a terminal of its own and talk JSON lines about it.

As `terminal.py <columns> <rows> <program...>` it talks over stdin and stdout. Under the name xfce4-terminal it is a
window on a display: it takes that program's arguments, says them to the test over the socket in AGENC_TEST_ROOM, and
hears from there how large it is.

in:  {"write": "<base64>"} | {"resize": [columns, rows]} | {"hangup": true} | {"kill": <signal>} | {"hold": true}
out: {"window": [<arguments>], "display": ":1", "pid": 7} | {"data": "<base64>"} ... {"exit": <status>}
"""
import base64, fcntl, json, os, pty, select, signal, socket, struct, sys, termios

window = os.path.basename(sys.argv[0]) == "xfce4-terminal"
if window:
    link = socket.socket(socket.AF_UNIX)
    link.connect(os.environ["AGENC_TEST_ROOM"])
    orders = link.fileno()
    at = sys.argv.index("--execute")
    given, command = sys.argv[1:at], sys.argv[at + 1:]
else:
    orders, given, command = 0, [], sys.argv[3:]


def say(value):
    line = (json.dumps(value) + "\n").encode()
    if window:
        try:
            link.sendall(line)
        except OSError:
            pass
    else:
        os.write(1, line)


held = b""


def heard():
    """The next whole orders, or None when the test hung up."""
    global held
    chunk = os.read(orders, 65536)
    if not chunk:
        return None
    held += chunk
    *lines, held = held.split(b"\n")
    return [json.loads(line) for line in lines]


if window:
    say({"window": given, "display": os.environ.get("DISPLAY"), "pid": os.getpid()})
    first = []
    while not first:
        first = heard()
        if first is None:
            sys.exit(1)
    columns, rows = first[0]["size"]
else:
    columns, rows = int(sys.argv[1]), int(sys.argv[2])

pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
    os.execvp(command[0], command)
say({"program": pid})

hold = False
watch = [master, orders]
while master in watch:
    for fd in select.select(watch, [], [])[0]:
        if fd == master:
            try:
                data = os.read(master, 65536)
            except OSError:
                data = b""
            if not data:
                watch.remove(master)
                break
            say({"data": base64.b64encode(data).decode()})
            continue
        given = heard()
        if given is None:
            watch.remove(orders)
            os.kill(pid, signal.SIGKILL)
            continue
        for order in given:
            if "write" in order:
                os.write(master, base64.b64decode(order["write"]))
            elif "resize" in order:
                w, h = order["resize"]
                fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", h, w, 0, 0))
            elif "hold" in order:
                hold = order["hold"]
            elif "kill" in order:
                os.kill(pid, order["kill"])
            elif "hangup" in order:
                os.close(master)
                watch.remove(master)
                break
        if master not in watch:
            break
_, status = os.waitpid(pid, 0)
say({"exit": os.waitstatus_to_exitcode(status)})
# Some windows stay with the last page of a program that is long gone.
while hold and orders in watch and heard() is not None:
    pass
