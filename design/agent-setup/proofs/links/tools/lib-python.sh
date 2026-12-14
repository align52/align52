# lib-python: three-line library test, run in every mode
CMD=(python3 /tmp/t.py); VERSION_CMD=python3\ --version; TIMEOUT=20; AFTER=3
cat > /tmp/t.py <<'PY'
import webbrowser
r = webbrowser.open("https://example.com/a52?x=1&y=2")
print("webbrowser.open returned", r, "; tryorder:", getattr(webbrowser, "_tryorder", None))
PY
