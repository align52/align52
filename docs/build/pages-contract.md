# Pages in Align52 4.0

## Changes since the draft of 2563fc98

- **Live mode.** Run page now opens a disposable native child WebView containing an opaque sandboxed document. Layout, controls, canvas, animation frames, timers and local ES modules run in the browser engine. QuickJS, LinkeDOM, the snapshot relay and interpreter budgets are gone. Renderers supply a document and its revision's companion bytes. The still and the four core calls keep their existing contracts. macOS and Windows have native live surfaces. Linux currently offers the still.
- **Piece addresses.** An existing page wins a two-part address. The collision handling added in `64402c45` retains the source selector. New aliases now append the word `option`, reserve the other declared names and report the full assigned address in the show reply. Clients must use the returned name. Existing stored revisions and their record inverses keep their saved addresses.
- **Companions.** Since `8cdce73d`, a whole page resolves literal stylesheet, image and script references against its uploaded manifest. Live mode extends that lookup to module imports. Piece projections receive only their projected content.
- **Transfers.** Since `a7ddd425`, content offsets, upload offsets and content continuation positions use the protocol's JSON-safe `Offset`. Follow the chunk, batch and control-frame limits below.
- **Documentation and checks.** `96085bbb` tracked the full contract. `503987b8` exercised both domain errors and their nearest-name suggestions through the fixture CLI. Both error replies and exit statuses are retained.

A page is a decision or explanation an agent shows beside its terminal. Showing it publishes a draft immediately. The person can paste its name into a conversation. A client can also use that name to read the page or one of its pieces. Every mutation takes effect when the command succeeds. There is no approval step.

## Addresses and content

A page address is `page` or `area/page`. Append `/piece` for one option or section. Examples are `how-tidepool-is-built`, `how-tidepool-is-built/storage`, `interface/start-button` and `interface/start-button/paper`. Areas have one level. The agent chooses the area or leaves the page at the top level. Areas exist while at least one current page belongs to them, including a page in the idea bin. The index lists area names alphabetically.

`--as` supplies the name, otherwise the title supplies it. The title comes from `--title`, the first HTML title or Markdown heading, then the original primary filename including its extension. Title whitespace collapses to single spaces. Each address segment uses lowercase Unicode letters and digits, joins runs of other characters with one hyphen and drops leading and trailing hyphens. The fallback for an empty segment is `element`. Reads, builds and anchor acknowledgments accept the exact address or a unique final segment. Exact addresses take precedence. An ambiguous short name lists its matching addresses. Replies identify the full address.

`--in interface --as start-button` and `--as interface/start-button` can name the same page. An existing complete page address takes precedence over interpreting the last segment as a piece. Showing an existing piece address renews that piece inside its parent. When a top-level page declares a piece whose address already names an area page, append `-option` to the piece until the full address is free. Reserve every declared selector before assigning aliases. Also preserve names of archived pieces with a different selector. For example, with area page `button/paper`, a piece declared as `paper` becomes `button/paper-option`. If the content also declares `paper-option`, it keeps its own name and `paper` becomes `button/paper-option-option`. Its source selector stays `paper`. The show reply appends ` Piece names: paper is button/paper-option-option.` to its last line. Multiple assignments are comma-separated in declaration order. An explicit name renews the address, even when the maker, filename or form differs. The person’s editor sends `fresh_name: true` for automatic names. Under the project lock the service appends `-option` until the candidate is free of both pages and pieces, including binned entries. The first line of the show reply names the assigned address. A second wordless drawing can therefore be `sketch-option` even when two editors saw the same index.

The first input file determines the form. Additional positional files are companions. The store retains their order, filenames and exact bytes. The CLI strips input directories and prefixes duplicate basenames with `2-`, `3-`, and so on. The stored bytes remain available if a source moves or disappears. Eligible definitions can also follow their enrolled project file.

| Form | Detection | Pieces |
| --- | --- | --- |
| `html` | `.html`, `.htm` or a leading HTML doctype or html element | Literal `data-piece="paper"` on an element |
| `svg` | `.svg` or a leading svg element | Literal `data-piece` on an element |
| `jsx` | `.jsx`, `.tsx` | Literal `data-piece` on an element. Extraction never evaluates JSX |
| `markdown` | `.md`, `.markdown`, `.mdown`, `.mkd` or Markdown structure in plain text | ATX and Setext headings outside fenced code, including the title heading |
| `picture` | PNG, JPEG, GIF, WebP, AVIF or BMP extension | Command declarations |
| `notebook` | `.ipynb` | One-based `cell-1`, `cell-2` and so on, including Markdown cells |
| `mermaid` | `.mmd`, `.mermaid` or a Mermaid header | Nodes, participants, states, entities or timeline periods |
| `dot` | `.dot`, `.gv` or a Graphviz graph declaration | Node identifiers |
| `csv`, `json-table` | `.csv`, `.tsv`, `.table.json`, a delimited table or a nonempty JSON array of records | Command declarations |
| `vega-lite` | `.vl.json`, `.vega-lite.json`, `.vl`, `.vega-lite` or a Vega-Lite spec | Command declarations |
| `latex` | `.tex`, `.latex`, `.math` or a math signature in plain text | Command declarations |
| `openapi` | OpenAPI suffix or a top-level OpenAPI or Swagger document key | One per method and path, e.g. `post /sets` at `post-sets` |
| `sql`, `prisma`, `dbml` | SQL table declarations, Prisma models and DBML tables | One per table. Its selector is the exact qualified name |
| `cell` | Python, Node JavaScript, executable TypeScript, shell, Bash and SQLite queries | Command declarations |
| `typescript`, `json-schema` | TypeScript declaration suffixes or declarations, JSON Schema suffixes or top-level schema keys | Command declarations |
| `diff`, `graphql`, `protobuf`, `asyncapi`, `code` | Specific suffixes, document signatures, then ordinary source extensions | Command declarations |
| `text`, `file` | `.txt`, or any remaining file | Command declarations |

All forms also accept `--pieces paper,glass`. Content declarations come first. Repeated ordinary declarations share a piece. Distinct operations or tables whose selectors normalize to the same segment acquire numbered names in declaration order. Page and archive collisions then use the readable option rule above. A Markdown piece contains its heading and the text up to the next heading, at any level. Repeated matching headings contribute their sections in order. HTML, SVG and JSX pieces use serialized matching elements, with other declared pieces nested inside them omitted. SVG selections retain an SVG root. A command-only piece has a readable name but no source range. Its projection is that name as plain text. Showing a new file under that piece’s exact address gives it complete independent content.

## Portable store and record

All paths below are relative to the project. The JSON object in `.align52/project/pages/index.json` maps each qualified page name to the current metadata. An absent index is an empty board. Original bytes are immutable blobs in `.align52/project/pages/files/<sha256>`. Content hashes are storage details. Readers and people address pages by name.

| Field | Meaning |
| --- | --- |
| `area`, `name`, `title`, `form` | Optional area, unqualified name, display title and form string |
| `files[]` | Ordered objects with `name` and lowercase SHA-256 `digest`. The first file supplies the page |
| `maker` | `{agent,session}` of the most recent show. The service derives it from the authenticated terminal and its session. Device writes use `you`. The outside CLI uses the terminal agent’s environment markers, with `you` as fallback. Outside and device writes have a null session |
| `time`, `version` | Unix milliseconds when last shown and an opaque revision token. Every show, build, anchor acknowledgment and retirement sets a fresh revision. Take-back restores the saved revision |
| `state`, `selected` | `draft`, `truth` or `idea_bin`, plus the sole selected piece name when reduced |
| `place` | Optional board coordinates `{x,y}` in project space. A placement edit records its inverse and preserves the content version. |
| `pieces[]` | Each has `name`, `state` and nullable `source`. A null source selects that name in the primary file. An explicit source holds `{file,form,selector}`. A null selector uses the entire saved file. This keeps archived pieces readable across revisions |
| `threads[]` | Target address strings from repeated `--on`, in order. Forward references are allowed |
| `anchors[]` | Each has `path`, nullable `symbol`, nullable `fingerprint` and nullable `seen` time. The first colon separates the project-relative path from the symbol |
| `generation`, `followed_file` | Optional renewal identity and optional project-relative primary source path |
| `anchor_watch[]` | Optional per-anchor file fingerprint, declaration location status, acknowledgment count and notified fingerprint |
| `described_files_changed` | A watched file changed since baseline. Showing the page or acknowledging its anchors clears the flag |

Each write holds the existing project lock, publishes needed blobs, then journals the index change and its portable record line together. The line contains the actor, time, tool `Page`, action and address, with session and terminal when available. `pages.record` lists the receipts. The device call `pages.take_back` restores the previous indexed value. Moving a tile writes its world coordinates with `pages.edit` and uses the same inverse record as a content edit. The inverse block is per page. Later writes to a different page survive undo. Later changes to the same page must themselves be taken back first. Taking back a creation removes its index entry. Blobs remain available for other pages and record history.

| Before | Action | After |
| --- | --- | --- |
| Absent | Show | One draft with its maker, files, declarations, threads and anchors |
| Draft, truth or idea bin | Show at the same page address | One replacement draft. Its current declarations are draft. Previously binned pieces absent from the replacement keep their archived source and name. The record retains the preceding version |
| Any state | Build the page | Truth with the whole current file. Current-source pieces become truth. Pieces retained solely from another file revision stay in the bin |
| Any state | Build a named piece | The parent and that piece become truth. The parent displays the selected content. All other pieces become idea bin and retain their addresses |
| Existing piece, including idea bin | Show a file at the piece address | Its parent becomes a draft showing the new file as the selected draft piece. Other pieces go to the bin with their source |
| Draft belonging to an ending session | End that session | The page and all its pieces become idea bin. Each affected page gets a separate reversible record |
| Truth, or draft owned by another session | End a session | State and maker stay as they were |
| Any state | Acknowledge anchors on page or piece | Record the parent’s anchors as seen now, refresh fingerprints, clear its change flag and preserve its state |
| Result of a recorded write | Take back | Restore the previous page, including its exact source, selection, state, maker and anchors |

A renewed version starts its own draft lifetime. A draft without a session stays draft until someone builds or renews it. Startup reconciles drafts whose sessions this device knows have ended. An unknown session in a portable project may still be active elsewhere. A symbol anchor tracks its declaration and its containing file separately. Whitespace, comments and common formatting changes are normalized. Missing or ambiguous symbols fall back to their file. A named read explains that fallback. Old entries acquire a baseline on observation. Missing or inaccessible files can have a null fingerprint.

The service follows a definition when the CLI supplies a primary source under the enrolled project and its bytes match the upload. OpenAPI, JSON Schema, SQL definitions, Prisma, DBML, GraphQL, Protobuf, AsyncAPI and notebooks can follow. A source change refreshes the primary representation under the same address and preserves the maker, state and selection. Reads and index watches observe the new revision. A temporarily missing file leaves the last stored bytes available.

## Agent turns

Claude Code, Antigravity, Codex, OpenCode and Pi receive the same board instructions, ending with the current areas. Managed AGENTS.md preserves the person’s surrounding text. Default project instruction discovery suppresses duplicate prompt text. A new area updates an existing managed block. A session startup hook consumes pending context once.

“Agents and the board” is a per-project setting. Mention is the default and supplies the start text through project instruction files. Remind also offers one sentence at the first qualifying turn end in a person-started project session. A successful show or renewal consumes that opportunity. Native edit reports and paired shell tool events identify files whose bytes changed. The anchor sentence below has its own eligibility. Off removes the managed blocks, hook registrations and command allowances from the project. All four commands remain available.

Authenticated session hooks capture a checkout baseline at `PageBegin`, accept reported write paths and their working directory at `PageWrites`, and compare the files on `PageEnd`. A change to a file anchor or a named declaration can add one sentence naming the affected visible pages to the agent’s turn. Renewing a page in that turn suppresses its reminder. Changes elsewhere in a watched file still set its visible flag. After three acknowledged changes for the same anchor, further changes set the flag silently. Repeated ends do not repeat the reminder. In overlapping turns an ambiguous writer leaves only the flag.

## Terminal contract

A show input may be any readable file, including an absolute path outside the project. `align52 show - --as <name>` reads one input from stdin and uses the final component of the supplied name as its filename. Stored copies work without a project-relative source.

Bare `align52`, `align52 --help` and `align52 help` print these four lines. Each verb’s `--help` prints its own line.

```text
align52 show <file> [--in <area>] [--as <name>] [--title "…"] [--on <name>] [--describes <path[:symbol]>]… [--pieces a,b,c]
align52 built <name>
align52 read [<name>]
align52 still-true <name>
```

Successful replies go to stdout and exit zero. The following transcript uses a project containing `button.md` and `wave.bin`. The Markdown sections are Start button, Paper and Glass.

```console
$ align52 read
The board is empty.
$ align52 show button.md --in interface
Showed interface/start-button as a draft.
New area interface. Areas: interface.
$ align52 show button.md --in interface
Renewed interface/start-button as a draft. Use --as <another-name> to show a separate page.
$ align52 built interface/start-button
Built interface/start-button.
$ align52 built interface/start-button/paper
Built interface/start-button/paper.
$ align52 read
Areas: interface.
interface/start-button (truth)
$ align52 read interface/start-button
interface/start-button (truth) — Start button. Pieces: paper
"## Paper\nFold.\n"
$ align52 read interface/start-button/glass
interface/start-button/glass (idea bin) — Start button
"## Glass\nPour.\n"
$ align52 still-true interface/start-button
Marked the anchors of interface/start-button as seen.
```

For a session show without `--describes`, the core remembers the checkout at show. Building that draft in the same turn attaches surviving project files for which the agent reported a write and the bytes changed. Contested writes are excluded. When a named identifier uniquely resolves to a declaration in one of those files, the page also watches that symbol. The build reply lists the described paths in address order.

A new area adds the second show line with all existing area names. The index uses a comma-separated list of visible page addresses and states in address order. If any areas exist it prints the area list first, even if all their pages are binned. With no visible pages the page line is `The board is empty.`. A named read prints the title, visible piece names when present, then the JSON-quoted UTF-8 content on a single line. Reading an explicitly named binned page includes its piece names. Reading a named piece omits the pieces suffix. Binary content gives the filename, byte count and relative stored path on its second line. Its format is `File <filename> (<count> bytes). Open .align52/project/pages/files/<sha256>.`

The two content errors go to stderr and exit one. The closest three eligible names are ranked by edit distance, then alphabetically. Unreadable inputs suggest regular files in the input’s directory. Unknown addresses suggest visible pages and pieces. When there are no candidates, the last words are `Nearest: none yet.`

```console
$ align52 built interface/start-buton
align52: No page or piece named interface/start-buton. Use align52 read to choose a name. Nearest: interface/start-button, interface/start-button/paper.
$ align52 show buton.md
align52: Cannot read buton.md. Give a readable file path. Nearest: button.md, wave.bin.
```

Normal CLI usage, project selection, storage and transport errors apply independently. A new area, unknown form, unbuilt page, absent anchor, unresolved thread or address renewal needs no confirmation. The onboarding writer grants the four page commands to Claude Code, Codex and OpenCode using project-owned receipts. Antigravity and Pi retain their native approval flow.

## Wire contract for clients and renderers

The five calls in the following table accept authenticated device or session calls. Only devices can call `pages.give`, `pages.cell`, `pages.record` and `pages.take_back`. Only sessions can call `session.page_hook`. A device names an open folder project with `project_id`. A session can omit it and uses its terminal’s project. Board clients should check for the advertised capability before opening the pane. Types live in `core/proto/src/pages.rs`, with generated TypeScript in `core/proto/protocol.ts` and wire examples under `core/proto/samples/`. Optional fields accept null or omission.

| Call | Arguments | Successful reply |
| --- | --- | --- |
| `pages.list` | `{project_id?, since?, cursor?}` | `{version, areas, pages, next?}`. Each page is the complete metadata object above. The device sees all states. A session receives visible page and piece metadata and the area names |
| `pages.content` | `{project_id?, name, file?, offset, version?}` | `{name,title,state,form,file,version,pieces,bytes,next?}`. Start with offset zero. Omit file for the page’s primary representation. On a whole page, a manifest filename can select a companion. A selected or named piece applies its saved projection. Bytes are a JSON array of octets |
| `pages.upload` | `{name, offset, bytes}` | `null`. Offset zero starts or replaces a temporary upload on this connection. Further offsets must append contiguously. An empty file gets one empty chunk |
| `pages.edit` | `{project_id?, edit}` | The same success text the CLI prints. Show uses `{kind:"show",files,area?,name?,title?,threads,anchors,pieces,fresh_name?,source_path?}` with uploaded filenames in order. Other edits are `built`, `still_true`, `place`, `paper`, `remove_from_board`, `restore_page`, `delete_forever` and `place_area` |
| `pages.anchor_notes` | `{project_id?,name,version}` | Human-readable fallback notes for that page or piece. A stale version returns a conflict |

The `settings.project` reply can include `board_level` (`off`, `mention` or `remind`). When omitted, `agents_md: true` selects Mention and `false` selects Off. The `page_shell_begin` and `page_shell_end` variants of `session.page_hook` carry the same string in `call` to identify one shell invocation.

The window saves a note or sketch through `pages.edit` with `kind: "paper"`. It sends the staged single-file show as `show`, board coordinates as `place`, and null `original` and `version` for a new tile. For an existing personal note it sends the old qualified address and revision. One journal entry saves the draft and its position, including any rename and updates to incoming page and piece threads. A stale revision or an occupied explicit name leaves the saved pages intact.

The device can submit a single prompt line with `pages.give`. It names the project and session, supplies the text and passes the terminal’s bracketed paste mode. The service checks that the session still owns the terminal and returns success after the PTY writer accepts the text and Enter. Adopted sessions use the same foreground hold as a typed follow-up.

For a whole page, `remove_from_board`, `restore_page` and `delete_forever` edits require its qualified name, observed version and the person as caller. Removal of a personal draft returns the deletion record ID for take-back. Other removals bin the page. A binned page can return with its previous state and piece selection. A restored session draft keeps its author and gains the optional flag `kept_on_board`. This preserves the person’s choice when startup reconciles ended sessions. Showing a new revision starts its ordinary draft lifetime again. Permanent deletion accepts only a binned page and writes a receipt without an inverse. Both kinds of deletion remove incoming threads. Moving an area submits `place_area` with its name and a map of all current visible member addresses to their positions in one write.

Send upload chunks of 48 KiB. Byte positions use the protocol’s JSON-safe Offset type. Index batches target 256 KiB and keep each page intact. A single metadata object and each call must fit the transport’s 1 MiB control frame. Show consumes the staged files on the same connection. Closing the connection drops unfinished uploads. For reads, concatenate the returned chunks of up to 48 KiB. Send `next` as the following offset and echo the first content version on every subsequent call. A conflict means restart the read. The page revision is independent of the board version.

**Change delivery.** Fetch the first index without `since`. Follow each `next` cursor by passing it in `cursor` with no `since`. The cursor contains the index version and the last qualified address. A stale cursor returns a conflict. After the last page, issue `pages.list` with `since` set to the completed index version. That call remains outstanding until a different snapshot is available. Its reply is the change event. Repeat after each reply. Intermediate revisions may coalesce. A replacement list call on the same link releases its previous wait. Disconnect and project closure release outstanding subscriptions. Project file watching covers changes from another CLI and take-back. Waking this reader never holds up a show until the window responds.

## The frame

Open the **Project** tab in a folder workspace and open a board tile. The first representation is always a still. The host retrieves bytes through `pages.content`. HTML and SVG display permitted presentational elements. Pictures use embedded raster bytes. Registered forms use their still renderers. The fallback displays escaped UTF-8 source, replacing undecodable sequences for display. Storage and protocol reads preserve the original bytes.

The still lives in a script-disabled sandboxed iframe. Trusted code parses the page in a detached document, then reconstructs an allowlist of presentational elements and attributes. The still, thumbnail and live document use the workspace ground and text colour as defaults. Authored page colours take precedence. Navigation targets, event attributes, scripts, external image URLs, forms, nested browsing contexts and plugins do not survive that copy. The frame CSP denies network and file resources, with allowances for inline styling and self-contained raster data. The still is inert, pauses CSS animations and freezes raster images to a single frame.

**Run page** creates a fresh native child WebView at the live pane's bounds. A trusted shell contains an iframe with exactly `sandbox="allow-scripts"`. Its `srcdoc` is the prepared HTML or SVG. Author code gets normal browser layout, CSS, pointer and keyboard events, controls, canvas, timers, promises and animation frames. Compiled framework code can use those primitives. The shell gets no Tauri runtime, IPC handler, workspace protocols, core connection or workspace document. A page may address its parent with the ordinary cross-origin window handle. The parent is the private shell and supplies no command listener. A passive debug Review fixture can observe a test report from its own frame.

**Resources.** The workspace fetches bytes through `pages.content` for the open name and revision. A whole page may use a manifest filename or `./filename` for a script, stylesheet or raster image. Live preparation turns those bytes into data URLs. A module import map covers JavaScript companions (`.js`, `.mjs`, `.cjs` and explicitly referenced module scripts). Static and dynamic imports resolve among those files by their manifest names. The engine executes modules, including re-exports, and applies its usual module caching. A bundled React page can upload its compiled scripts and dependencies this way. Single-file JSX and TSX use the compiler described below. Manifest resolution is local to the shown revision. A live HTML or SVG piece sees only its projection. The URL loader has no route to the board or a sibling page.

**Isolation.** The sandbox gives the guest a fresh opaque origin and withholds same-origin access, navigation of the top window, popups, downloads and form submission. The guest policy sets `default-src`, `connect-src`, `worker-src`, `frame-src`, `object-src`, `base-uri` and `form-action` to `'none'`. Inline and data scripts and styles can run. Images and media may use data or blob URLs. Fonts may use data URLs. An application-supplied script runs before authored scripts to close peer transports and file-picker APIs. The child denies external navigations, new windows, file selection and drag-in. Local storage, session storage, cookies and the app's bridge are unavailable to page code. Inline styles and scripts have no filesystem base URL.

- **macOS.** In an opaque iframe inside the real workspace WKWebView, `self.origin` was `"null"` and `__TAURI_INTERNALS__` was undefined. WebKit still exposed `webkit.messageHandlers.ipc.postMessage` and accepted a harmless test string. The child uses a fresh WKWebViewConfiguration, nonpersistent website data, an empty allowed-network-host set and no registered IPC handler. Its UI delegate cancels file panels. If WebKit lacks the network-host gate, opening fails and the pane restores the still. The host sets WebKit's CPU-limit preference where available. [WebKit configuration interface](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/API/Cocoa/WKWebViewConfigurationPrivate.h)
- **Windows.** The child requests an InPrivate WebView2 controller in a separate page-view data directory. Before loading the shell, the host disables web messaging and host objects, intercepts file chooser dialogs, gates frame navigation and denies external resource requests for all request contexts and source kinds. Browser arguments also disable background networking and name resolution. The host requests the low memory target where supported. A required gate failing to install prevents the page from opening. Runtime behavior on native WebView2 still needs verification. [WebView2 settings](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2settings)

**Disposal and limits.** Return to still, a different open page or revision, closing the pane and destroying the workspace release the child. A new run starts from the saved bytes. The browser manages its event loop and memory. Engine preferences supply hints or limits where available. There is no fixed JavaScript heap quota or elapsed-time deadline. Linux currently offers the still and reports that it cannot open a closed live page if Run is requested.

**Text, tables and diagrams.** The dispatcher checks the complete suffix before generic extensions and content signatures. It also examines old `text` and `file` records. Heavy rendering engines load on opening their form. A diagram piece retains its complete source file, exact selector and service-assigned name. The renderer draws the complete layout and marks that selector. A projected Markdown heading uses its section bytes. The painter retains inert `data-piece` attributes so a person can select the saved address. Generated text stills allow native scrolling and make only overflowing regions tab stops. The pane checks again on resize. A renderer failure shows one diagnostic naming the file and available location, followed by its source.

**Adding a renderer.** Select the form in `ui/src/pages/display.ts::renderPage`, supply presentational markup for the still, then opt into execution in `ui/src/pages/pane.tsx` if needed. Prepare the guest document from that page's versioned bytes in `ui/src/pages/live.ts`. Put interactive code and its dependencies in that document or the uploaded manifest. Keep engine execution behind Run and retain the same child, source restrictions and disposal. Exercise new renderer behavior through the Pages pane. The `integration` lane checks Chromium and WebKit. `scripts/pages-ground-native.cjs` checks the actual uninstalled macOS debug Review host with the fixture sidecar and temporary project.

## Joined forms

The service recognizes specific suffixes before ordinary source. A TypeScript declaration and a SQL table definition open as outlines. Executable TypeScript and SQL queries open as cells. Older `file` and `text` classifications use the renderer registry where applicable. OpenAPI operations and schema tables store their exact selector and immutable file revision in `pieces[].source`. A normal read projects the selected operation, including path parameters and local components, or the selected table declaration. A definition renderer can request its source filename at the same address and version to obtain the complete saved definition and apply that selector. A notebook piece projects a one-cell notebook retaining notebook metadata and stored outputs.

The joined dispatcher returns still markup and its provenance. Only app-generated definition markup with a native field disclosure enables folding in the still. Authored HTML, notebook output and stored React previews use the inert path. The sandbox, presentational allowlist, script policy and frozen-image painter also apply to generated stills.

**Window execution.** The window gates run actions on `pages.cell`. The request carries `project_id`, address `name`, page `version`, optional zero-based displayed `cell` and a tagged `action`. Reading a page or its results starts no process.

| Action | Behavior |
| --- | --- |
| `read` | Return the active or saved output, or null |
| `run {database?}` | Run the exact saved cell in the project directory. SQLite takes an existing project-relative database path |
| `run_notebook {view}` | Start the opened notebook's kernel on its first click. Cells submitted from that view execute in order and share interpreter state |
| `close_notebook {view}` | Release that view's kernel. Close, return to still, switching pages and revision replacement dispose the view. Connection teardown releases its notebooks |
| `watch {run,after}` | Return the latest bounded output, waiting for a change when needed |
| `stop {run}` | Stop the identified job, including after a renewal |
| `save_preview {markup}` | Save up to 64 KiB of rendered React output for this revision's source |

Cell execution has a 30-second budget per running cell and a 64 KiB output limit. The project supplies its interpreters and Jupyter kernel. Output lives under `.align52/project/pages/output/` and survives reopening the same source. A run leaves page state, authorship, source files and record history intact. Notebook results include text, tables, pictures and errors through the kit's code-and-output piece.

Single-file JSX and TSX compile after the person presses Run preview. The bundled React runtime and the compiled module run inside the same disposable native child as HTML. For this form alone the shell accepts bounded display data from its own opaque iframe. The host reads that data from the private shell and delivers it only to the matching workspace run. Page code receives no command channel. A still uses the first current raster companion, then the saved rendered markup, then an empty preview. The native child is released when the live component unmounts.

Device and project Statistics share the kit strand, day/week keys, fixed readout and expandable detail rows. Their data comes from `usage.read`.

## Board mount

Mount `OpenedPage` from `ui/src/pages/pane.tsx` with the project ID, project display name, qualified address and current BoardPage. Supply `selected` and `onPoint(address)` to enable piece selection on the still. Run owns the native surface until the person returns to the still, closes it, or replaces its revision. The frame reads `described_files_changed` for its changed-files sign. Board tiles use the same metadata. The board rail, project-keyed editor and give controls are mounted by the project board.

## Project dev servers

The live service reads listener announcements from the project's running PTYs. It keeps the terminal ID, canonical HTTP(S) address and base path. Wildcard binds display as localhost. A TCP connection to the announced port checks liveness. Losing the listener or its terminal removes the entry. A saved fixed address is an explicit additional endpoint which can return after an outage. Detection covers loopback addresses with explicit ports. Each terminal keeps up to 32 simultaneous candidates and reads banner lines up to 4 KiB.

A service-backed `pages.list` reply can include `preview: {servers: [{address, terminal}], command}`. A configured endpoint can have a null terminal. The command is an argument vector available to the device. Changes participate in the index version, cursor checks and existing subscription. The preview lives on this machine. A session's unqualified `align52 read` prints one additional line listing its project's running addresses. Reading a folder offline returns the portable board.

The device stores `dev_command` and `preview_address` with the project's `settings.project` options. Empty strings clear overrides. Start dev server opens a visible terminal. Automatic selection tries the package's dev script, then its start script. Lockfiles select pnpm, Yarn or Bun, with npm as the default. Next come the web process from Procfile, Django's manage.py and bin/dev. A custom command runs through the platform shell in the project directory.

**Origin and storage.** Open preview loads the chosen address in a private native child. The browser compares the scheme, host and effective port on navigation. A path or query change stays in the child. External web links go to the system browser. WebKit also checks the final response after redirects. A page may request web assets and APIs under the browser's usual same-origin, CORS and mixed-content rules. This preserves project modules, third-party assets and the development server's hot-reload WebSocket. The child has its own website data store and receives no workspace bridge, file chooser, file navigation or download destination. Reload keeps the current private session. Closing the pane, switching projects or losing the server releases it. A stopped preview shows its last address until the person closes or reopens it.
