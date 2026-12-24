# Pages the person answers

Use an answerable page when you have several parts, items or competing options and want the person to mark or pick them directly on the board instead of typing a long reply.

## How to write and show one

Declare each answerable part in HTML with `data-piece="name"` and a clear label (`<b>`, `<h3>`, or `data-label`). Include an inline `<svg>` inside a part if the person may want to sketch on it. See `forms/answerable.html`.

- `--answer a,b,c`: let the person mark declared parts. Default marks are `Want:keep,Discard:drop`.
- `--marks Word:keep,Word:neutral,Word:drop`: set 2 to 4 custom marks (`keep`, `neutral`, or `drop` role).
- `--pick-one a,b,c`: mutually exclusive choices (repeatable for separate groups).

```text
align52 show digest.html --in mail --as digest --answer delivery,ranking,activity
align52 show digest.html --in mail --as digest --answer delivery,ranking,activity --marks Want:keep,Later:neutral,Discard:drop
align52 show layouts.html --in mail --as layout --pick-one compact,detailed,minimal
```

## What the person's reply looks like

When the person sends their answer from the board, it arrives in your terminal as a message starting with:

```text
Revise <page> and show me the next draft.
```

- For `--pick-one`: `Choose "<label>" instead of <others>.` (or `<Mark>: "<label>" instead of <others>.`), or `<items> are open — you choose one.` when left unmarked.
- For `--answer` / `--marks`: lines grouped by mark (for example `Want: …`, `Discard: …`), and `<items> are open. You decide.` for parts left unmarked.
- Remarks appear under the part they belong to (or `Whole page: …`), and sketches are attached to that part or the whole page.

Answers belong to that page version only. They are not returned by `align52 read` and clear as soon as you show the next version.
