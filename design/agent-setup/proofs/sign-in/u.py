#!/usr/bin/env python3
"""Helpers that never print secret-ish values.
u.py param NAME [helperlog]   -> raw value of a query parameter of the last URL given to the helper (for piping only)
u.py port [helperlog]         -> port of redirect_uri of that URL
u.py red                      -> stdin, ANSI stripped and redacted
u.py text FILE                -> FILE, ANSI stripped, redacted, blank lines squeezed
u.py urls FILE                -> redacted URLs found in FILE
u.py cmp HELPERLOG TERMLOG    -> is the helper URL identical to a URL printed in the terminal
"""
import sys, re, urllib.parse as up

KEEP = {'redirect_uri', 'scope', 'response_type', 'code_challenge_method', 'code'}
ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]')
URL = re.compile(r'https?://[^\s"\'<>\x1b\x07]+')

def strip(s):
    s = re.sub(r'\x1b\[\d*C', ' ', s)
    s = ANSI.sub('', s)
    return s.replace('\r\n', '\n').replace('\r', '\n')

def red_url(u):
    p = up.urlsplit(u)
    q = up.parse_qsl(p.query, keep_blank_values=True)
    parts = []
    for k, v in q:
        parts.append('%s=%s' % (k, v if k in KEEP else '<cut>'))
    s = '%s://%s%s' % (p.scheme, p.netloc, p.path)
    if parts: s += '?' + '&'.join(parts)
    if p.fragment: s += '#<cut>'
    return s

def red(s):
    s = URL.sub(lambda m: red_url(m.group(0)), s)
    s = re.sub(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<uuid>', s)
    s = re.sub(r'[A-Za-z0-9_\-]{24,}', lambda m: '<cut:%d>' % len(m.group(0)), s)
    return s

def last_helper_url(f):
    u = None
    for line in open(f, errors='replace'):
        if line.startswith('ARG:'):
            u = line[4:].rstrip('\n')
    return u

def read(f):
    return open(f, 'rb').read().decode('utf-8', 'replace')

c = sys.argv[1]
if c == 'param':
    u = last_helper_url(sys.argv[3] if len(sys.argv) > 3 else '/tmp/helper.log')
    sys.stdout.write(dict(up.parse_qsl(up.urlsplit(u).query))[sys.argv[2]])
elif c == 'port':
    u = last_helper_url(sys.argv[2] if len(sys.argv) > 2 else '/tmp/helper.log')
    r = dict(up.parse_qsl(up.urlsplit(u).query))['redirect_uri']
    sys.stdout.write(str(up.urlsplit(r).port))
elif c == 'red':
    sys.stdout.write(red(strip(sys.stdin.buffer.read().decode('utf-8', 'replace'))))
elif c == 'text':
    t = red(strip(read(sys.argv[2])))
    t = re.sub(r'[ \t]+\n', '\n', t)
    t = re.sub(r'\n{2,}', '\n', t)
    t = re.sub(r' {3,}', '  ', t)
    sys.stdout.write(t + '\n')
elif c == 'urls':
    seen = []
    for u in URL.findall(strip(read(sys.argv[2]))):
        r = red_url(u)
        if r not in seen: seen.append(r)
    for r in seen: print(r)
elif c == 'cmp':
    h = last_helper_url(sys.argv[2])
    t = strip(read(sys.argv[3]))
    us = URL.findall(t)
    print('helper_url_host_path:', up.urlsplit(h).netloc + up.urlsplit(h).path)
    print('printed_urls:', len(us), 'identical_to_helper:', [u == h for u in us])
    hq = dict(up.parse_qsl(up.urlsplit(h).query))
    for u in us:
        q = dict(up.parse_qsl(up.urlsplit(u).query))
        print(' printed host_path:', up.urlsplit(u).netloc + up.urlsplit(u).path,
              '| redirect_uri:', q.get('redirect_uri'),
              '| same state:', q.get('state') == hq.get('state'),
              '| same challenge:', q.get('code_challenge') == hq.get('code_challenge'),
              '| same client_id:', q.get('client_id') == hq.get('client_id'),
              '| params differing:', sorted(k for k in set(q) | set(hq) if q.get(k) != hq.get(k)))
