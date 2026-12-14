#!/bin/bash
# runlibs.sh: inside the libs container, run every library test in every mode, then the ladder that finds the full order
cat /install-fail.log
for t in ${LIBS:-lib-python lib-node-open lib-node-open-wait lib-node-opener lib-node-better-opn lib-go-pkg-browser lib-go-cli-browser lib-go-skratchdot-open lib-rust-webbrowser lib-rust-open lib-dotnet-processstart lib-java-desktop}; do
  timeout 400 bash /poc/run.sh $t std browser display browser-args browser-pct fail browser-fail nowin nowin-browser nowin-display bare bare-nodisplay slow nopty wslenv
  timeout 300 bash /poc/ladder.sh $t
done
