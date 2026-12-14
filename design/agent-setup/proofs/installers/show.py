#!/usr/bin/env python3
# usage: show.py <logfile> [maxlines]  -- prints pty log with ANSI stripped and secret URL parameters redacted
import re,sys
t=open(sys.argv[1],'rb').read().decode('utf8','replace'); n=int(sys.argv[2]) if len(sys.argv)>2 else 60
t=re.sub(r'\x1b\][^\x07\x1b]*(\x07|\x1b\\)','',t)
t=re.sub(r'\x1b\[[0-9;?<>=]*[a-zA-Z]','\n',t); t=re.sub(r'\x1b[()][A-Z0-9]|\x1b[=>78M]','',t)
K=r'(state|code_challenge|client_id|nonce|user_code|device_code|code|session_id|request_id|id|token)=([^&\s]+)'
t=re.sub(r'https?://\S+',lambda m:re.sub(K,lambda k:k.group(1)+'=<REDACTED>',m.group(0)),t)
out=[]
for l in t.replace('\r','\n').split('\n'):
    l=l.rstrip()
    if l.strip() and (not out or out[-1]!=l): out.append(l)
print('\n'.join(x[:500] for x in out[-n:]))