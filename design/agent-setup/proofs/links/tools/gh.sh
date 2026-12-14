# gh: GitHub CLI web sign-in for github.com
CMD=(gh auth login --hostname github.com --web); VERSION_CMD="gh --version"
SENDS=(--send 'preferred protocol[^\n]*\n[^\n]*HTTPS=>\r' --send 'Authenticate Git with your GitHub credentials=>n\r' --send 'Press Enter=>\r')
