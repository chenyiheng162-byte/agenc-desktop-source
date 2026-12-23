#!/usr/bin/python3 -I
"""Stands where xfce4-terminal stands on a bench computer. It asks the bench for a window on the display it
was told, and stays as long as that window. The bench knows which display the person sees."""
import json, os, re, signal, sys, time
from pathlib import Path

SYS = Path('@SYS@')
font, big = 12, False
args, want = sys.argv[1:], {'display': os.environ.get('DISPLAY', ''), 'title': '', 'cols': 80, 'rows': 24, 'cwd': os.getcwd(), 'argv': [], 'hold': False}
while args:
    a = args.pop(0)
    key, eq, value = a.partition('=')

    def get():
        return value if eq else args.pop(0)
    if key in ('-x', '--execute'):
        want['argv'], args = args, []
    elif key in ('-e', '--command'):
        want['argv'] = ['/bin/sh', '-c', get()]
    elif key == '--display':
        want['display'] = get()
    elif key in ('-T', '--title'):
        want['title'] = get()
    elif key == '--working-directory':
        want['cwd'] = get()
    elif key == '--geometry':
        m = re.match(r'(\d+)x(\d+)', get())
        want['cols'], want['rows'] = int(m[1]), int(m[2])
    elif key in ('-H', '--hold'):
        want['hold'] = True
    elif key == '--font':
        font = int(re.search(r'(\d+)$', get())[1])
    elif key == '--maximize':
        big = True
if not want['argv']:
    want['argv'] = ['/bin/bash']
if not re.fullmatch(r':\d+(\.\d+)?', want['display']):
    sys.exit('xfce4-terminal: Cannot open display: ' + want['display'])
if big:
    # The whole of a 1920 x 1200 display. The bigger the letters, the fewer fit.
    want['cols'], want['rows'] = int(1920 / (font * 0.8)), int(1200 / (font * 1.6))
want['env'] = {k: v for k, v in os.environ.items() if k not in ('PWD', '_', 'SHLVL')}
folder = SYS / 'windows'
folder.mkdir(exist_ok=True)
name = '%d-%d' % (time.time_ns(), os.getpid())
tmp = folder / ('.' + name)
tmp.write_text(json.dumps(want))
tmp.rename(folder / (name + '.json'))
signal.signal(signal.SIGTERM, lambda *_: ((folder / (name + '.stop')).write_text(''), sys.exit(0)))
while not (folder / (name + '.closed')).exists():
    time.sleep(0.2)
