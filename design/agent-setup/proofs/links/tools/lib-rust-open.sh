# lib-rust-open: three-line library test, run in every mode
CMD=(/opt/libbin/rust-open); VERSION_CMD=grep\ -A1\ \'\"open\"\'\ /opt/libbin/rust.version\ \|\ tr\ \'\\n\'\ \'\ \'; TIMEOUT=20; AFTER=3
