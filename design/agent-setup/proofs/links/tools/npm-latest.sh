# npm-latest: npm login with the newest npm, installed beside the one that ships with Node 22
setup(){ [ -x /opt/npm-latest/bin/npm ] || npm install -g --prefix /opt/npm-latest npm@latest >/dev/null 2>&1; }
CMD=(/opt/npm-latest/bin/npm login); VERSION_CMD="npm install -g --prefix /opt/npm-latest npm@latest >/dev/null 2>&1; /opt/npm-latest/bin/npm --version"
SENDS=(--send 'Press ENTER=>\r')
