# lib-go-pkg-browser: three-line library test, run in every mode
CMD=(/opt/libbin/go-pkg); VERSION_CMD=cat\ /opt/libbin/go-pkg.version\ \|\ tr\ \'\\n\'\ \'\ \'; TIMEOUT=20; AFTER=3
