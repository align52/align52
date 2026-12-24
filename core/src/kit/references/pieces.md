# Pieces

Mark each decidable part of an HTML page with `data-piece="name"`, or list them explicitly with `align52 show page.html --pieces a,b,c`. Declared parts become addressable as `<page>/<piece>` and can also be marked or picked with `--answer` and `--pick-one`.

- `--in <area>` puts the page under an area; `--as <name>` names it; `--title "…"` titles it.
- `--on <name>` attaches the page to an earlier page or piece it elaborates.
- `--describes path[:symbol]` ties the page to the code it decides; `align52 still-true <name>` later confirms it still holds.
