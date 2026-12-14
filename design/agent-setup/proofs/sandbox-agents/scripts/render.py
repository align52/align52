# Shows what a recorded pty capture looked like on screen: replays raw bytes through a terminal emulator and prints the final screen.
import sys
import pyte

for path in sys.argv[1:]:
    screen = pyte.Screen(120, 40)
    stream = pyte.ByteStream(screen)
    data = open(path, "rb").read()
    try:
        stream.feed(data)
    except Exception as e:  # keep going: a partial screen is still evidence
        print(f"[render error {e!r}]")
    lines = [l.rstrip() for l in screen.display]
    while lines and not lines[-1]:
        lines.pop()
    print(f"===== {path} ({len(data)} bytes) =====")
    print("\n".join(l for l in lines))
    print()
