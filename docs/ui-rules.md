# Align52 UI craft

Align52 is a dark drafting table. Use the shared rows, keys, drawings and signs. Show what exists and at most one next step. Separate groups with space and hairlines. Use amber where a terminal waits at its agent’s prompt. On the plan, amber marks a queued change or a picture whose source differs.

1. **Rows.** Keep the name and key on one line at every width. Drop the least important column first. Shorten running text with an ellipsis and expose the full text in one interaction. Prose may wrap.
2. **Space.** Use 4, 8, 12, 16, 24, 32 or 48 px. Leave more space between groups than within them.
3. **Corners.** Subtract the inset from the outer radius to get the inner radius.
4. **Depth.** Give floating surfaces a lighter ground, a fine translucent edge and two shadows.
5. **Layers.** Page 0, row or card 1, sticky bar 2, menu or popover 3, sheet and veil 4, toast 5.
6. **Type and targets.** Aim for three type sizes. Use tabular figures in columns. Give every target at least 24 px.
7. **Waiting.** Keep a loading key’s label. For the first second show no loader. At 2–10 seconds show a local spinner or page skeleton. Beyond 10 seconds show measured progress, an estimate and a way to stop.
8. **States.** Render empty, one, many, longest text and failing at three widths.
9. **Origin.** Grow a menu from its key, a popup from the middle of the window and a board item at its place. Leave by the same route.
10. **Timing.** Press, select and hover immediately. Switch in 100 ms. Menus enter in 220 ms. Panes, sheets and popups enter in 440 ms and accept input immediately. Both leave in 140 ms. Rows arrive in 380 ms. A dropped card settles in 560 ms with 16% overshoot. The gentler growth curve overshoots by 4%. Refusal and check drawing take 300 ms, sparks 700 ms, a tool play 1200 ms and an arrival light 1600 ms. Stagger related pieces by 70 ms. A working mark breathes every 2800 ms. After a 1000 ms delay, the loading light crosses in 1100 ms or the local spinner turns once in 800 ms. Show transfer progress at 10 seconds. Animate transform and opacity or draw a line. Input can interrupt each motion.
11. **Signs.** Show one sign at the thing it describes. Keep one thing moving at a time. A sign paints its mark on the surrounding ground. Give a live process a ten-second row with Undo; the countdown is the only behaviour before ending running work. Confirm discards in their existing dialogs.
12. **Drawings.** Use the page kit for board tools and page states. Preserve each maker’s own mark.

**Keys and surfaces.** Use the kit’s metal primary for a surface’s committing action. Its sheen, top light and contact shadow come from the depth tokens. For a raster separator, use the shared muted band of four 4 px cell rows with decreasing weave density. Ordinary actions use raised graphite. Quiet actions use secondary text and a tone on hover or press. A floating tool group uses tray depth. Page pictures sit in an inset well with an 8 px corner inside a 12 px tile. Selection has one still ice glow. Draft pictures are dimmed and carry the raster sign. Personal notes keep their reading contrast. Maker marks use their original artwork.

**Lists.** Each row after the first owns one full-width top rule. Leave both outer edges open. Separate groups with space. Use the kit’s alternating row tone for Settings, the idea bin and lists of controls. Keep the aligned label column and raster between groups as the gallery alternative.

**Board.** Keep counts, dev-server controls and the Board / Statistics switch under the tabs. Escape returns from Statistics. Put selection actions beside the tile or area label. Send to agent opens the centred compose dialog. Use four-pixel raster cells between its page token, field and destination. The destination menu groups open sessions by maker and sorts their names within each group. Installed agents follow under New session. Select, Draw and Write share one rail. A selected page or piece offers its full address beside the selection. Areas show counts and tile positions in the overview. Threads and selection stay still.

**Slats.** The large chromatic band went with Home and stands nowhere else. Popups use a plain ground. Use stripes on small surfaces only to read a level or usage.

**Effects.** Use the existing motion preference for window feedback. The board remains still under the pointer.

| Sign | While motion is on | Still twin |
| --- | --- | --- |
| Working | The agent’s own mark lights its parts in turn (nine dots for a run that is nobody's), its words shimmer, its clock counts, and a soft light crosses the surface it works on about every three seconds, all on one clock. | Its mark stands still and bright, its words and clock stay. |
| Loading | After 1 second a light crosses the grey lines once. The lines stay until the page arrives. | The lines stay. |
| Arrived | An agent’s or an outside change lights its place once for 1.6 seconds in the cool end of the ramp. | Its ice-coloured mark stays until the person has seen the change. |
| NeedsYou | An amber mark stands at a terminal that waits at its agent’s own prompt, and at that terminal’s session, until the prompt is answered in the terminal. | Same. |
| Failed | A red mark, what failed and the next step stay at the failure. | Same. |
| Refused | The field shakes once for 300 ms, each swing smaller than the last. Its reason stays beside it. | Only the reason. |
| Done | The key names the outcome. Its check draws itself over 300 ms, with sparks at the press that kept the thing. | The completed check. |

Nothing blinks. Only Working repeats. Use the named values in `ui/src/tokens.css`. Keep meaning, focus and hit areas intact under Reduce Motion.

**Status menu.** Put a capture failure first, followed by one item per waiting terminal. Each item names its agent, project and prompt. Separate these items from Open Align52 and Settings, and separate Quit Align52 from both. A prompt takes the keyboard to its terminal. The icon uses the workspace amber for a waiting terminal and a live level for background recording.
