# git-credential-oauth: asked for a github.com credential the way git asks a helper
CMD=(bash -c 'printf "protocol=https\nhost=github.com\n\n" | git-credential-oauth -verbose get'); VERSION_CMD='git-credential-oauth version'
