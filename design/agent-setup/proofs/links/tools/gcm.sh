# gcm: Git Credential Manager asked for a github.com credential, default settings
setup(){ git config --global credential.credentialStore cache; }
CMD=(bash -c 'printf "protocol=https\nhost=github.com\n\n" | git-credential-manager get'); VERSION_CMD='git-credential-manager --version'
SENDS=(--send 'Personal access token=>\r' --send 'Press Enter=>\r')
