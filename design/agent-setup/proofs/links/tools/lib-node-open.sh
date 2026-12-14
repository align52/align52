# lib-node-open: three-line library test, run in every mode
CMD=(node /opt/libsrc/node/open.mjs); VERSION_CMD=grep\ open@\ /opt/libbin/node.version; TIMEOUT=20; AFTER=3
