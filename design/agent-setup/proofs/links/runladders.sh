#!/bin/bash
# runladders.sh: inside the libs container, redo only the ladders (after removing earlier LADDER lines)
bash /poc/run.sh lib-python std >/dev/null   # creates the stand-in folders
for t in lib-python lib-node-open lib-node-opener lib-node-better-opn lib-go-pkg-browser lib-go-cli-browser lib-go-skratchdot-open lib-rust-webbrowser lib-rust-open lib-dotnet-processstart; do
  [ $t = lib-python ] || sed -i '/^LADDER /d' /poc/out/$t.txt; timeout 300 bash /poc/ladder.sh $t; done
