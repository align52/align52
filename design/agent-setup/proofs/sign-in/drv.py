#!/usr/bin/env python3
"""Run a command under a pty, log its output, optionally type text when a pattern shows.
usage: drv.py --log F --timeout N [--send 'PATTERN::TEXT']... -- cmd args
PATTERN '@12' means: at 12 s after start. TEXT takes python escapes (\\r, \\x1b...).
Writes F (raw bytes), F.meta (json: exit, elapsed, timed_out, sends with times, first-seen times).
"""
import os, pty, sys, time, select, struct, fcntl, termios, re, json, signal, argparse

ap = argparse.ArgumentParser()
ap.add_argument('--log', required=True)
ap.add_argument('--timeout', type=float, default=30)
ap.add_argument('--send', action='append', default=[])
ap.add_argument('--mark', action='append', default=[], help='record time a pattern is first seen')
ap.add_argument('--cols', type=int, default=3000)
ap.add_argument('cmd', nargs=argparse.REMAINDER)
a = ap.parse_args()
cmd = a.cmd[1:] if a.cmd and a.cmd[0] == '--' else a.cmd

ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]')
def strip(b):
    s = b.decode('utf-8', 'replace')
    s = re.sub(r'\x1b\[\d*C', ' ', s)
    return ANSI.sub('', s)

sends = []
for s in a.send:
    p, t = s.split('::', 1)
    sends.append((p, t.encode().decode('unicode_escape').encode('latin-1')))

pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, a.cols, 0, 0))
t0 = time.time()
buf = b''
pos = 0
meta = {'cmd': cmd, 'sends': [], 'marks': {}, 'timed_out': False, 'exit': None}
out = open(a.log, 'wb')
status = None
while True:
    el = time.time() - t0
    if el > a.timeout:
        meta['timed_out'] = True
        try: os.kill(pid, signal.SIGTERM)
        except Exception: pass
        time.sleep(0.5)
        try: os.kill(pid, signal.SIGKILL)
        except Exception: pass
        break
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            d = os.read(fd, 65536)
        except OSError:
            d = b''
        if not d:
            break
        buf += d
        out.write(d); out.flush()
    txt = strip(buf)
    for m in a.mark:
        if m not in meta['marks'] and m in txt:
            meta['marks'][m] = round(time.time() - t0, 2)
    if sends:
        p, t = sends[0]
        hit = False
        if p.startswith('@'):
            hit = el >= float(p[1:])
        else:
            i = txt.find(p, pos)
            if i >= 0:
                hit = True
                pos = i + len(p)
                time.sleep(0.7)
        if hit:
            if b"{STATE}" in t:
                import subprocess
                t = t.replace(b"{STATE}", subprocess.check_output(["python3", "/poc/u.py", "param", "state", os.environ["HELPER_LOG"]]))
            os.write(fd, t)
            meta['sends'].append({'pattern': p, 'at': round(time.time() - t0, 2), 'bytes': len(t)})
            sends.pop(0)
try:
    _, status = os.waitpid(pid, 0)
    meta['exit'] = os.waitstatus_to_exitcode(status)
except Exception as e:
    meta['exit'] = 'err:%s' % e
meta['elapsed'] = round(time.time() - t0, 2)
out.close()
json.dump(meta, open(a.log + '.meta', 'w'))
print(json.dumps({k: meta[k] for k in ('exit', 'elapsed', 'timed_out', 'sends', 'marks')}))
