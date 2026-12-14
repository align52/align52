#!/bin/bash
# run.sh <tool> [modes...]: inside a container, run tools/<tool>.sh's sign-in command once per mode under drive.py and write out/<tool>.txt
tool=$1; shift
modes="${*:-std browser display browser-args browser-pct fail browser-fail bare slow nopty}"
NAMES="xdg-open x-www-browser www-browser sensible-browser gnome-open kde-open kde-open5 gvfs-open gio wslview open firefox google-chrome chromium chromium-browser powershell.exe cmd.exe explorer.exe rundll32.exe w3m lynx links elinks"
mkdir -p /standins /opt/a52 /poc/out
cp /poc/standin.sh /opt/a52/standin; sed -i 's/\r$//' /opt/a52/standin; chmod +x /opt/a52/standin
for n in $NAMES; do ln -sf /opt/a52/standin /standins/$n; done
mkdir -p /standins-nowin; for n in $NAMES; do case $n in *.exe|wslview) ;; *) ln -sf /opt/a52/standin /standins-nowin/$n;; esac; done
mkdir -p /standins-x; cp -a /standins/. /standins-x/; printf "#!/bin/sh\necho xdg-settings \"\$@\" >> \${REC_LOG:-/tmp/rec.log}.xdgsettings\necho a52-browser.desktop\n" > /standins-x/xdg-settings; chmod +x /standins-x/xdg-settings
ln -sf /opt/a52/standin /opt/a52/a52-browser   # what BROWSER points at; not on PATH, so a call under this name proves BROWSER was used
export TERM=xterm-256color; BASEPATH=$PATH; TIMEOUT=22; AFTER=5; SENDS=(); setup() { :; }; VERSION_CMD=true
. /poc/tools/$tool.sh
out=/poc/out/$tool${OUT_SUFFIX}.txt
{ echo "# $tool"; echo "kernel (uname -r): $(uname -r)"; echo "/.dockerenv: $([ -e /.dockerenv ] && echo present || echo absent); WSLInterop: $(ls /proc/sys/fs/binfmt_misc/ 2>/dev/null | grep -i wsl | tr '\n' ' ')"; echo "version: $(eval "$VERSION_CMD" 2>&1 | head -3)"; } > $out
for m in $modes; do
  export HOME=$(mktemp -d); cd $HOME
  touch /.dockerenv; unset BROWSER DISPLAY WAYLAND_DISPLAY STANDIN_EXIT STANDIN_SLEEP WSL_DISTRO_NAME WSL_INTEROP; P=/standins:$BASEPATH; extra=()
  case $m in
    std) ;;                                                        # stand-ins first on PATH, nothing else set
    browser) export BROWSER=/opt/a52/a52-browser ;;                # BROWSER names one program
    display) export DISPLAY=:0 ;;                                  # a display is claimed
    browser-args) export BROWSER="/opt/a52/a52-browser --flag" ;;  # BROWSER with an argument
    browser-pct) export BROWSER="/opt/a52/a52-browser --url=%s" ;; # BROWSER with %s
    fail) export STANDIN_EXIT=1 ;;                                 # every stand-in exits 1
    browser-fail) export BROWSER=/opt/a52/a52-browser STANDIN_EXIT=1 ;;
    bare) P=$BASEPATH; export DISPLAY=:0 ;;                        # no stand-ins at all: strace shows every name the tool looks for
    bare-nodisplay) P=$BASEPATH ;;
    slow) export STANDIN_SLEEP=12 ;;                               # the stand-in takes 12 s: does the tool carry on meanwhile?
    nopty) extra=(--nopty) ;;                                      # no terminal
    nowin) P=/standins-nowin:$BASEPATH ;;                          # stand-ins without the *.exe names and wslview
    nowin-browser) P=/standins-nowin:$BASEPATH; export BROWSER=/opt/a52/a52-browser ;;
    nowin-display) P=/standins-nowin:$BASEPATH; export DISPLAY=:0 ;;
    xdgset) P=/standins-x:$BASEPATH ;;                             # as std, plus an xdg-settings that names a default browser
    xdgset-display) P=/standins-x:$BASEPATH; export DISPLAY=:0 ;;
    wsllike) rm -f /.dockerenv; export WSL_DISTRO_NAME=Ubuntu WSL_INTEROP=/run/WSL/1_interop ;;   # the container made to look like a WSL distribution: no /.dockerenv, WSL variables set
    wsllike-browser) rm -f /.dockerenv; export WSL_DISTRO_NAME=Ubuntu WSL_INTEROP=/run/WSL/1_interop BROWSER=/opt/a52/a52-browser ;;
    wsllike-nowin) rm -f /.dockerenv; export WSL_DISTRO_NAME=Ubuntu WSL_INTEROP=/run/WSL/1_interop; P=/standins-nowin:$BASEPATH ;;
    display-browser) export DISPLAY=:0 BROWSER=/opt/a52/a52-browser ;;   # a display is claimed and BROWSER is set
    wayland-browser) export WAYLAND_DISPLAY=a52-none BROWSER=/opt/a52/a52-browser ;;   # only WAYLAND_DISPLAY is claimed, and BROWSER is set
    wslenv) export WSL_DISTRO_NAME=Ubuntu WSL_INTEROP=/run/WSL/1_interop ;;  # variables a real WSL distribution sets
  esac
  setup; before=$(ps -eo pid= | tr "\n" " ")
  PATH=$P timeout 150 python3 /poc/drive.py --label "$tool / $m" --timeout $TIMEOUT --after-open $AFTER "${extra[@]}" "${SENDS[@]}" -- "${CMD[@]}" >> $out 2>&1
  echo >> $out; for p in $(ps -eo pid=); do case " $before " in *" $p "*) ;; *) kill -9 $p 2>/dev/null;; esac; done   # no left-over process reaches the next mode
done
echo "done $tool"
