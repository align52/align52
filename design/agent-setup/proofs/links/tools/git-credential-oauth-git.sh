# git-credential-oauth through git itself: git ls-remote on a private-looking address with the helper configured
setup(){ git config --global --unset-all credential.helper; git config --global --add credential.helper "cache --timeout 60"; git config --global --add credential.helper oauth; }
CMD=(git ls-remote https://github.com/a52poc-none/a52poc-none.git); VERSION_CMD="git --version; git-credential-oauth version"
SENDS=(--send "Username for=>\x03")
