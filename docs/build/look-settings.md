# Settings and the whole window

## Screens

At 360 px the old Settings sidebar took space from the controls people needed to use. The selected section now stays in a horizontal strip above the form. At 720 and 1280 px the sections stay beside it. The clearest difference is the Agents row. Its disclosure remains reachable at 360 px, and opening it shows the full agent name and version. Before and after

The nine Settings sections have 1,422 browser captures at 1280, 720 and 360 px, with small, default and large text in Chromium and WebKit. Each has the inventory’s empty, one, many, longest and failing fixtures. On a fixed preference such as a terminal font, several of those fixtures legitimately show the same control. The picture names below identify additional states reached through the UI or a delayed fixture reply. Screen pictures

| Screen | Additional states reviewed |
| --- | --- |
| Tasks, stored as settings-thoughts | Listening for a shortcut, refused combination, login approval, Windows display read failure. |
| Agents | Empty detection, detection in progress, details, failed start command, add form and role menu. |
| Behaviour | Selected sentence, adding, delayed read and 1,000 sentences. |
| Models | Editing the local connection, model menu, delayed settings read and pending sign-in. |
| Projects | Open chooser, editing aliases and a chooser with 1,000 numbered project records. |
| Voice | Selected service, service consent, language menu and download in progress. |
| Appearance | Custom hue, live synthetic microphone and refused microphone. |
| Terminal | Editing the font, long font name, selected size and line height. |
| About | Checking, downloading, installing, failed restart, licence and complete release notes. |
| Usage on Home | Absent, one token, multiple providers, a failed read, and a 16-digit numerator and limit alongside a long multilingual plan name. Usage pictures |

## Repaired

| What the person saw | What they see or can do now | Owning files and evidence |
| --- | --- | --- |
| A phone-width navigation column squeezed the form. A refused host read could leave a blank or plausible default. | The selected tab stays in view. The failed setting names its own retry. The recorder shows the combination being entered. | settings.tsx, form.tsx, window.css. Tasks |
| Agents could appear to keep searching after an empty result. A version or the details key could disappear. | An empty result leaves Check now and Add available. The expanded row gives the complete version. A failed start command links to the editable field. | agents.tsx, window.css. List and version  Command |
| A long start sentence consumed its neighbours’ space. Removing a row lost the editing position. | The resting sentence has an ellipsis. Focus reveals its text. Removal focuses the next sentence, the previous one at the end, or Add when the list is empty. | behaviour.tsx, behaviour.css. Sentences |
| Choosing a project changed two switches while unrelated projects’ alias and folder controls remained below. | The chooser governs all settings beneath it. The folder ending survives truncation and focus exposes the whole path. | projects.tsx, project-settings.tsx. Projects |
| Models showed editable defaults after a read failed. Editing a local connection could offer Remove twice. | A failed read offers a retry. Editing focuses Address, shows one Remove and returns focus to Change on Cancel. | models.tsx, consent.tsx, consent.css. Failed read  Editing |
| Colour and long choices competed with the label column. Switches had an 18 px hit area. | Long choices collapse to a chooser in narrow sheets. Short choices support arrows, Home and End. Switches have at least 24 px of height. The terminal font field gets the full narrow row. | settings.tsx, form.tsx, form.css, window.css. Appearance and Terminal |
| About lost release notes after character 400 and described an installed update’s failed restart as a failed check. | The full note opens in place. About distinguishes checking, installation and restart failure. | update.tsx, settings.tsx. Updates |
| Voice consent described holding the key even for click-to-record. A long usage figure could displace the provider and plan. | Consent names the recipient and when the recording leaves. Focus or hover reveals the complete usage reading and reset time. | consent.tsx, speech/record.ts, home-data.ts, home.tsx, home.css. Voice and usage |

The guide now describes project selection, sentence editing, agent details and release notes. The fixture checks cover failed reads and retry, complete version and notes, narrow-menu placement, sentence bounds, switch targets and focus. The project-start check now waits for the asynchronously loaded draft key before counting it. [Guide](../../site/docs/index.html)  [Settings regressions](../../scripts/look-settings-check.cjs)

## Words

Applied “Align52 could not read {setting}.” and “Read setting again”, the three waiting-question hints, the specific login-unavailability reasons, “To the selected agent”, “Align52 sends the recording when you finish dictating.”, “Agent working folder”, “Keep the plan in Git” and “Local model”. Removed the unused wait choices. The command-agent instructions now distinguish the exit status from the task outcome.

Applied “Microphone”, “Data sent to {service}”, the recording and unencrypted-connection sentences, the local-model and recognition failure sentences, “Download model” and “Try again”. Counts use “1 token” and “2 tokens”, and progress uses “50%”. About uses “Release notes for {version}”, “Align52 could not check for updates.”, “Check again” and the installed-update restart failure sentence. The requested “Restart Align52” action needs host support. The plan’s three Behaviour choices remain verbatim. [Wording review](review-5-words.md)

## Shared files

| File | Reason |
| --- | --- |
| workspace/form.tsx | The shared controls own radio navigation, menu positioning and focus, recorder reset and access to truncated row names. |
| workspace/form.css | Keep the selected choice legible and the chooser and its text within their available width. |
| workspace/window.css | Settings owns the narrow tab strip, row columns and disclosures here. The common switch needed a larger hit area and distinct pointer states. |
| workspace/consent.tsx and consent.css | Settings and speech setup use the same connection fields. Their recipient, focus, retry and removal behaviour belongs with those fields. |
| home-data.ts and the usage section of workspace/home.tsx and home.css | Both the unit and full reading belong to the usage row on Home. |

## For the core and host

The updater reports a restart failure as a versionless failed update with an English reason. The window recognises the reason emitted by this host. A typed restart-failed state and a restart-only operation would let About offer “Restart Align52” without checking for or reinstalling an update. The global shortcut reservation names in core/proto/src/keys.rs should match the visible command names. Core and host source were read only.

## Across the window

Reviewed the other 38 inventory screens in Chromium at 360, 720 and 1280 px at all three text settings. The links compare the two actual fixtures. Distinct jobs can warrant distinct controls, particularly a ten-second Undo row for running work and a confirmation for discarding changes.

**Tab order and focus.** Settings starts on the selected section, visits its visible controls in reading order, then Close. Only the selected radio participates. An open menu gives Escape back to its trigger. A removed Behaviour sentence and a cancelled local-model edit have explicit return targets. Across the window, the project stage bar precedes its view keys and content, terminal tabs precede terminal input, and reply choices precede the reply field and footer. Terminal input takes Tab as program input. Chromium draws the common accent outline on buttons, an inset outline on rows and an underline on fields. The active terminal owns its cursor and tab edge. Default headless WebKit skips ordinary buttons in several non-Settings sheets and can reach BODY. Its sequence differs from the native Mac web view’s full-keyboard setting. Per-screen focus and key readings

**Shortcuts.** The table gives the Mac spelling. On Windows a Command-letter window command generally becomes Ctrl+Shift+letter, Command-number or punctuation becomes Ctrl+number or punctuation. Split down is Ctrl+Shift+E, open in new window is Ctrl+Shift+M, Back is Alt+Left, terminal end is Ctrl+End and Undo is Ctrl+Z. A recorded replacement supersedes its default.

| Keys | Where shown | Result in the review |
| --- | --- | --- |
| ⌘N, ⌘T, ⌘O, ⇧⌘N | New task, terminal tab strip, File and project menus | Opened Composer, added a terminal, requested the folder picker and requested a new window. Native picker/window completion was outside the fixture. |
| ⌘W, ⌘⌫, Esc | Tab, Stop, countdown and confirmation keys | Close, explicit stop/discard and cancel worked in their prompted fixtures. Chromium passed Undo and expiry. One WebKit Stop-now run failed after selecting another tab. |
| ⌘F, Return, Shift+Return, Esc | Find, terminal search, Earlier | Find opened Earlier from Home and the find field in a terminal. Escape closed Find. Both match-direction keys were pressed. The fixture trace does not independently identify the matched text. |
| ⌃⌘S, ⌘D, ⇧⌘D | Sidebar and split keys, View menu | Both splits added a pane. The Mac sidebar accelerator belongs to the native menu and had no browser-only effect. |
| ⌘U, ⌘P, ⌘R | Project tab, terminal/preview menu, Reload | Project changed the active tab. Reload requested a read. The sampled preview-switch press produced no observable change in that fixture. |
| ⌘= or ⌘+, ⌘−, ⌘0, ⌘↓ | Terminal context menu and text-size commands | Size presses issued terminal calls. End was pressed on a terminal already at the bottom. |
| ⌘,, ⌘1–9, arrows, Home, End | Settings key, section labels, choices and menus | Opened Settings and selected Tasks, Agents, Behaviour, Models, Projects, Voice, Appearance, Terminal and About. Arrows move through choices. Home/End select the ends. |
| ⌘[, Esc, ⌘I | Back, Earlier and Session details | Escape returned from Earlier. Command-[ did not return from its focused search field. Details opened the session sheet. |
| ⌘J, ⌘K, ⌘L | Composer agent, destination and task-weight controls | Agent opened its list. Destination moved focus to the chooser. Weight was pressed and exercised in the Composer checks. |
| Return, ⇧Return, ⌘Return | Composer and Tasks preference | Return sends or inserts a line according to the preference. Shift+Return inserts a line in Return-sends mode. Command+Return sends in multiline mode. Replies use Return. |
| ⌃⌥Space, ⌃⌥J/Y/N | Global capture and waiting-question recorders | Default values, replacement, collision, refusal and reset exercised through the host fixture. System-wide dispatch while another app is frontmost remains unverified. Windows defaults are Alt+Shift+Space/J/Y/N. |
| ⌥Space, E, Esc | Voice recorder, microphone and guide | Synthetic dictation exercised hold/release, edit-before-send and cancel. Windows uses Ctrl+Space to talk. |
| V, N, P, I, C, 1–6, F | Board tool tray and Fit | The eleven click/key pairs selected the expected tools in both engines. F fits the board. |
| Arrows, Shift+arrows, Space, Return, Esc, Delete/Backspace | Selected board item, toolbar and editing controls | Navigation, selection, opening, cancelling and deletion are contextual. Board suites exercised editing and undo. |
| ⌘C/X/V/D/Z, Option-drag | Board editing, terminal copy/paste and edit menus | Both board engines passed cross-project copy/cut, paste, duplicate, Option-drag and Undo. Terminal clipboard behaviour depends on a selection and the platform clipboard. |
| 1–9, T, Y/N, Return, Esc | Reply, move and send sheets | A numbered reply submitted, T focused the reply field, numbered destinations selected, and Escape cancelled. Yes/no applies only to a corresponding question. |
| F, R, D, ⌘⌫, Return, Esc | Session, result, Changes and settle actions | F opened follow-up and Return opened the terminal. Settle and stop keys dispatched in their fixtures. R and D are offered only when the corresponding changes exist. |
| Left/Right, Up/Down, Home/End, Tab/Shift+Tab, Space/Return | Tab strip, split separator, menus, lists and forms | Context determines moving a tab, resizing a split, navigating a choice or activating a focused control. The focus readings give the actual stops by screen and width. |
| I, K, D, R, F, Return | Home or Earlier task row, sidebar session | The handlers open details, keep, discard, review, follow up or open the row as applicable. I is also handled on a sidebar session. These individual row mnemonics were source-checked. |
| T, Delete/Backspace, Return | Draw canvas, selected label, custom colour field | The canvas handler adds text or removes the selected label. Return accepts a valid colour. These local bindings were source-checked. |
| ⌘H, ⌥⌘H, ⌘M, ⌘Q, Alt+F4 on Windows | System application, Window and File menus | Native Hide, Hide Others, Minimise, Quit and Close Window were outside the headless test. |
| Alt or F10, menu arrows, Return, Esc | Windows menu bar | Defined in the Windows page. Native Windows menu execution was unavailable. |
| ⌘A/X/C/V/Z, ⇧⌘Z, ⌘←/→/↑/↓, ⌥←/→/⌫ | Native Edit menu, text fields and recorder’s reserved combinations | The keys catalogue reserves the editing meanings. Native selections, system clipboard, application Hide, Minimise, Close Window and Quit were not driven. |

**Text sizes.** These are visible computed CSS pixels from the populated fixtures, unioned across the three widths. A heading adds a size on several screens. The terminal’s measured 13.29 px cell font follows its independent terminal preference. SVG artwork and text baked into screenshots are outside the DOM readings. Measurements by screen, width and preference

| Screens | Small | Default | Large |
| --- | --- | --- | --- |
| All nine Settings sections, agent menu, capture, close tab, close workspace, Earlier, Home, Move, pad, Reply, Send, Session, Settle, speech, Stop | 10, 11, 12 | 11, 12, 13 | 13, 14, 15 |
| Board, Build, List | 10, 11, 12, 18 | 11, 12, 13, 20 | 13, 14, 15, 23 |
| Challenge, Look, package edit, package return, Part, project details, Record, Registry | 10, 11, 12, 18 | 11, 12, 13, 18 | 13, 14, 15, 18 |
| Draft, Editor, Vision, Welcome Agents, Welcome Projects, Welcome Voice | 11, 12, 18 | 12, 13, 20 | 14, 15, 23 |
| Find, Preview, Terminal | 10, 11, 12, 13.29 | 11, 12, 13, 13.29 | 13, 13.29, 14, 15 |
| Notch | 10 | 11 | 13 |
| Package | 10, 11, 12, 15, 18 | 11, 12, 13, 16, 18 | 13, 14, 15, 18 |
| Picture | 11, 12, 18 | 12, 13, 18 | 14, 15, 18 |
| Result | 10, 11, 12, 13.29, 15 | 11, 12, 13, 13.29, 16 | 13, 13.29, 14, 15, 18 |

## Owner's call

Keep the plan’s “Just do it”, “Do it and note it” and “Show first” until the owner changes those three choices together with the seeded start instruction. Keep edited instructions and stored preference values. For the project-title family that stays at 18 px across Preferences, I recommend adopting the existing scaled heading used by Vision. That decision affects the whole window.

## Not checked

This is fixture evidence. Installed apps, real agents, personal agent homes, physical microphones, updates, system-wide capture and a native Windows window were outside the review. The enlarged visual review covered representative states and before/after comparisons. All 1,854 review JPEGs decoded at the stated dimensions. I did not inspect each one separately enlarged or verify every transient pointer state. Keyboard observations distinguish a press from a verified effect. Other reviewers’ changes still need a joined-window run.

The repairs, report and eight captioned comparison sheets are committed locally on build/l-settings. The worktree is clean.

The final UI type check and all 88 unit tests passed. The production build, eight guide checks, 1,034 named CSS values and the 705-file PNG inventory passed. Earlier browser runs passed ui-check, 468 flat-surface checks, both model and board engines, speech, and the default and small Settings row sweeps. The large-text sweep identified an assertion that rejected a correctly expanded footer label. Its expectation now includes the full label when clipped. The interrupted final browser runs did not produce a pass for that change or the final focus repairs. The final Settings, ui-check and flat-check invocations each stopped at the fixture server because this session denied listening on 127.0.0.1.

The keyboard log contains 282 tab walks and 99 shortcut observations. A partial final rerun replaces the preceding entries for the same screen, width and key. The checkout-local Cargo target produced by the first flat run was removed. Subsequent Cargo runs used the requested shared target with four jobs.
