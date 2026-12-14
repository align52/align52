#!/bin/bash
# helpflags.sh: inside a container, print each installed tool's own help lines about browsers, device codes and tokens (the "no browser" switches)
export HOME=$(mktemp -d) TERM=dumb NO_COLOR=1 CI=1; cd $HOME
h(){ echo; echo "### $*"; timeout 40 "$@" 2>&1 </dev/null | grep -i -E "$PAT" | cut -c1-260 | head -${N:-14}; }
PAT='browser|device|token|--web|no-launch|localhost|headless|interactive|remote|paste|request|sso|callback|port|listen|skip-open|grant-type'
if command -v gh >/dev/null; then
  h gh auth login --help; N=8 h gh help environment
  h git-credential-oauth -h; h git-credential-manager --help; N=30 PAT='BROWSER|browser|device|GCM_GITHUB_AUTHMODES|authModes' h bash -c 'ls /usr/local/share/gcm-core/ 2>/dev/null | head -3; git-credential-manager github login --help'
  h npm login --help; PAT='browser' h npm config ls -l
  h docker login --help; h terraform login -help; h stripe login --help
  PAT='no-browser|use-device-code|--remote' h aws sso login help; PAT='--remote|browser' N=6 h aws login help
  h vercel login --help; h wrangler login --help; h firebase login --help; h netlify login --help; h heroku login --help
  h supabase login --help; h flyctl auth login --help; h pulumi login --help; N=24 h kubelogin get-token --help
fi
command -v gcloud >/dev/null && { PAT='^ +--(no-)?(launch-)?browser|no-launch-browser|remote-bootstrap|--cred-file' h gcloud auth login --help; PAT='^ +--(no-)?(launch-)?browser|no-launch-browser|remote-bootstrap' h gcloud auth application-default login --help; }
command -v az >/dev/null && h az login --help
true
