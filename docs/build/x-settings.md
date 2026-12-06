# x-settings: the close-up findings of Settings, repaired

Area: every Settings section (findings: `align52-work/closeup/5-settings/findings.md`, 28 findings). Repaired: 28.
Declined: 0.

Comparison sheets, before and after, close up (WebKit; Chromium measured the same, see Checks):

- Sheet 1: columns of a section (1, 11, 20)
- Sheet 2: 360 px, large text: one rule for label above (4, 22, 23, 24, 27)
- Sheet 3: the keyboard after an action, and its ring (2, 6, 7)
- Sheet 4: chips and menus (3, 5, 18, 26)
- Sheet 5: Behaviour's sentences (9, 10)
- Sheet 6: failures and refusals (13, 14, 15, 16)
- Sheet 7: the foot and the sheet's left edge (8, 17)
- Sheet 8: Agents, About, Models, Projects (12, 19, 21, 25, 28)

## One treatment for one kind of thing

What the lead asked for across all sections, and the rule each now follows:

| Kind | Rule | Where |
| --- | --- | --- |
| Columns | A section is one grid of two columns. The labels' column is as wide as the longest label of the section shown; the answers' column takes the rest and never gets narrower than its widest control. Every row, every group of rows (Models' helper rows, a project's rows, an opened agent, the own-agent form) and every agent line takes the two columns as a subgrid, so a section's labels start on one edge and its answers on another. A label is cut only when the answers have no room left; its full name is then in the foot. | `window.css` `.set-pane` |
| Narrow widths | Where the sheet is narrow (container 660 px and less), every row stands its label above its answer, both the row's whole width. No exceptions for switches, chips or recorders. Agent lines stay one line. | `window.css` container rules |
| Choices | Two or three choices stand side by side; four or more are a chip that opens the menu of them. Where the choices of a few of one row do not fit on one line in their place, those of every row of the section are chips, so one section shows one form. Whether they fit is measured as width and text size change. | `form.tsx` `Choice` |
| Failures | A failure is a row of its own at the place of what failed, as tall as a row, from the labels' edge: the red mark, the sentence that names what failed, the key for the next step. Red is the mark only; the words are the answers' colour. Same in Tasks, About, Behaviour, Models, Projects and Voice. | `form.tsx` `FailedRow` |
| Refusals | A text field's refusal stands under the field it is about, which shakes once (the Refused sign). A recorder's refusal is said in the foot, where its row's words are said, and the recorder shakes; no row moves. | `form.tsx` `Recorder`, `agents.tsx` |
| Row height | Every row and every agent line is 49 px (24 px control, 12 px above and below, the hairline). | `window.css`, `consent.css` |
| Keyboard | After an action the keyboard stays on the control used or moves to the control that replaced it, else the row's last control, else the section's tab; it never falls to the page. Keys that wait (Check now, Try with the microphone, Save sentence) are quiet instead of disabled, so they keep the keyboard. | `settings.tsx` `Settings` |

## Findings

| # | Result | What changed for the person | Files |
| --- | --- | --- | --- |
| 1 | Repaired | Labels are as wide as the longest label of their section; at 720 px no label of Tasks, Behaviour, Agents, Voice or Terminal is cut, at default and large text. | `window.css` |
| 2 | Repaired | A recorder always shows its key, wherever the keyboard is. Download model gives the keyboard to Stop; Check again leaves it on the row's switch; a key that goes never drops the keyboard to the page. | `window.css`, `settings.tsx`, `agents.tsx` |
| 3 | Repaired, for every menu of the app | The chosen item's mark is the selection's lit edge, straight between the item's corners; an item stands one step inside the menu's edge with its corners the menu's less that step, and its keyboard ring is inside it. The item the arrows reach is lit in WebKit too, also in a menu a click opened (registry and drawing menus checked). | `form.css` |
| 4 | Repaired | A role chip keeps its agent's mark and its chevron at every width (a narrow rule that hid both is gone). | `challenges.css` |
| 5 | Repaired, for every chip of the app | The chevron is the icon set's, turned down, on the text's centre line, as the Composer's agent chip has it. | `form.tsx`, `form.css` |
| 6 | Repaired | The Hue slider shows the keyboard ring. | `window.css` |
| 7 | Repaired | An arrow in the section list, and ⌘ with a number, show the ring on the section reached, as Tab does. | `settings.tsx` |
| 8 | Repaired | The title, the section names (also as tabs at 360 px) and the foot's words start on one edge. | `window.css` |
| 9 | Repaired | Behaviour's sentences are rows with one hairline between them, across the pane as the rows above; "46 words a run" ends on the list's edge. | `behaviour.css`, `behaviour.tsx` |
| 10 | Repaired | A new sentence is written in a row of the list, its words where the sentences' words start; Save sentence stands from the first moment, quiet until there are words. No placeholder was added (that would be new wording). | `behaviour.tsx`, `behaviour.css` |
| 11 | Repaired | Keep the plan in Git and Write AGENTS.md are as tall as every other row. | `consent.css` |
| 12 | Repaired | Projects without a project says "Project: No project" in the row's place, nothing more. | `projects.tsx` |
| 13 | Repaired | Failures in Behaviour, Models, Projects, Tasks and About are rows on the labels' edge, as tall as a row (see the rule above). | `form.tsx`, `behaviour.tsx`, `models.tsx`, `project-settings.tsx`, `settings.tsx` |
| 14 | Repaired | Voice's failure, and every other failure of Settings (sign-in, login, key, local model, restart), is the red mark with words in the answers' colour; a failing start command in an agent's line no longer has red words. | `consent.tsx`, `settings.tsx`, `update.tsx`, `agents.tsx` |
| 15 | Repaired | The own-agent form refuses at the field it is about (name or command), which shakes once; what the core refuses is said at the keys. Where narrow, the keys have no empty label line above them. | `agents.tsx`, `window.css` |
| 16 | Repaired | A refused key is said in the foot, in the place of its row's hint, until the next try; the recorder shakes once and no row moves. | `form.tsx` |
| 17 | Repaired | The foot says a hint in full. It keeps room for the longest hint of the section shown at the window's width (two lines at least), so it does not change height between rows; the Close key keeps its width while the keyboard passes through the sheet, so the room never shrinks under a click. | `form.tsx`, `sheets.tsx`, `window.css` |
| 18 | Repaired | The Colour chip and its menu show each palette's colours before its name. | `form.tsx`, `form.css` |
| 19 | Repaired | An opened agent's rows stand between hairlines; its version is said again only where its line does not show it in full (cut, left out where narrow, or the line shows the start command); Model and Effort fields stand in two columns named once above them. | `agents.tsx`, `window.css` |
| 20 | Repaired | Agent lines stand on the section's columns: the mark on the labels' edge, the version on the answers' edge; "Add your own agent" and "Not on this Mac" have their icon where the marks are and their words where the names are, at 720 and 360 px. | `agents.tsx`, `window.css` |
| 21 | Repaired | About's keys to other sections (Agents, Models, Voice, Tasks) stand at the row's end, on one edge. | `settings.tsx`, `window.css` |
| 22 | Repaired (rule of 27) | Voice at 360 px: "Where your speech becomes text" stands above its answer, the service's words take the row's width. | `window.css` |
| 23 | Repaired (rule of 27) | Models at 360 px: every label has its width; the helper's rows join the section's columns. | `window.css`, `models.tsx` |
| 24 | Repaired | The speech service's key field is as wide as the sheet's other fields, and a placeholder that does not fit ends in "…". | `consent.tsx`, `consent.css` |
| 25 | Repaired | With nothing to run on, "The helper runs on" says Off (one choice is no choice) and the helper's job switches are quiet. | `models.tsx`, `form.tsx`, `consent.css` |
| 26 | Repaired | One form for one kind of choice (see the rule above). | `form.tsx`, `form.css` |
| 27 | Repaired | One rule at narrow widths: every row stands its label above its answer. | `window.css` |
| 28 | Repaired | Change under Local model no longer shows the address twice. | `consent.tsx` |

Repaired beside the findings, in the same pictures: agent lines and the add line are as tall as rows; Models no longer
disables every control while a choice is written (the keyboard stays on the switch pressed); the own-agent form takes
the keyboard before the window is drawn; the menu items the arrows reach are lit in WebKit in every menu of the app.

## Readings

- Finding 1 and the lead's "labels and values start on the same edges in every section": read as within each section
  (handbook 3.3: a label column takes the width of its longest label). One width for all sections would cut the
  Behaviour chips at 720 px to make room for the longest label of Tasks.
- Finding 16, "the rule shows the reason beside the field": a recorder's refusal is said in the foot, Settings' one
  place for a row's words, because under the recorder it moved every row below (the finding). Text fields keep their
  refusal under the field (finding 15).
- Finding 21, "keys on one edge": the right edge; the keys' words differ in width.
- Finding 26 and the lead's "by the number of choices": two or three side by side, four or more a chip; Colour (five)
  and the terminal's size (five) and line spacing (four), and Delete finished tasks after (four), are chips at every
  width now. The swatches and the side-by-side choices keep the look the owner froze for Appearance; the chip shows the
  swatch too.
- Finding 17: "two lines reserved" is kept as the least; a longer hint gets the lines it needs, reserved for the whole
  section, since two lines cannot hold the Effects hint at 720 px nor most hints at 360 px.
- Finding 13 with Tasks' and About's read failures: all now one shape, a row of its own, since a failure's sentence
  names what failed ("Align52 could not read the capture key.").

## Inventories looked at

Made with `scripts/close-up-parts.cjs` after the repair, every sheet looked at: Models, Projects, Voice, Appearance,
Terminal and About, many at 720 px in Chromium and longest at 360 px with large text in WebKit (about 30 sheets).
Flags: one, the agent-model chip at 360 px with a long model name ends in "…" (rule 1; the full name is its title and
its menu). Nothing else needed repair beyond the findings.

## Guards

`scripts/look-settings-closeup.cjs`, run by `scripts/look-settings-check.cjs` in Chromium and WebKit, measures each
repaired fault: labels not cut while answers have room, one edge for labels and answers, agent marks and versions on
the columns, one row height, label above answer at 360 px, one form of choice per section and chips for four or more,
the palette's swatches, the menu's straight mark and inner ring, the Hue ring, the chevron on the centre line, the
role chip's mark and chevron at 360 px, the title, sections and foot on one edge, the Effects hint in full with a foot
of constant height, the ring after an arrow, the recorder's key with the keyboard outside, a refused key moving no
row, the keyboard after Download model and Check again, failures as rows on the labels' edge with words not red, the
own agent's refusal at the name, Behaviour's hairlines and new sentence column, Models' lone Off and quiet jobs, the
address said once, and the key field's ellipsis. Run against the build before the repair it fails at its first
assertion ("a label is cut while its answers have room"). `row-check.cjs` and `align-check.cjs` follow the agent
line's new parts (name and version in their two places), and `align-check.cjs` lets a failure row span both columns.

The guide (`site/docs/index.html`, Settings) says the new rules: two or three choices side by side, four or more (or a
section's that do not fit) in a menu, each name above its choice in a narrow window, and a refused key's reason in the
foot. A key refused at the keyboard is said there even while the pointer rests on another row.

## Checks

All on the final build, every one passing:

| Check | Result |
| --- | --- |
| `(cd ui && npm run check && npm run build)` | pass |
| `node scripts/align-check.cjs` | pass |
| `node scripts/type-check.cjs` | pass |
| `node scripts/row-check.cjs` | pass (1831-row measure, longest at 360, 720, 1180) |
| `node scripts/flat-check.cjs` | pass |
| `node scripts/words-check.cjs` | pass (566 rows of Settings in 39 states, Mac and Windows) |
| `node scripts/value-check.cjs` | pass |
| `node scripts/window-join-check.cjs` and `--webkit` | pass |
| `node scripts/settings-rows-check.cjs` (Chromium Mac and Windows, WebKit Mac) | pass |
| `node scripts/look-settings-check.cjs` with the close-up guards (Chromium and WebKit) | pass |
| `node scripts/models-check.cjs`, `voice-check.cjs`, `late-cleanup-check.cjs` | pass |
| `node scripts/guide-check.cjs` | pass |

The state inventory under `output/rebuild/states/` was not made again (the join does that).
