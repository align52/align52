#!/usr/bin/env bash
# Independent lanes on each hosted Mac share the built pages.
# Run a single named lane at a desk, or the same group used by the workflow.
set -euo pipefail
self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
out="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pages"
# Every page check names a size observer that resizes what it observes (scripts/ro-guard.cjs).
ro_guard="$(cd "$(dirname "$0")" && pwd)/ro-guard.cjs"
case " ${NODE_OPTIONS:-} " in
  *"$ro_guard"*) ;;
  *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--require $ro_guard" ;;
esac
mkdir -p "$out"

# Generous per-check time limits (seconds): at least 3x the slowest observed local or GitHub macos-26 run,
# and never below 600s for any browser or real-core check. Set ALIGN52_CHECK_TIMEOUT=<seconds> to override (e.g. in tests).
limit_for() {
  if [ -n "${ALIGN52_CHECK_TIMEOUT:-}" ]; then
    echo "$ALIGN52_CHECK_TIMEOUT"
    return
  fi
  echo 600
}

# Portable watchdog (macOS + Linux, no GNU timeout dependency): runs the command in its own process group so a
# timeout stops the check and every browser/core child it spawned, and names the timed-out check on stderr.
run_with_limit() {
  local limit=$1 label=$2
  shift 2
  perl -e '
    use strict;
    use warnings;
    use POSIX qw(:sys_wait_h setsid);
    use Time::HiRes qw(time);
    $| = 1;
    select((select(STDERR), $| = 1)[0]);

    my ($limit, $label, @cmd) = @ARGV;
    my $started = time();
    my $pid = fork();
    die "fork failed: $!" unless defined $pid;
    if ($pid == 0) {
      setsid() or setpgrp(0, 0);
      exec(@cmd) or do {
        warn "exec $cmd[0] failed: $!\n";
        POSIX::_exit(127);
      };
    }

    my $stop_group = sub {
      kill("TERM", -$pid);
      my $grace = time() + 2;
      while (time() < $grace) {
        my $r = waitpid($pid, WNOHANG);
        return if $r > 0 || $r == -1;
        select(undef, undef, undef, 0.05);
      }
      kill("KILL", -$pid);
      waitpid($pid, 0);
    };

    $SIG{CHLD} = sub {};
    for my $sig (qw(INT TERM HUP)) {
      $SIG{$sig} = sub {
        $stop_group->();
        exit(128 + ($sig eq "INT" ? 2 : $sig eq "HUP" ? 1 : 15));
      };
    }

    my $deadline = $started + $limit;
    my $status = 0;
    while (1) {
      my $r = waitpid($pid, WNOHANG);
      if ($r > 0) {
        $status = $?;
        last;
      }
      if ($r == -1) {
        $status = 256;
        last;
      }
      if (time() >= $deadline) {
        my $elapsed = int(time() - $started + 0.5);
        $stop_group->();
        print STDERR "TIMEOUT: $label exceeded ${limit}s limit (stopped after ${elapsed}s)\n";
        exit 124;
      }
      select(undef, undef, undef, 0.05);
    }

    if (WIFEXITED($status)) { exit WEXITSTATUS($status); }
    if (WIFSIGNALED($status)) { exit 128 + WTERMSIG($status); }
    exit 1;
  ' "$limit" "$label" "$@"
}

check() {
  local name=$1
  shift
  local label="$name${*:+ $*}"
  local limit started rc=0
  limit=$(limit_for "$name" "$@")
  started=$SECONDS
  echo "START $label (limit ${limit}s)"
  run_with_limit "$limit" "$label" node "scripts/$name.cjs" "$@" || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "PASS $label ($((SECONDS-started))s)"
  elif [ "$rc" -eq 124 ]; then
    echo "FAIL $label (timed out after $((SECONDS-started))s, limit ${limit}s)" >&2
  else
    echo "FAIL $label (exit $rc after $((SECONDS-started))s)" >&2
  fi
  return "$rc"
}
both() { check "$@"; check "$@" --webkit; }

# Groups match the three jobs in verify-and-publish.yml.
case "${1:-}" in
  --check) shift; check "$@" ;;
  integration|board) shift; both page-board-check "$@" ;;
  behavior) cargo test --locked --manifest-path core/Cargo.toml -p align52-proto ;;
  layout|geometry) node --test ui/src/pages/board/board.test.mjs ;;
  workspace-pages|page-service)
    node --test scripts/page-hook-plugins.test.mjs
    cargo test --locked --manifest-path core/Cargo.toml --features fixtures --lib plan::pages
    cargo test --locked --manifest-path core/Cargo.toml --features fixtures --test project_contract cell_wire ;;
  *) echo "Expected behavior, integration, layout or workspace-pages" >&2; exit 2 ;;
esac
