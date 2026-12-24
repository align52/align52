#!/bin/bash
set -eu
"$(dirname "$0")/up.sh"
win_host=${ALIGN52_WIN_HOST:?Set ALIGN52_WIN_HOST to the VM SSH alias}
win_root=${ALIGN52_WIN_ROOT:-'C:\test-work'}
exec ssh -t "$win_host" "
  \$ErrorActionPreference = 'Stop'
  \$lock = [IO.File]::Open('$win_root\checkout.lock', 'OpenOrCreate', 'ReadWrite', 'None')
  try { pwsh -NoLogo -WorkingDirectory '$win_root\checkout' } finally { \$lock.Dispose() }
"
