#!/bin/bash
set -eu
# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"
win_host=${ALIGN52_WIN_HOST:?Set ALIGN52_WIN_HOST to the VM SSH alias}
if running; then
  echo 'Running'
  "$vmrun" checkToolsState "$vmx"
  ssh -o BatchMode=yes -o ConnectTimeout=4 "$win_host" 'Write-Output "SSH ready"'
elif [[ $? == 2 ]]; then
  exit 1
elif [[ -f "${vmx%.vmx}.vmss" ]] || compgen -G "$(dirname "$vmx")/*.vmss" >/dev/null; then
  echo 'Suspended'
elif [[ -f "$vmx" ]]; then
  echo 'Powered off'
else
  echo 'VM configuration missing' >&2
  exit 1
fi
