#!/usr/bin/env python3
# drive.py: run one command under a pty and strace, answer its prompts, then print a redacted report of output, stand-in calls, program starts and listening sockets
import argparse, fcntl, os, pty, re, select, signal, struct, subprocess, sys, termios, time

ap = argparse.ArgumentParser()
ap.add_argument('--label', default='run')
ap.add_argument('--timeout', type=float, default=30)       # hard limit in seconds
ap.add_argument('--after-open', type=float, default=5)     # keep running this long after the first stand-in call
ap.add_argument('--send', action='append', default=[])     # 'regex=>text': typed once when the regex first matches new output
ap.add_argument('--nopty', action='store_true')            # no terminal: stdin is /dev/null, output is a pipe
ap.add_argument('cmd', nargs=argparse.REMAINDER)
a = ap.parse_args()
cmd = a.cmd[1:] if a.cmd and a.cmd[0] == '--' else a.cmd
REC = os.environ.setdefault('REC_LOG', '/tmp/rec.log')
ST = '/tmp/strace.log'
for f in (REC, ST):
    if os.path.exists(f): os.remove(f)
full = ['strace', '-f', '-qq', '-ttt', '-s', '3000', '-e', 'trace=execve,bind,listen,connect', '-o', ST] + cmd
rules = [(re.compile(r.split('=>', 1)[0]), r.split('=>', 1)[1].encode().decode('unicode_escape')) for r in a.send]

# one-time values must never reach the disk: every line of the report goes through this
def redact(s):
    s = re.sub(r'(?i)\b(state|code_challenge|code|user_code|nonce|device_code|t|token|ticket|session_id|sessionid|session|challenge|public_key|request_id|otp|key|id|cid|login_hint|sid|port_token|token_name|verifier|csrf|next|payload|signature|requestor|request|auth|sig|hmac|secret|data|X-Amz-[A-Za-z-]+)=([^&\s"\'\]\\]+)', r'\1=<redacted>', s)
    s = re.sub(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<redacted>', s)
    s = re.sub(r'\b[A-Z0-9]{4}-[A-Z0-9]{4}\b', '<redacted>', s)
    s = re.sub(r'(?<![\w.-])[A-Za-z0-9_-]{28,}(?![/\w.])', '<redacted>', s)
    s = re.sub(r'(?i)((?:pairing|one-time|verification|device|user|confirmation)[ -]code[^:\n]{0,30}:\s*)(\S+)', r'\1<redacted>', s)
    s = re.sub(r'(?i)(enter (?:the )?code\s+)(\S+)', r'\1<redacted>', s)
    return s

ansi = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>()][0-9A-B]?|\r')
t0 = time.time()
if a.nopty:
    r, w = os.pipe()
    p = subprocess.Popen(full, stdin=subprocess.DEVNULL, stdout=w, stderr=w, start_new_session=True)
    os.close(w); pid, fd = p.pid, r
else:
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(full[0], full)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 400, 0, 0))
chunks, buf, pos, opened, exited, sent = [], '', 0, None, None, []
while True:
    now = time.time() - t0
    if now > a.timeout: break
    if opened is None and os.path.exists(REC): opened = now
    slow = float(os.environ.get('STANDIN_SLEEP') or 0)
    if opened is not None and now > opened + a.after_open + slow: break
    rl, _, _ = select.select([fd], [], [], 0.2)
    if rl:
        try: d = os.read(fd, 65536)
        except OSError: d = b''
        if not d:
            exited = now; break
        if b'[6n' in d and not a.nopty: os.write(fd, b'[1;1R')   # answer "where is the cursor" as a real terminal would
        txt = ansi.sub('', d.decode('utf-8', 'replace'))
        chunks.append((now, txt)); buf += txt
        for rx, text in rules:
            m = rx.search(buf, pos)
            if m and not a.nopty:
                pos = m.end(); time.sleep(0.4); os.write(fd, text.encode()); sent.append((time.time() - t0, rx.pattern))
# what is listening at the moment the harness stops the tool (address family and port as the kernel sees them)
try: listening = subprocess.run(['ss', '-ltnH'], capture_output=True, text=True, timeout=5).stdout
except Exception as e: listening = 'ss failed: %s' % e
status = None
try:
    wp, st = os.waitpid(pid, os.WNOHANG)
    if wp: status = os.waitstatus_to_exitcode(st)
except ChildProcessError: pass
try: os.killpg(pid, signal.SIGKILL)
except ProcessLookupError: pass
subprocess.run(['pkill', '-9', '-f', 'strace'], stderr=subprocess.DEVNULL)

out = []
out.append('=' * 100)
out.append('RUN %s' % a.label)
out.append('cmd: ' + ' '.join(cmd))
out.append('env: BROWSER=[%s] DISPLAY=[%s] stand-ins-first-on-PATH=%s STANDIN_EXIT=%s STANDIN_SLEEP=%s terminal=%s' % (
    os.environ.get('BROWSER', '<unset>'), os.environ.get('DISPLAY', '<unset>'), ('yes-plus-xdg-settings' if os.environ.get('PATH', '').startswith('/standins-x') else 'yes-without-exe-names' if os.environ.get('PATH', '').startswith('/standins-nowin') else 'yes') if os.environ.get('PATH', '').startswith('/standins') else 'no',
    os.environ.get('STANDIN_EXIT', '0'), os.environ.get('STANDIN_SLEEP', '0'), 'no' if a.nopty else 'pty'))
out.append('/.dockerenv: %s' % ('present' if os.path.exists('/.dockerenv') else 'REMOVED for this run (so that libraries take the container for a WSL distribution)'))
out.append('end: %s; exit status %s' % ('tool exited at %.1fs' % exited if exited is not None else 'stopped by harness at %.1fs' % (time.time() - t0), status))
out.append('--- output of the tool (seconds since start; ">>" marks what the harness typed)')
ev = [(t, 'out', x) for t, x in chunks] + [(t, 'send', x) for t, x in sent]
for t, k, x in sorted(ev, key=lambda e: e[0]):
    if k == 'send': out.append('[%5.1f] >> typed in answer to /%s/' % (t, x))
    else:
        for ln in x.split('\n'):
            if ln.strip(): out.append('[%5.1f] %s' % (t, ln.rstrip()[:1500]))
out.append('--- stand-in calls')
win = None
if os.path.exists(REC):
    rec = open(REC).read(); out.append(rec.rstrip())
    ts = re.findall(r'^STANDIN name=\S+ argc=\d+ t=([\d.]+)', rec, re.M); te = re.findall(r'^STANDIN-END .* t=([\d.]+)', rec, re.M)
    if ts and te: win = (float(ts[0]), float(te[0]))
else: out.append('(none)')
# program starts: one line per program name tried, in order; a name not found anywhere on PATH is one "not found" line
out.append('--- programs the tool tried to start (execve, in order; repeats of the same name collapsed)')
skip_own = os.path.basename(cmd[0])
last, binds, conns, inwin = None, [], 0, {'connect': 0, 'bind': 0}
if os.path.exists(ST):
    for ln in open(ST, errors='replace'):
        m = re.match(r'(\d+)\s+([\d.]+)\s+(\w+)\((.*)', ln)
        if not m: continue
        ts, call, rest = float(m.group(2)), m.group(3), m.group(4)
        if call == 'execve':
            pm = re.match(r'"([^"]*)", (\[.*?\])(?:, .*?)? = (-?\d+)( \w+)?', rest)
            if not pm: continue
            path, argv, rc, err = pm.group(1), pm.group(2), pm.group(3), (pm.group(4) or '').strip()
            name = os.path.basename(path); res = 'started' if rc == '0' else 'not found' if err == 'ENOENT' else err
            if name in ('basename', 'date', 'cut', 'tr', 'cat', 'sleep') and res == 'started': continue   # the stand-in's own helpers
            key = (name, res)
            if key == last: continue
            if res != 'started' and last and last[0] == name: continue
            last = key
            out.append('  %-10s %s  argv=%s' % (res, path if (res == 'started' or path.startswith('/mnt/') or '/Windows/' in path) else name, argv[:1200] if res == 'started' else ''))
        elif call in ('bind', 'connect') and ('AF_INET' in rest):
            if win and win[0] <= ts <= win[1]: inwin[call] += 1
            if call == 'bind': binds.append(re.sub(r'^\d+, ', '', rest.strip()))
            else: conns += 1
        elif call == 'listen':
            binds.append('listen(' + rest.strip())
out.append('--- sockets the tool bound or listened on (AF_INET/AF_INET6 only)')
seen = set()
for b in binds:
    if 'sin_port=htons(0)' in b and 'INADDR_ANY' in b: continue
    if 'sin6_port=htons(0)' in b and '"::"' in b: continue
    if b not in seen: seen.add(b); out.append('  ' + b)
if not binds: out.append('  (none)')
out.append('--- listening TCP sockets when the harness stopped the tool (ss -ltn: local address:port)')
ls_ = [' '.join(l.split()[3:4]) for l in listening.splitlines() if l.strip()]
out.append('  ' + (', '.join(ls_) if ls_ else '(none)'))
out.append('--- network: %d outgoing connect() calls in total' % conns)
if win: out.append('--- while the stand-in was running (%.1fs): %d connect(), %d bind() by the tool' % (win[1] - win[0], inwin['connect'], inwin['bind']))
print(redact('\n'.join(out)))
