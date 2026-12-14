# lib-rust-webbrowser: three-line library test, run in every mode
CMD=(/opt/libbin/rust-webbrowser); VERSION_CMD=grep\ -A1\ webbrowser\ /opt/libbin/rust.version\ \|\ tr\ \'\\n\'\ \'\ \'; TIMEOUT=20; AFTER=3
