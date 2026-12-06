#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
exec bash scripts/ci-pages.sh "${1:-integration}"
