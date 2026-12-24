# After the person decides

- `align52 read` lists decisions and active notes; `align52 read <name>` reads one page or note. Read existing decisions before building on them.
- `align52 chosen <name> "…"` once the person chooses a direction or approves a draft. Run it before building.
- `align52 built <name>` after the chosen design is built.
- `align52 still-true <name>` confirms an anchored page still matches the code after edits.
- `align52 bin <name>… [--why "…"]` moves superseded agent pages, pieces or notes to the idea bin.
- `align52 note <name> "…"` adds a note to a page or piece; update your own note with `align52 note <note> "…"` and remove it with `align52 bin <note>`.

A note is for what is still open on a page and ends with the build. Do not record who decided what and when: a built page says what is, not what must stay.

## Linked environments and sandboxes

Run page commands in the checkout where your session started. Linked checkouts share one board owned by one machine; if a command reports that an edit is queued, keep its receipt and read the latest page before resolving a version conflict. In a sandbox, work in `/work` and describe the changes for review; on the host computer, `align52 sandbox diff [<name>]` inspects ended sandboxes (Keep and Discard stay with the person).
