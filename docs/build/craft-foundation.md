# Craft: the shared foundation

The owner approved a new manner for the window's components (2 December 2026: “insanely good”, “Freigabe erteilt”):
one surface per thing, a head row, a well for the material, facts in columns, sentences never cut, and work shown in the
sign and the word, never as a frame. This package builds the foundation every other package of the round builds on,
in `ui/src/craft/`, and its first real use, the proof on a part's canvas. It replaces the last round's breathing ring
and tint over a live place, and the ring and four ports of a selected board. The service is not touched.

The sources were the approved reference (sections 1, variant B, 2 and 4) and the study of every component beside its
sketch, both outside the repository. Where a measure below differs from them, “Differences from the sketch” says why.

## What other packages use, and must not build a second time

Everything below comes from `ui/src/craft/index.tsx` (components) and `ui/src/craft/craft.css` (classes and tokens).
A package that needs a surface, a head, a well, a cut string, a sign of work, a clock or a crossing light uses these.
It builds no second light, no second shimmer, no second clock or timer, no second reveal of a cut string, no breathing,
ring, tint or outline over a place to show work or selection, and it adds no exception to the motion rule.

| Component | Class | One example |
|---|---|---|
| `Surface` | `.craft-surface` | `<Surface live={running}>…</Surface>`: quiet fill (`--craft-fill`), one hairline ring, a faint top light, one soft shadow, radius 12. `live` makes its light cross it. |
| `Head` | `.craft-head`, `.craft-tile`, `.craft-said`, `.craft-statement`, `.craft-facts` | `<Head tile={<Verdict is="passed"/>} statement="Every test of the service passes." facts={<><Word tint="passed">Passed</Word><span>9:05 AM</span><span>3 min 12 s</span></>} keys={<Key>Run in a terminal</Key>}/>`: a 28 px tile, the statement in weight 500, one line of facts in figures of one width, the one key at the right. |
| `Word` | `[data-tint]` | `<Word tint="failed">Failed, exit 1</Word>`: a state word in its tint: `passed` green, `failed` red, `quiet` for what has not happened, `active` the accent, `waits` amber (only for waiting on the person); none is the facts' own tone. |
| `Key` | `.craft-key` | `<Key also={['Run in a terminal', 'Show its terminal']}>{running ? 'Show its terminal' : 'Run in a terminal'}</Key>`: as wide as its widest label, so a label that changes with the state moves nothing. |
| `Verdict` | `.craft-glyph[data-verdict]` | `<Verdict is="stopped"/>`: the tile's glyph for `open`, `passed`, `failed`, `stopped`. |
| `Well` | `.craft-well`, `.craft-who` | `<Well who={<Glyph agent="codex" size={16}/>}><Cut code text={command}/></Well>`: the material itself, its writer's mark before it. |
| `Cut` | `.craft-cut` | `<Cut code text="cargo test --manifest-path core/Cargo.toml"/>`: a machine string on one line, cut at the letter, whole under the pointer and the keyboard. Only machine strings are cut; a sentence never is. |
| `Columns`, `Fact` | `.craft-columns`, `.craft-fact`, `.craft-label` | `<Columns><Fact label="Done when">Agents show their plans…</Fact></Columns>`: a small quiet label (with a mark if one says whose) over the full text. |
| `WorkSign` | `.craft-sign[data-sign=working]` | `<WorkSign agent="claude"/>`: the agent's own mark at work. `<WorkSign/>` (no agent): the nine dots of a run that is nobody's. `<Glyph agent working/>` and `<Seat s="working">` draw the same sign. |
| `Dots` | `.craft-dots` | `<Dots label="Running"/>`: the nine dots, as a tile's glyph. |
| `Shimmer` | `.craft-shimmer` | `<Shimmer>Claude Code writes in Core</Shimmer>`: the words of work with a crest of light crossing them, left to right. |
| `Clock` | `.craft-clock` | `<Clock since={run.started}/>`: “0:42”, the time since `since`, on the window's one timer. |
| `Light` | `.craft-light` | `<Light live={acting}/>` as the first child of a positioned, rounded surface: the light that crosses it. |
| `crossOnce(host)` | `.craft-light[data-cross]` | `crossOnce(card)`: the light of `host` crosses it once, as it is selected or arrived at. |
| `wholeWords`, `roomBeside`, `fontOf` | | A name that stands alone (a flow's step, a board's name over its picture) cut after its last whole word, then “…”. |
| the reveal | `.name-reveal`, `[data-reveal]`, `[data-name]`, `[data-full]` | Any element marked `data-reveal` whose `data-name` is cut shows whole in place on the pop-over surface while the pointer or keyboard is on it; `Cut` does this by itself. |

The last round's two modules for this, `workspace/name-cut.ts` and `workspace/name-reveal.ts`, are now one,
`craft/cut.ts`: the cut of a machine string and the reveal of a cut name are one mechanism with one look.

## The tokens

All in `craft.css`, derived from `tokens.css` and `draw/draw.css`; four are new, where nothing fitted.

| Token | Value | From |
|---|---|---|
| `--craft-fill` | `#141417` | new: a surface's fill, a step above the ground |
| `--craft-well` | `#1b1b1f` | `--draw-node` |
| `--craft-key` | `#222226` | `--fill-hover` |
| `--craft-key-hover` | `#29292e` | new |
| `--craft-pop` | `#26262b` | new: the whole form of a cut string |
| `--craft-radius`, `--craft-radius-in`, `--craft-radius-key` | 12, 8, 7 px | `--draw-radius-board`, `--draw-radius-node`; 7 is new |
| `--craft-depth` | ring, top light, soft shadow | `--depth-surface` |
| `--craft-pad`, `--craft-tile`, `--craft-glyph` | 10, 28, 16 px | the reference's head |
| `--craft-hair`, `--craft-facts-row`, `--craft-key-pad`, `--craft-well-inset`, `--craft-pop-pad`, `--craft-columns-space`, `--craft-fact-gap`, `--craft-label-gap` | 1, 2, 5, 6, 6, 14, 3, 6 px | the reference's measures off the 4 px grid, named as the value rule asks |
| `--craft-active`, `--craft-passed`, `--craft-failed`, `--craft-waits` | ice, patina, fail, amber | `--lit-ice`, `--patina`, `--fail`, `--asks` |
| `--craft-shine`, `--craft-light`, `--craft-light-once` | the crest; ice at 9 % and 12 % | `--lit-white`, `--lit-ice` |
| `--craft-turn`, `--craft-dot`, `--craft-dot-step`, `--craft-shimmer`, `--craft-cross`, `--craft-cross-once` | 1.2 s, 1.4 s, 140 ms, 2.4 s, 3.2 s, 1.1 s | the reference's motions |
| `--craft-rest`, `--craft-still` | .22, .75 | a sign's part between turns, and still |

Type uses the app's roles: the statement `--f-label`, the facts `--f-small`, a key `--f-key`, code `--f-code`, a fact's
text `--f-text` and its label `--f-small` in `--fg3`.

## The work sign, from each product's own mark

The app shows each product by its own mark (`ui/src/marks.ts`). At work, the mark is cut into wedges where its own
shape parts, and the wedges light in turn, clockwise, once round in 1.2 s, each fading over the next half turn, as the
reference's rays: Claude's spark in its twelve rays, the OpenAI knot of Codex and ChatGPT in its six loops, Gemini's
star in its four points, Cursor's cube in six, Droid's eight arms, Qwen's six arms, the chip of a model on the
person's own machine in its eight pins. The bounds are angles measured from each path (the radius of its outline by
angle, its valleys taken as the bounds), in `craft/sign.tsx`. Every other mark, a lettered one and the two pictures
(Crush, Aider) turn in eight even wedges: the same quiet turn from their own shape. A run that is nobody's (a proof's
run, a terminal at work with no agent's mark) shows nine dots with a wave crossing them from the top left. Waiting on
the person stands still, in amber (`Glyph tone="asks"`, `Word tint="waits"`). With reduced motion or still effects
every part stands at .75, a word stands in its own tone, and no light crosses; the clocks still count.

## One clock, and only on screen

`craft/clock.ts` gives every motion of work (`craft-turn`, `craft-dot`, `craft-glint`, `craft-glint-text`,
`craft-cross`) the document timeline's origin as its start, whenever and wherever it starts, so any number of signs,
words and lights stand at the same phase. A sign, word or light that is off screen carries `data-away` and holds still
until it comes back, when it starts again in step. At the project board's far zoom level nothing that shows work
moves. The running clocks are written by one timer, four times a second (so each turns within a quarter second of its
own second), only while a clock is on screen and the window is shown; with none on screen it stops.
`__craft.clockState()` tells a page check whether it runs.

## How a place is marked live

| Place | What shows while an agent acts there |
|---|---|
| A board on a part's canvas | the card's `Light` crosses its surface under the band of its name; the board's mark is the agent's work sign, and “Claude Code writes” shimmering and the clock stand at the right end of its name row (`BoardName`, part-canvas.tsx) |
| A part's card on the project board | the card's `Light` crosses its surface; above it the agent's work sign, “Claude Code writes in Core” shimmering and the clock (`LiveMarks`) |
| A part's row in the List's table | the work sign and its verb (“writes”) after the part's name (`LiveSign`); the row keeps its height and columns, the name gives the room and shows whole on pointer |
| A part's group in the Rules | the same after the group's count |
| A row of a List view with its `LiveMarks` | the work sign, the words and the clock |
| A working stretch in the statistics' lanes | the same `Light` |

The ring and tint that breathed over a place (`arrivals.css` `live-breathe`, `live-breath.ts`, `.live-glyph`) are gone
everywhere; the one band as an agent began is the same light, which now starts at the shared phase. When the mark ends,
the light, sign and words go at once, and the view is still. A part card's “is working here” (an agent's session busy
in the part without writing the plan) stays still, as the calm whiteboard asks.

## How a selected board reads (form A)

A board (a part's card on the project board, a board on a part's canvas) as it is selected: its name and its mark turn
ice (`--craft-active`) and its light crosses it once. No outline is set off from it, and no ports show. Arriving on it
from “Show on board” in the List selects it the same way; the light crosses as the camera arrives (`board-view.ts`).
`data-ring` still marks a place that was arrived at, for a moment; a docked entry's row still wears its hairline ring.

While it rests selected, the person sees which board Delete, a connection or ⌥⌘Z act on by its name and mark in ice,
which stay so until the selection moves; the keyboard's place on a board reads the same way. At the far zoom level,
where a part's name may not show, the selected card's own edge turns ice. Other things on the board (a note, a shape,
a drawing, an entry, a title) keep their own selection marks.

A board's four ports (`connection-handle`) stand where a connection can start (the one selected board, or every board
while the connection tool is chosen) but show only where the pointer is at the board's edge, and all of them while a
connection is being drawn (`.project-board[data-connecting]`).

## The proof on a part's canvas

As section 2 of the reference: one surface 470 px wide; the tile with the verdict (an open ring before a run and after
a changed command, nine dots while it runs, a tick, a cross, a square for a run the person stopped); the claim; the
facts, “Not run yet”, “Running since 4:13 PM 0:42” (the word shimmering, the clock counting), “Passed 9:05 AM 3 min
12 s”, “Failed, exit 1 9:06 AM 48 s”, “Stopped 4:14 PM”, “Not run since its command changed”; the one key, “Run in a
terminal”, or “Show its terminal” while it runs, as wide as the wider; and the command in the well with the mark of the
agent that wrote it, cut at the letter and whole under the pointer. A run ended by a signal or by its terminal stopping
reads “Stopped”, on the board and in the Record (“Ended by a signal” and “Interrupted” are gone). The board never
changes size when a run starts or ends; its outcome arrives with one crossing of its light.

## The motion rule

`scripts/motion-check.cjs` allows an endless animation only on a rule whose every selector ends on one of the three
motions of work, each on the element that carries the work: a part of a work sign (`[data-work=sign]`), the crest of a
shimmering word (`[data-work=shimmer]` or its own `::before`), and the light across a working surface (the `::before`
of `[data-work=light]`). Its self-test passes the five rules `craft.css` writes and fails eleven near misses: a plain
class, a descendant of a sign's part, a sign part's pseudo-element, the light's own element, a look-alike value, a
look-alike attribute, a rule that also reaches another element, the last round's breathing place and working sign, a
crest's `::after` and a light's `::after`. `docs/ui-handbook.md` §6.5 and §7 and `docs/ui-rules.md` say the same.

## Differences from the sketch, and why

- The fact columns' text is 13 px on 18 (`--f-text`), not 12.5 px, and the label 12 px in weight 400, not 500: the
  type check holds every page to the app's roles, and these are the nearest.
- The key is 12 px on 18 inside 5 px padding (28 px high, as the sketch's): `--f-key` has an 18 px line.
- Claude's sign lights twelve rays, not eight: the app shows Claude's own mark, which has twelve.
- The shimmer moves with transform only (a crest window and its copy of the words moving against each other), where
  the sketch moved a background: the motion rule allows transform and opacity.
- The light crosses a canvas board's drawn surface under its name band; on a proof that is the surface itself.
- At the far zoom level the selected part card's own edge turns ice (see above), which the sketch has no level for.
- The proof's board no longer shows who asked for the last run beside its outcome; the Record says it (“Asked by”).

## Proven by

- `scripts/craft-check.cjs` (new, `workspace` lane, both engines): every component on a page of its own
  (`scripts/fixtures/craft-check.tsx`) in the reference's measures; the proof in its six states with each word in its
  tint and the same size in every state; nothing that is a sentence cut; the long command cut at the letter on one line
  and whole under pointer and keyboard where it starts, moving nothing; every motion of work on the one clock, two
  Claude signs in step and each mark turning in its own parts; the single crossing; waiting still in amber; no box of a
  proof or a working surface changing size or place on any frame through eight starts and ends of work; the clocks'
  timer stopping with no clock on screen and right again when one comes back; reduced motion and still effects still.
- `scripts/proof-check.cjs` (rewritten): the new structure, “Not run yet”, the marked command, running with dots,
  shimmer, clock and light, passed, failed, a run whose terminal is stopped reading “Stopped”, a changed command, the
  outcome's single crossing, every frame measured, and the Record's “Stopped”.
- `scripts/arrivals-check.cjs` (rewritten where it asserted the breathing): two live boards show the agent's sign,
  shimmering words and clock and their lights cross in step, nothing else moves, all still at once when the mark ends;
  the Core card's light, the List's and the Rules' sign and verb with the row keeping its height, nothing moving at the
  far level or under reduced motion; a card that takes a picture crossed once by its light.
- `scripts/outline-check.cjs`: an arrival from the List reads as form A (name ice, one crossing as the camera arrives,
  no ring); with reduced motion the name is ice at once.
- `scripts/motion-check.cjs`: the rule above; the motion fixture's working sign is the new one.
- `scripts/statistics-check.cjs`, `same-page-check.cjs`, `part-canvas-check.cjs`: their selectors for the light and
  the proof's key.

## Outside the foundation's own files

`ui/src/ui.tsx` (a working `Glyph`, `Ring` and `Mark` draw the work sign), `ui/src/signs/` (the breathing working sign
removed), `workspace/challenges.tsx`, `packages.tsx`, `build-table.tsx` (`<Glyph working>` in place of `<Working>`),
`live-work.tsx/.css`, `arrivals.ts/.css`, `part-list.tsx`, `project-rules.tsx`, `statistics.tsx/.css`, `board.tsx`,
`board.css`, `board-view.ts`, `connections.css`, `part-canvas.tsx`, `part-sections.tsx`, `proof-run.ts`, and the
checks named above.

## Left for the packages that build on this

- (Done by the canvas package: the sign and the words of work stand on the board's own name row, the group's heading
  stays clear.)
- A part's card still shows the agents working in the part as still marks and words; the study's card puts the work
  sign and words in its head.
