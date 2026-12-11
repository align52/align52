# Sourced by the Fusion lifecycle scripts.
vmrun="$(dirname "$0")/vmrun.py"
vmx=${ALIGN52_VMX:?Set ALIGN52_VMX to the VM configuration file}
running() {
  local list
  list=$("$vmrun" list) || return 2
  grep -Fxq "$vmx" <<< "$list"
}
