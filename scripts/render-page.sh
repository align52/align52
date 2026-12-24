#!/bin/sh
# Makes the product page's pictures of the app again, after the app has changed: every surface of the desk and of the
# phone from the running window, the terminals from the recordings, the stops as pictures, the board behind the first
# screen's glass, then the stamp and the page.
#   ALIGN52_FIXTURE_CORE=<align52> sh scripts/render-page.sh [surface,surface]
# Without a list all of them are taken. The New tab and the place switcher are in `start`, `sandbox` and `empty`.
# Nothing is compiled except the window itself (ui/dist). No agent, machine or container is contacted.
set -eu
cd "$(dirname "$0")/.."
: "${ALIGN52_FIXTURE_CORE:?Name the fixture service: this script builds no Rust}"
[ -n "${SKIP_UI:-}" ] || (cd ui && npx vite build --logLevel error)
if [ -n "${1:-}" ]; then set -- --only "$1"; fi
node scripts/render-canvas.cjs "$@"
node scripts/render-canvas.cjs --narrow "$@"
node scripts/render-casts.cjs
python3 scripts/build-site.py
node scripts/render-stills.cjs
python3 scripts/build-site.py
node scripts/render-hero-e.cjs
# The still of the resting letter looks through the glass at the photographs just taken.
python3 scripts/build-site.py
node scripts/render-hero-e.cjs --still
node scripts/render-site.cjs
python3 scripts/build-site.py
