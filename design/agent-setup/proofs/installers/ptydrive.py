#!/usr/bin/env python3
# usage: ptydrive.py <seconds> <logfile> [--answer REGEX=TEXT ...] -- cmd args...
# runs cmd under a pty; when REGEX appears in output, sends TEXT (\n -> CR) once. Kills at time limit.
import os, pty, sys, time, select, re, signal, struct, fcntl, termios
secs=float(sys.argv[1]); log=sys.argv[2]; a=sys.argv[3:]; answers=[]
while a[0]!='--':
    assert a[0]=='--answer'; r,t=a[1].split('=',1); answers.append([re.compile(r.encode()), t.encode().decode('unicode_escape').encode(), False]); a=a[2:]
cmd=a[1:]
pid,fd=pty.fork()
if pid==0:
    os.environ.setdefault('TERM','xterm-256color'); os.execvp(cmd[0],cmd)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH',50,200,0,0))
buf=b''; t0=time.time(); status=None; f=open(log,'wb')
while True:
    left=secs-(time.time()-t0)
    if left<=0:
        try: os.killpg(os.getpgid(pid), signal.SIGKILL)
        except Exception: pass
        status='TIMEOUT'; break
    r,_,_=select.select([fd],[],[],min(left,0.5))
    if r:
        try: d=os.read(fd,65536)
        except OSError: d=b''
        if not d: break
        buf+=d; f.write(d); f.flush()
        for x in answers:
            if not x[2] and x[0].search(buf):
                x[2]=True; time.sleep(0.4); os.write(fd,x[1])
if status is None:
    _,st=os.waitpid(pid,0); status='exit=%d'%(os.waitstatus_to_exitcode(st))
else:
    try: os.waitpid(pid,0)
    except Exception: pass
print('== PTYDRIVE %s after %.1fs; answers sent: %s' % (status, time.time()-t0, [x[0].pattern.decode() for x in answers if x[2]]))