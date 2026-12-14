# Shows the sandbox's run flags as reproduced here: source this, then call sbx <image> <user|-> [extra docker args] -- <sh script>.
export PATH="$(cygpath "$LOCALAPPDATA")/Programs/DockerDesktop/resources/bin:$PATH"
export MSYS_NO_PATHCONV=1
S="$(cygpath -m "${POC_DIR:?set POC_DIR to an empty working folder}")"
SU="$(cygpath "$POC_DIR")"
N=0
# Same flags as build_workspace_run_args (memory 6g as in its test, cpus 4), run in the foreground with a time limit.
# Left out: labels, the provider proxy network, the remote core. $SBX_T = time limit in seconds (default 120).
sbx() {
  local image="$1" user="$2"; shift 2
  local extra=()
  while [ "$1" != "--" ]; do extra+=("$1"); shift; done
  shift
  local uargs=() home=/root uid=0 gid=0
  if [ "$user" != "-" ]; then uargs=(--user "$user"); uid="${user%%:*}"; gid="${user##*:}"; home="${SBX_IMGHOME:-/home/x}"; fi
  N=$((N+1)); local R=$RANDOM
  timeout "${SBX_T:-120}" docker run --pull=never --log-driver=none --rm --name "a52poc-sbx-run-$$-$N-$R" \
    --cap-drop=ALL --security-opt=no-new-privileges:true --read-only \
    --memory=6442450944 --memory-swap=6442450944 --cpus=4 --pids-limit=4096 \
    --tmpfs /tmp:rw,exec,nosuid,nodev,size=3221225472,mode=1777 \
    --tmpfs /var/tmp:rw,exec,nosuid,nodev,size=3221225472,mode=1777 \
    --tmpfs "$home/.local/share/align52:rw,exec,nosuid,nodev,size=256m,mode=0700,uid=$uid,gid=$gid" \
    "${uargs[@]}" \
    -e HOME=/var/tmp/align52-home -e CARGO_HOME=/var/tmp/align52-home/.cargo -e GOPATH=/var/tmp/align52-home/go \
    -e ALIGN52_SANDBOX=1 -e ALIGN52_SANDBOX_NETWORK=full \
    -v "$S/work:/work" -v "$S/gitmask:/work/.git:ro" -v "$S/scripts:/poc:ro" -v "$S/out:/out" -w /work \
    "${extra[@]}" \
    --entrypoint sh "$image" -c 'set -eu
mkdir ${SBX_MKP:-} -m 700 "$HOME"
mkdir -p "$HOME/.local/share"
'"$1"
  local rc=$?
  [ $rc -eq 124 ] && docker rm -f "a52poc-sbx-run-$$-$N-$R" >/dev/null 2>&1
  return $rc
}
