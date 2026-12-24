import os


def clear_session():
    for key in ("ALIGN52_DATA", "ALIGN52_SOCKET", "ALIGN52_TOKEN", "ALIGN52_SHIMS", "ALIGN52_PAGES_EXE"):
        os.environ.pop(key, None)
