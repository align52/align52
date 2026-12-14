# kubelogin (int128): get-token against a public OIDC issuer with a made-up client id
CMD=(kubelogin get-token --oidc-issuer-url=https://accounts.google.com --oidc-client-id=a52poc-none.apps.googleusercontent.com); VERSION_CMD="kubelogin --version"
