# gcm-browser: Git Credential Manager with the browser method forced and its own windows off
setup(){ git config --global credential.credentialStore cache; git config --global credential.gitHubAuthModes browser; git config --global credential.guiPrompt false; }
CMD=(bash -c 'printf "protocol=https\nhost=github.com\n\n" | git-credential-manager get'); VERSION_CMD='git-credential-manager --version'
SENDS=(--send 'option \(enter for default\)=>\r' --send 'Press Enter=>\r')
