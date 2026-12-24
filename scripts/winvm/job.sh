# Sourced by test.sh and host.sh: which Windows machine a run goes to, and how a job gets there.
# The VM is the default. The tower (--tower) is a person's PC that may be in use: a run there
# takes half the cores at low priority unless --no-polite is given (--polite asks the VM for
# the same). Both keep the same folders: C:\test-work\repo.git, checkout and target.
machine=vm polite=''
machine_option() {
  case $1 in
    --vm) machine=vm ;;
    --tower) machine=tower ;;
    --polite) polite=1 ;;
    --no-polite) polite=0 ;;
    *) return 1 ;;
  esac
}

# submit SCRIPT.ps1 COMMIT [name=value ...] [-- arguments...]: pushes the commit to the machine
# and runs the script there with those values as its job.
submit() {
  local script=$1 sha=$2 host remote win_root win_root_posix
  shift 2
  win_root=${ALIGN52_WIN_ROOT:-'C:\test-work'}
  win_root_posix=${win_root//\\//}
  if [[ $machine == tower ]]; then
    host=${ALIGN52_TOWER_HOST:?Set ALIGN52_TOWER_HOST to the hardware SSH alias}
    remote="${host}:${win_root_posix}/repo.git"
    : "${polite:=1}"
  else
    host=${ALIGN52_WIN_HOST:?Set ALIGN52_WIN_HOST to the VM SSH alias}
    remote=${ALIGN52_WIN_REMOTE:-"${host}:${win_root_posix}/repo.git"}
    : "${polite:=0}"
    "$here/up.sh"
  fi
  # Immutable refs let several worktrees submit jobs without racing on a branch.
  if [[ ${ALIGN52_WIN_NO_PUSH:-0} == 1 ]]; then
    # A release rehearsal can deliver a bundle privately before running CI.
    local ref="refs/align52/tests/$sha"
    [[ $(git ls-remote --refs "$remote" "$ref") == "$sha"$'\t'"$ref" ]] || {
      echo "The Windows test repository does not have the requested test revision." >&2
      return 1
    }
  else
    git push --no-follow-tags "$remote" "$sha:refs/align52/tests/$sha"
  fi
  python3 - "$script" "commit=$sha" "polite=$polite" "root=$win_root" "$@" <<'PY' | ssh -T -o BatchMode=yes "$host" '$j = [Console]::In.ReadToEnd() | ConvertFrom-Json; & ([scriptblock]::Create($j.script)) $j; exit $LASTEXITCODE'
import json, pathlib, sys
script, *rest = sys.argv[1:]
cut = rest.index('--') if '--' in rest else len(rest)
job = dict(pair.split('=', 1) for pair in rest[:cut])
job = {k: int(v) if v.isdigit() and k != 'commit' else v for k, v in job.items()}
script = pathlib.Path(script)
text = script.with_name('checkout.ps1').read_text() + script.read_text()
print(json.dumps(dict(job, script=text, args=rest[cut + 1:])))
PY
}
