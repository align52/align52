#!/bin/bash
# runlibs-wsl.sh: inside the libs container, run every library test with the container made to look like a WSL distribution
for t in lib-python lib-node-open lib-node-opener lib-node-better-opn lib-go-pkg-browser lib-go-cli-browser lib-go-skratchdot-open lib-rust-webbrowser lib-rust-open lib-dotnet-processstart; do
  OUT_SUFFIX=-wsllike timeout 200 bash /poc/run.sh $t wsllike wsllike-browser wsllike-nowin; done
