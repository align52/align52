---
name: align52-board
description: Show the person a plan, option set, screen, flow or data shape on the Align52 project board before building it, then record what they decide. Use when a task has alternatives, an interface, states, a flow, a schema or a decision the person should see first. Not for typos, renames, small fixes or questions.
---
# Align52 board

The person decides on the board, not in chat. Draw first, build after they choose.

1. Decide with `references/when-to-show.md`. Typos, renames, questions, small fixes: do them, show nothing.
2. Pick a form in `references/forms.md`. Write one HTML file linking `<link rel="stylesheet" href=".align52/kit.css">`. Show options side by side with the chosen one marked; words only for the reason.
3. Declare parts with `data-piece="name"` or `--pieces a,b,c`. Add `--answer` or `--pick-one` when the person should mark or pick parts directly on the page (`references/answering.md`).
4. Run `align52 show <file.html> …`. End your turn and ask the person to choose; do not build yet.
5. After they choose: `align52 chosen <name> "what was chosen"`. Build. Then `align52 built <name>`.

Notes: A note is for what is still open on a page and ends with the build. Do not record who decided what and when: a built page says what is, not what must stay.

More: `references/pieces.md` (pieces, `--on`, `--describes`), `references/answering.md` (`--answer`, `--marks`, `--pick-one`, replies), `references/lifecycle.md` (`read`, `chosen`, `built`, `still-true`, `bin`, `note`), `references/kit.md` (`.align52/kit.css`), `references/runnable-pages.md` (`--run`), `references/commands.md` (all CLI forms).
