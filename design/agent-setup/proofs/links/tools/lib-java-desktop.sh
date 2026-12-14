# lib-java-desktop: three-line library test, run in every mode
CMD=(java /opt/libsrc/java/T.java); VERSION_CMD=java\ -version\ 2\>\&1\ \|\ head\ -1; TIMEOUT=20; AFTER=3
