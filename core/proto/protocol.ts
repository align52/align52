// Generated from core/proto. Do not edit: run `BLESS=1 cargo test -p align52-proto`.

export const VERSION = 1;
export const MAX_FRAME = 1048576;
export const MAX_DATA_FRAME = 65536;
export const MAX_DATA = 65531;
export const MAX_CREDIT = 4194304;
export const MAX_PENDING_CALLS = 64;
export const MAX_STREAMS = 64;
export const MAX_TERMINAL_CLIENTS = 8;
export const MAX_TERMINAL_SIZE = 1000;
export const READ_HOLD = 2;
export const DECIDED_HOLD = 3;
export const PREVIEWS = 4;
// Bounds of what a call writes into a row; a call over one is `invalid`. MAX_TEXT: a thought's
// text. MAX_LINE: a question's prompt, a router's brief, a session's error, a project's name,
// color and folder, a device's name. Both count bytes of JSON: `new TextEncoder().encode(JSON.stringify(value)).length`.
// MAX_POINTS: the points of a thought's strokes, an empty stroke counting as one.
export const MAX_TEXT = 65536;
export const MAX_LINE = 8192;
export const MAX_POINTS = 2048;
/** The value of each preference while none is stored: deleting one restores it. */
export const PREF_DEFAULTS: { [K in PrefKey]: Extract<Pref, { id: K }>["value"] } = {"agent_board_permissions":true,"agent_commands":[],"agent_full_permissions":false,"agent_options":[],"capture_key":null,"hold":5,"keep_days":0,"keys":[],"motion_ambient":"breathing","own_agents":[],"question_key":null,"session_defaults":[],"session_rows":"two_lines","setup_hidden":false,"speech_by":null,"speech_languages":[],"talk_key":null,"terminal_bold_bright":true,"terminal_contrast":true,"terminal_font":"","terminal_line_height":100,"terminal_size":14,"text_size":"default","theme":"graphite","update_checks":true};
export type HostUpdateCalls = { 'host.update': { args: HostUpdateArgs; result: HostUpdate }; 'host.restart': { args: Record<string, never>; result: null } };
/** The keys of Align52's own window (core/proto/src/keys.rs): each command's key as the Mac has it, what it does after "for", whether the menu has it, and its key and words on each system. */
export const APP_KEYS: ({ id: string; key: string; name: string; menu: boolean } & { mac: Shortcut; windows: Shortcut; says: { mac: string; windows: string } })[] = [{"id":"new-task","key":"⌘N","mac":{"alt":false,"code":"KeyN","control":false,"meta":true,"shift":false},"menu":true,"name":"New session","says":{"mac":"⌘N","windows":"Ctrl+N"},"windows":{"alt":false,"code":"KeyN","control":true,"meta":false,"shift":false}},{"id":"new-terminal","key":"⌘T","mac":{"alt":false,"code":"KeyT","control":false,"meta":true,"shift":false},"menu":true,"name":"New terminal","says":{"mac":"⌘T","windows":"Ctrl+Shift+T"},"windows":{"alt":false,"code":"KeyT","control":true,"meta":false,"shift":true}},{"id":"open-workspace","key":"⌘O","mac":{"alt":false,"code":"KeyO","control":false,"meta":true,"shift":false},"menu":true,"name":"New project","says":{"mac":"⌘O","windows":"Ctrl+Shift+O"},"windows":{"alt":false,"code":"KeyO","control":true,"meta":false,"shift":true}},{"id":"pop-out","key":"⇧⌘N","mac":{"alt":false,"code":"KeyN","control":false,"meta":true,"shift":true},"menu":true,"name":"Open project in new window","says":{"mac":"⇧⌘N","windows":"Ctrl+Shift+M"},"windows":{"alt":false,"code":"KeyM","control":true,"meta":false,"shift":true}},{"id":"pop-tab","key":"⇧⌘T","mac":{"alt":false,"code":"KeyT","control":false,"meta":true,"shift":true},"menu":true,"name":"Move tab to new window","says":{"mac":"⇧⌘T","windows":"Ctrl+Shift+L"},"windows":{"alt":false,"code":"KeyL","control":true,"meta":false,"shift":true}},{"id":"close-tab","key":"⌘W","mac":{"alt":false,"code":"KeyW","control":false,"meta":true,"shift":false},"menu":true,"name":"Close tab","says":{"mac":"⌘W","windows":"Ctrl+Shift+W"},"windows":{"alt":false,"code":"KeyW","control":true,"meta":false,"shift":true}},{"id":"find","key":"⌘F","mac":{"alt":false,"code":"KeyF","control":false,"meta":true,"shift":false},"menu":true,"name":"Find in terminal","says":{"mac":"⌘F","windows":"Ctrl+Shift+F"},"windows":{"alt":false,"code":"KeyF","control":true,"meta":false,"shift":true}},{"id":"sidebar","key":"⌃⌘S","mac":{"alt":false,"code":"KeyS","control":true,"meta":true,"shift":false},"menu":true,"name":"Show or hide sidebar","says":{"mac":"⌃⌘S","windows":"Ctrl+Shift+S"},"windows":{"alt":false,"code":"KeyS","control":true,"meta":false,"shift":true}},{"id":"split-right","key":"⌘D","mac":{"alt":false,"code":"KeyD","control":false,"meta":true,"shift":false},"menu":true,"name":"Split right","says":{"mac":"⌘D","windows":"Ctrl+Shift+D"},"windows":{"alt":false,"code":"KeyD","control":true,"meta":false,"shift":true}},{"id":"split-down","key":"⇧⌘D","mac":{"alt":false,"code":"KeyD","control":false,"meta":true,"shift":true},"menu":true,"name":"Split down","says":{"mac":"⇧⌘D","windows":"Ctrl+Shift+E"},"windows":{"alt":false,"code":"KeyE","control":true,"meta":false,"shift":true}},{"id":"project-tab","key":"⌘U","mac":{"alt":false,"code":"KeyU","control":false,"meta":true,"shift":false},"menu":true,"name":"Switch between Project and terminal","says":{"mac":"⌘U","windows":"Ctrl+Shift+U"},"windows":{"alt":false,"code":"KeyU","control":true,"meta":false,"shift":true}},{"id":"open-beside","key":"⇧⌘U","mac":{"alt":false,"code":"KeyU","control":false,"meta":true,"shift":true},"menu":true,"name":"Open the plan beside the terminal","says":{"mac":"⇧⌘U","windows":"Ctrl+Shift+Y"},"windows":{"alt":false,"code":"KeyY","control":true,"meta":false,"shift":true}},{"id":"next-machine","key":"⌘J","mac":{"alt":false,"code":"KeyJ","control":false,"meta":true,"shift":false},"menu":true,"name":"Next machine","says":{"mac":"⌘J","windows":"Ctrl+Shift+J"},"windows":{"alt":false,"code":"KeyJ","control":true,"meta":false,"shift":true}},{"id":"previous-machine","key":"⇧⌘J","mac":{"alt":false,"code":"KeyJ","control":false,"meta":true,"shift":true},"menu":true,"name":"Previous machine","says":{"mac":"⇧⌘J","windows":"Ctrl+Shift+H"},"windows":{"alt":false,"code":"KeyH","control":true,"meta":false,"shift":true}},{"id":"preview","key":"⌘P","mac":{"alt":false,"code":"KeyP","control":false,"meta":true,"shift":false},"menu":true,"name":"Switch between terminal and preview","says":{"mac":"⌘P","windows":"Ctrl+Shift+P"},"windows":{"alt":false,"code":"KeyP","control":true,"meta":false,"shift":true}},{"id":"reload-preview","key":"⌘R","mac":{"alt":false,"code":"KeyR","control":false,"meta":true,"shift":false},"menu":true,"name":"Reload preview","says":{"mac":"⌘R","windows":"Ctrl+Shift+R"},"windows":{"alt":false,"code":"KeyR","control":true,"meta":false,"shift":true}},{"id":"bigger","key":"⌘=","mac":{"alt":false,"code":"Equal","control":false,"meta":true,"shift":false},"menu":true,"name":"Increase terminal text size","says":{"mac":"⌘=","windows":"Ctrl+="},"windows":{"alt":false,"code":"Equal","control":true,"meta":false,"shift":false}},{"id":"smaller","key":"⌘-","mac":{"alt":false,"code":"Minus","control":false,"meta":true,"shift":false},"menu":true,"name":"Decrease terminal text size","says":{"mac":"⌘-","windows":"Ctrl+-"},"windows":{"alt":false,"code":"Minus","control":true,"meta":false,"shift":false}},{"id":"reset","key":"⌘0","mac":{"alt":false,"code":"Digit0","control":false,"meta":true,"shift":false},"menu":true,"name":"Reset terminal text size","says":{"mac":"⌘0","windows":"Ctrl+0"},"windows":{"alt":false,"code":"Digit0","control":true,"meta":false,"shift":false}},{"id":"settings","key":"⌘,","mac":{"alt":false,"code":"Comma","control":false,"meta":true,"shift":false},"menu":true,"name":"Settings","says":{"mac":"⌘,","windows":"Ctrl+,"},"windows":{"alt":false,"code":"Comma","control":true,"meta":false,"shift":false}},{"id":"session","key":"⌘I","mac":{"alt":false,"code":"KeyI","control":false,"meta":true,"shift":false},"menu":true,"name":"Session details","says":{"mac":"⌘I","windows":"Ctrl+Shift+I"},"windows":{"alt":false,"code":"KeyI","control":true,"meta":false,"shift":true}},{"id":"section-general","key":"⌘1","mac":{"alt":false,"code":"Digit1","control":false,"meta":true,"shift":false},"menu":false,"name":"General in Settings","says":{"mac":"⌘1","windows":"Ctrl+1"},"windows":{"alt":false,"code":"Digit1","control":true,"meta":false,"shift":false}},{"id":"section-agents","key":"⌘2","mac":{"alt":false,"code":"Digit2","control":false,"meta":true,"shift":false},"menu":false,"name":"Agents in Settings","says":{"mac":"⌘2","windows":"Ctrl+2"},"windows":{"alt":false,"code":"Digit2","control":true,"meta":false,"shift":false}},{"id":"section-environments","key":"⌘3","mac":{"alt":false,"code":"Digit3","control":false,"meta":true,"shift":false},"menu":false,"name":"Environments in Settings","says":{"mac":"⌘3","windows":"Ctrl+3"},"windows":{"alt":false,"code":"Digit3","control":true,"meta":false,"shift":false}},{"id":"section-appearance","key":"⌘4","mac":{"alt":false,"code":"Digit4","control":false,"meta":true,"shift":false},"menu":false,"name":"Appearance in Settings","says":{"mac":"⌘4","windows":"Ctrl+4"},"windows":{"alt":false,"code":"Digit4","control":true,"meta":false,"shift":false}},{"id":"section-voice","key":"⌘5","mac":{"alt":false,"code":"Digit5","control":false,"meta":true,"shift":false},"menu":false,"name":"Voice in Settings","says":{"mac":"⌘5","windows":"Ctrl+5"},"windows":{"alt":false,"code":"Digit5","control":true,"meta":false,"shift":false}},{"id":"undo","key":"⌘Z","mac":{"alt":false,"code":"KeyZ","control":false,"meta":true,"shift":false},"menu":false,"name":"Undo","says":{"mac":"⌘Z","windows":"Ctrl+Z"},"windows":{"alt":false,"code":"KeyZ","control":true,"meta":false,"shift":false}},{"id":"copy","key":"⌘C","mac":{"alt":false,"code":"KeyC","control":false,"meta":true,"shift":false},"menu":false,"name":"Copy","says":{"mac":"⌘C","windows":"Ctrl+Shift+C"},"windows":{"alt":false,"code":"KeyC","control":true,"meta":false,"shift":true}},{"id":"paste","key":"⌘V","mac":{"alt":false,"code":"KeyV","control":false,"meta":true,"shift":false},"menu":false,"name":"Paste","says":{"mac":"⌘V","windows":"Ctrl+Shift+V"},"windows":{"alt":false,"code":"KeyV","control":true,"meta":false,"shift":true}},{"id":"stop","key":"⌘⌫","mac":{"alt":false,"code":"Backspace","control":false,"meta":true,"shift":false},"menu":false,"name":"Stop session","says":{"mac":"⌘⌫","windows":"Ctrl+Backspace"},"windows":{"alt":false,"code":"Backspace","control":true,"meta":false,"shift":false}},{"id":"end","key":"⌘↓","mac":{"alt":false,"code":"ArrowDown","control":false,"meta":true,"shift":false},"menu":false,"name":"Go to end of terminal","says":{"mac":"⌘↓","windows":"Ctrl+End"},"windows":{"alt":false,"code":"End","control":true,"meta":false,"shift":false}},{"id":"start-in-sandbox","key":"⇧⌘↩","mac":{"alt":false,"code":"Enter","control":false,"meta":true,"shift":true},"menu":false,"name":"Start in new sandbox","says":{"mac":"⇧⌘↩","windows":"Ctrl+Shift+↩"},"windows":{"alt":false,"code":"Enter","control":true,"meta":false,"shift":true}}];
/** The keys a text field keeps, which the key held to talk may not be. */
export const FIELD_KEYS: ({ name: string } & { mac: Shortcut; windows: Shortcut; says: { mac: string; windows: string } })[] = [{"mac":{"alt":false,"code":"KeyA","control":false,"meta":true,"shift":false},"name":"Select all","says":{"mac":"⌘A","windows":"Ctrl+A"},"windows":{"alt":false,"code":"KeyA","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"KeyX","control":false,"meta":true,"shift":false},"name":"Cut","says":{"mac":"⌘X","windows":"Ctrl+X"},"windows":{"alt":false,"code":"KeyX","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"KeyC","control":false,"meta":true,"shift":false},"name":"Copy","says":{"mac":"⌘C","windows":"Ctrl+C"},"windows":{"alt":false,"code":"KeyC","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"KeyV","control":false,"meta":true,"shift":false},"name":"Paste","says":{"mac":"⌘V","windows":"Ctrl+V"},"windows":{"alt":false,"code":"KeyV","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"KeyZ","control":false,"meta":true,"shift":false},"name":"Undo","says":{"mac":"⌘Z","windows":"Ctrl+Z"},"windows":{"alt":false,"code":"KeyZ","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"KeyZ","control":false,"meta":true,"shift":true},"name":"Redo","says":{"mac":"⇧⌘Z","windows":"Ctrl+Y"},"windows":{"alt":false,"code":"KeyY","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"ArrowLeft","control":false,"meta":true,"shift":false},"name":"the start of a line","says":{"mac":"⌘←","windows":"Ctrl+←"},"windows":{"alt":false,"code":"ArrowLeft","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"ArrowRight","control":false,"meta":true,"shift":false},"name":"the end of a line","says":{"mac":"⌘→","windows":"Ctrl+→"},"windows":{"alt":false,"code":"ArrowRight","control":true,"meta":false,"shift":false}},{"mac":{"alt":true,"code":"ArrowLeft","control":false,"meta":false,"shift":false},"name":"the word before","says":{"mac":"⌥←","windows":"Ctrl+Shift+←"},"windows":{"alt":false,"code":"ArrowLeft","control":true,"meta":false,"shift":true}},{"mac":{"alt":true,"code":"ArrowRight","control":false,"meta":false,"shift":false},"name":"the word after","says":{"mac":"⌥→","windows":"Ctrl+Shift+→"},"windows":{"alt":false,"code":"ArrowRight","control":true,"meta":false,"shift":true}},{"mac":{"alt":true,"code":"Backspace","control":false,"meta":false,"shift":false},"name":"deleting a word","says":{"mac":"⌥⌫","windows":"Ctrl+Backspace"},"windows":{"alt":false,"code":"Backspace","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"ArrowUp","control":false,"meta":true,"shift":false},"name":"the start of the text","says":{"mac":"⌘↑","windows":"Ctrl+Home"},"windows":{"alt":false,"code":"Home","control":true,"meta":false,"shift":false}},{"mac":{"alt":false,"code":"ArrowDown","control":false,"meta":true,"shift":false},"name":"the end of the text","says":{"mac":"⌘↓","windows":"Ctrl+End"},"windows":{"alt":false,"code":"End","control":true,"meta":false,"shift":false}}];
/** The few keys Windows has its own way, both in a Mac's signs. */
export const WINDOWS_KEYS: Record<string, string> = {"⇧⌘D":"⌃⇧E","⇧⌘J":"⌃⇧H","⇧⌘N":"⌃⇧M","⇧⌘T":"⌃⇧L","⇧⌘U":"⌃⇧Y","⌘N":"⌃N","⌘Z":"⌃Z","⌘[":"⌥←","⌘↓":"⌃End"};

/**
 * Who may make a call (design §2): authorization is per call.
 */
export type Access = "anyone" | "device" | "session" | "either" | "ability";

/**
 * `look.add`: a folder the person keeps projects in, or an agent's
 * history (`agent`), as a look; read at once unless `on` is false
 * (the person said "Not now"). The reply names the look, an older one
 * when that folder or agent has one already, which is then switched as
 * `on` says.
 */
export type AddLook = { id: LookId, folder?: string | null, agent?: string | null, on?: boolean | null, };

/**
 * `project.add`. The reply is the id of the project that holds the folder,
 * which is an older one when the folder was already added.
 */
export type AddProject = { id: ProjectId, folder: string, name?: string | null,
/**
 * Make the folder first, inside a folder that is there: a new project
 * a model proposed and the person said yes to.
 */
create?: boolean, };

/**
 * `session.adopt`: an agent a person started by hand in a Align52 shell
 * becomes a session of that shell's terminal (design §4). The token names
 * the terminal; the reply is the new session. The session belongs to the
 * connection that adopted it and ends with it.
 */
export type Adopt = {
/**
 * The agent's name, as `align52 hook <agent>` takes it.
 */
agent: string,
/**
 * The folder the person started it in.
 */
cwd: string,
/**
 * The shim checked its shell's actual PATH, including user shell initialization.
 */
project_command_on_path?: boolean,
/**
 * The person passed their own start option on the board channel (or a
 * platform launcher constraint kept the shim from passing it), so the core
 * records the static board sentence for the session's start hook during
 * adoption.
 */
board_via_hook?: boolean, };

/**
 * Models and reasoning effort levels read live from an installed agent.
 * A model's own `efforts` win over the agent-wide `efforts`; when both are
 * empty, no effort is offered.
 */
export type AgentChoices = { models: Array<ModelChoice>, efforts: Array<string>, default_model: string | null, default_effort: string | null, read: Time, };

/**
 * How the person starts one of the core's agents (design §7): what they
 * would type in a terminal up to where the task goes. The words before the
 * agent's program are a program of theirs that runs it, the words after it
 * their own arguments, and Align52's arguments for a run follow. No shell
 * reads it.
 */
export type AgentCommand = {
/**
 * The agent, by the id `agents.detect` lists: one Align52 brings.
 */
agent: string,
/**
 * Its command line, apart by spaces, with quotes around a word that
 * has spaces: `caffeinate -i claude --model opus`.
 */
command: string, };

/**
 * One agent as found on this computer, and what its runs can do: a row of
 * the in-memory `agents` collection, and of the reply of `agents.detect`.
 */
export type AgentHealth = {
/**
 * Its id, as a capture and `align52 hook` name it.
 */
id: string,
/**
 * Its name, as every sentence about it says it.
 */
name: string,
/**
 * The program that starts it, as a person types it: what the person's
 * command for it names (the `agent_commands` preference). A core of
 * 2.0.0 names none, and takes no command of the person's.
 */
program?: string,
/**
 * Typing its program into a Align52 shell adopts the terminal as an agent session.
 */
shell_observer?: boolean,
/**
 * It runs on this system. One that does not yet is listed, and runs nothing.
 */
supported: boolean,
/**
 * The revision of the change that last put the row.
 */
rev: Rev,
/**
 * When its commands last said what follows; zero while they never have.
 */
checked: Time,
/**
 * The person added it (the `own_agents` preference): it can be changed
 * and removed.
 */
own: boolean,
/**
 * What a person should know of it that nothing else here says.
 */
note: string | null,
/**
 * Its own commands say whether it is signed in. One whose do not is
 * never shown as signed in or out: `signed_in` stays none.
 */
checks: boolean,
/**
 * What the person can let it do beyond its default (the
 * `agent_options` preference).
 */
options: Array<AgentOption>,
/**
 * Its program is on the PATH the core's terminals get; where the
 * person starts it their own way, the first word of their command is,
 * or names a file that may be run.
 */
installed: boolean,
/**
 * Why the person's command for it does not start it, as a sentence:
 * Align52 finds no program by its first word, this build refuses it, or
 * asked for the agent's version it did not start the agent.
 */
command_fails: string | null,
/**
 * As it reports its version.
 */
version: string | null,
/**
 * Whether it is signed in; none when it could not be told.
 */
signed_in: boolean | null,
/**
 * Whom it is signed in as, or how, as it says.
 */
identity: string | null,
/**
 * What follows is what its commands said at `checked` and not since:
 * this core has not run them yet and a core before it kept their answer,
 * or they could not say this time whether it is signed in.
 */
stale: boolean,
/**
 * Its tool said, asked to place a thought, that the person's plan or
 * key has reached its usage limit: it is not asked again before this
 * time (design §8). Kept for the next core.
 */
limited: Time | null,
/**
 * Its runs report through hooks; one that does not reports by exiting.
 */
events: boolean,
/**
 * A new run can continue an ended session's conversation.
 */
resume: boolean,
/**
 * Models and effort levels read live from the installed agent; none when
 * nothing could be read.
 */
choices?: AgentChoices,
/**
 * How it is updated here; none where Align52 does not update it: its
 * maker has no command for it that Align52 knows, the person starts it
 * with a command of their own, or this is a sandbox.
 */
update?: AgentUpdate, };

/**
 * An agent's limits.
 */
export type AgentLimits = { agent: string,
/**
 * The plan of the account, as the agent names it.
 */
plan: string | null,
/**
 * Whether the account has a subscription's limits at all; absent
 * while not known.
 */
limited: boolean | null, windows: Array<UsageLimit>,
/**
 * A reading is under way.
 */
reading: boolean,
/**
 * Claude Code's own reading of the week, as the provider's figures and
 * words; absent where the provider gave none.
 */
provider: ProviderReading | null,
/**
 * Whose limits these are, where the agent says who is signed in; absent while not known.
 */
account?: UsageAccount,
/**
 * The account this machine's agent is signed in to now. Only meaningful with `account`.
 */
current: boolean, };

/**
 * Something an agent does only when the person lets it: a switch in its
 * row, off until they turn it on.
 */
export type AgentOption = {
/**
 * Its name in the `agent_options` preference, after the agent's id and a dot.
 */
id: string,
/**
 * The switch's name.
 */
name: string,
/**
 * What turning it on allows, as a sentence for the person.
 */
allows: string, };

/**
 * How an agent is updated where it runs, and the update last asked for
 * there (`agents.update`).
 */
export type AgentUpdate = {
/**
 * Its maker's own command, as a person types it: `claude update`.
 */
command: string,
/**
 * Its running sessions are known to keep their program through an
 * update. Where they are not, it is not updated while one runs.
 */
keeps_sessions: boolean,
/**
 * The update that runs, or what became of the last one while the agent
 * is still the version it was.
 */
run?: UpdateRun, };

/**
 * The reply of `agents.detect`: the rows of the agents asked about, as
 * they are now, in the order the core lists its agents.
 */
export type Agents = { agents: Array<AgentHealth>, };

export type AnchorCheck = { project: string, project_id: ProjectId, epoch: number, checkout: string, anchors: Array<string>, };

export type AnchorSample = { anchor: string, file: string | null, symbol: string | null, };

export type AnchorWatch = { changed?: boolean | null, file?: string | null, located: boolean, acknowledgments: number, notified?: string | null, };

export type AnswerEdit = { "kind": "mark", piece: string, mark: string | null, } | { "kind": "remark", piece: string | null, text: string, } | { "kind": "attach_sketch", piece: string | null, file: string, } | { "kind": "remove_sketch", piece: string | null, };

export type AnswerMark = { word: string, meaning: AnswerMeaning, };

export type AnswerMeaning = "keep" | "drop" | "neutral";

export type AnswerSketch = { file: string, path: string, digest: string, };

export type AnswerSketchContent = { file: string, path: string, digest: string, bytes: Array<number>, next?: Offset | null, };

/**
 * A permission request or question an agent asks in its terminal.
 */
export type Ask = {
/**
 * The asker's key, kept per session and turn: reporting again with it
 * reaches the same question.
 */
request: string, prompt: string,
/**
 * What asks: `permission` for a permission request; without it, `agent`,
 * a question of the agent's own.
 */
source?: QuestionSource | null, };

/**
 * `session.sandbox`: an agent a person runs outside a sandbox asks Align52
 * to open one for its session's project, with its own agent
 * (`align52 sandbox`). The core only passes the request on: the workspace
 * window that shows the session asks the person, and starts the sandbox
 * as it does for them once they agree. A running sandbox is never changed.
 */
export type AskSandbox = {
/**
 * What this one sandbox may reach. Without it the project's setting
 * is used; the setting itself stays as it is either way.
 */
network?: SandboxNetwork, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 * Names one attempt to start a process, so a repeated call never starts it twice.
 */
export type AttemptId = string;

export type Auth = { device: DeviceId, key: Secret,
/**
 * Present when a local peer registers this device on first contact.
 */
register?: Register | null, } | { token: Secret, };

export type BinDisk = { entries: Array<BinEntryDisk>, file_count: number, total_bytes: number, };

export type BinEntryDisk = { address: string, files: Array<BinFile>, bytes: number, };

export type BinFile = { version: number, digest: string, bytes: number, shared: boolean, };

export type BinInfo = { by: PageMaker, reason?: string | null, at: Time, automatic?: boolean | null, };

export type Bind = { link: string, };

export type BoardActor = { "role": "session", session: SessionId, terminal: TerminalId, agent: string, } | { "role": "device" };

export type BoardApply = { origin_target: string, validation?: BoardValidation, project: string, epoch: number, request: string, member_project_id: ProjectId, actor: BoardActor, approval?: Array<number>, samples?: Array<AnchorSample>, checkout?: string, upload_group: string | null, name: string, args: unknown, };

export type BoardAsset = { path: string, digest: string, bytes: Offset, };

export type BoardForward = { project: string, epoch: number, request: string, member_project_id: ProjectId, actor: BoardActor, approval?: Array<number>, samples?: Array<AnchorSample>, checkout?: string, upload_group: string | null, name: string, args: unknown, };

export type BoardGive = { project: string, epoch: number, give: GivePage, };

export type BoardLevel = "off" | "mention" | "remind";

export type BoardNote = { id: string, text: string, maker: PageMaker, time: Time, version: string, place?: PagePlace | null, on?: string | null, binned?: BinInfo | null, };

export type BoardPage = { publication?: Publication | null, publish_folder?: string | null, run_reason?: string | null, runnable?: boolean | null, kept_on_board?: boolean | null, place?: PagePlace | null, generation?: string | null, followed_file?: string | null, anchor_watch?: Array<AnchorWatch> | null, area?: string | null, name: string, title: string, form: string, files: Array<PageFile>, maker: PageMaker, time: Time, version: string, state: PageState, selected?: string | null, pieces: Array<PagePiece>, threads: Array<string>, anchors: Array<PageAnchor>, described_files_changed: boolean, binned?: BinInfo | null, chosen_note?: string | null, rank?: Time | null, touched?: Time | null, answers?: PageAnswersSpec | null, };

export type BoardPending = { settle: boolean, project_id: ProjectId, project: string, epoch: number, discard: string | null, };

export type BoardReceipt = { "state": "applied", result: unknown, } | { "state": "queued", request: string, };

export type BoardResult = unknown;

export type BoardTidy = { free: Array<string>, due: { [key in string]?: Time }, };

export type BoardTransfer = { project: string, transfer: string, from: string, to: string, epoch: number, } & ({ "step": "freeze" } | { "step": "level" } | { "step": "set_level", level: BoardLevel, } | { "step": "manifest", after: string | null, } | { "step": "read", file: BoardAsset, offset: Offset, } | { "step": "write", file: BoardAsset, offset: Offset, bytes: Array<number>, } | { "step": "verify", digest: string, } | { "step": "install", digest: string, } | { "step": "publish" } | { "step": "release" });

export type BoardValidation = { version: string, readings: Array<CheckoutReading>, };

/**
 * A part of a plan to apply on an environment, and whether the person
 * marked that environment, on this computer, as used by other people.
 */
export type BringPlan = { plan: Plan, shared: boolean, };

/**
 * What a bring did there: what is now there as on this computer, what was
 * kept as the person has it, and what needs them.
 */
export type Brought = {
/**
 * The files of the plan that are there as on this computer.
 */
files: Array<string>,
/**
 * The plugins that are installed there.
 */
plugins: Array<string>,
/**
 * The MCP servers that are set up there.
 */
servers: Array<string>,
/**
 * What Align52 wrote this time: files, and `settings.json` keys as
 * `settings.json: <key>`.
 */
written: Array<string>,
/**
 * What was there or was removed there and is kept as the person has
 * it, the same way.
 */
kept: Array<string>,
/**
 * The servers set up this time that need their key on that machine.
 */
needs_key: Array<string>,
/**
 * What could not be done, each a sentence.
 */
failed: Array<string>,
/**
 * What was not brought, each a sentence (the plan's).
 */
left: Array<string>, };

/**
 * A call id, unique among the caller's pending calls.
 */
export type CallId = number;

/**
 * One choice of an ambiguous route, as its question shows it.
 */
export type Candidate = { label: string, to: Place,
/**
 * Why it is a choice, in a few words; empty when nothing says.
 */
why: string, };

/**
 * `thought.capture`. A project or session given here is the person's own
 * pick, which routes the thought without asking the router.
 */
export type Capture = { id: ThoughtId, text: string, strokes: Array<Array<[number, number]>>, source: Source, mode?: Mode | null, project_id?: ProjectId | null,
/**
 * A project Align52 knows that is not open, picked by the person: it
 * opens when the thought starts there, not before.
 */
card_id?: CardId | null, session_id?: SessionId | null,
/**
 * The agent a new run of the thought uses, by the id `agents.detect`
 * lists; without one, the last session’s agent, else the first agent
 * this core has. The agent named runs the thought or nobody does: one
 * its row of the `agents` collection says is not installed, or not
 * signed in, is refused as `failed` with that for a message, and one
 * no build has as `invalid`. A follow-up uses its session's agent,
 * whatever is named here.
 */
agent?: string | null,
/**
 * The model a new run asks its agent for; without one, the agent's own default.
 */
model?: string | null,
/**
 * The reasoning effort a new run asks its agent for; without one, the
 * agent's own default.
 */
effort?: string | null,
/**
 * The session the person was in when they captured, which the router
 * sends the thought on to unless its text names another project. Not
 * a pick: unlike `session_id`, the router still decides (design §8).
 */
current?: SessionId | null,
/**
 * The workspace in view when the thought was said in Align52's window
 * (the one its capture sheet was opened in). There, with `current`, the
 * names decide where they are sure, as before a model decided every
 * task (the chip says the session or the project); a model decides
 * where the chip says Auto, and is told the view. Not a pick either.
 */
view?: ProjectId | null,
/**
 * The chip says Auto in Align52's window (chosen, or nothing else
 * says a place): a model decides, also where the names are sure.
 */
auto?: boolean,
/**
 * The person pressed Return on the target they saw while writing (a
 * `route.preview` of exactly these words): the choice they took, from
 * 0, among those that preview gave. The model is not asked again; its
 * answer to the preview stands. Without it, or where the preview is not
 * there any more, the model is asked as for any task.
 */
taken?: number, };

/**
 * What Align52 knows of one folder that is, or holds a copy of, a
 * project (docs/projects-design.md): not a workspace, and no right to
 * read, show or open anything in it. A card becomes a workspace, a
 * `projects` row, when a thought starts there or the person opens it.
 */
export type Card = { id: CardId, rev: Rev,
/**
 * Canonical and unique among cards.
 */
folder: string,
/**
 * What it is called: the folder's name.
 */
name: string,
/**
 * Other names it goes by: the one its package file gives, when that
 * differs, and those the person gave it.
 */
names: Array<string>,
/**
 * Of `names`, those the person gave it: kept whatever a look finds.
 */
given: Array<string>,
/**
 * Names a look found that the person took away: not given it again.
 */
dropped: Array<string>,
/**
 * One line about it, from its README or its package file; empty when none says.
 */
about: string,
/**
 * The file the line is from.
 */
about_from: string | null,
/**
 * Why Align52 takes it for a project, strongest first.
 */
why: Array<Evidence>,
/**
 * The agents whose history names it, by id.
 */
agents: Array<string>,
/**
 * Which repository it is: `remote <host/path>` for one with a remote,
 * `root <commit>` by its first commit for one without; none for a
 * folder without Git. Copies of one repository share it.
 */
repo: string | null,
/**
 * The repository's first commit (`root <commit>`), for one with Git
 * whether or not it has a remote: a clone of a folder on this machine
 * has no remote of its own, and is a copy of the repository it was
 * made from by this.
 */
root: string | null,
/**
 * Another copy of the repository of that card, which is the project:
 * shown under it, never as a project of its own.
 */
copy_of: CardId | null,
/**
 * A folder inside that card's project where an agent was started.
 */
inside: CardId | null,
/**
 * The workspace of this folder, once it is one.
 */
project_id: ProjectId | null,
/**
 * When work last happened in it as far as Align52 knows: an agent's
 * history, or a thought of Align52's.
 */
used: Time | null,
/**
 * The looks that found it the last time each was read.
 */
looks: Array<LookId>,
/**
 * The person said it is not a project: never offered, never placed
 * into, and kept so that a look does not bring it back.
 */
hidden: boolean,
/**
 * The person chose this copy as the project.
 */
main: boolean,
/**
 * Its folder was there the last time Align52 looked.
 */
available: boolean,
/**
 * Where its agent works (design §7, "Isolation"), as the person chose
 * it in Settings: its workspace takes it when it is made, and follows
 * it whenever it is changed (`put cards`).
 */
isolate: Isolate, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 * What Align52 knows of one folder that is, or holds a copy of, a project.
 */
export type CardId = string;

/**
 * What the person corrects of a card; a missing field is left as it is.
 */
export type CardPatch = {
/**
 * The names the person gives it, beside its own.
 */
names?: Array<string> | null,
/**
 * Not a project: never offered, never placed into.
 */
hidden?: boolean | null,
/**
 * This copy is the project, not another of its copies.
 */
main?: boolean | null,
/**
 * Where its agent works: kept on the card, and given to its workspace
 * too, now or when it is made.
 */
isolate?: Isolate | null, };

export type CellAction = { "kind": "read" } | { "kind": "run_notebook", view: string, } | { "kind": "close_notebook", view: string, } | { "kind": "run", database: string | null, } | { "kind": "stop", run: string, } | { "kind": "watch", run: string, after: number, } | { "kind": "save_preview", markup: string, };

export type CellOutput = { run: string, sequence: number, state: CellState, text: string, message?: string | null, database?: string | null, };

export type CellState = "running" | "finished" | "failed" | "stopped" | "timed_out" | "output_limit";

/**
 * One committed transaction, or one chunk of a snapshot.
 *
 * A snapshot arrives before the reply to `sub` as frames marked `snap`, of
 * at most 256 KiB of JSON each. A transaction too large for one frame is cut
 * the same way, without `snap`: several frames in a row with the same `rev`
 * and nothing between them, each holding whole rows, a set's rows before its
 * deletions (so a collection may appear in more than one set). Every frame
 * of a snapshot or a transaction but the last is marked `more`, so a client
 * applies a transaction whole once its last frame has arrived.
 */
export type Change = { rev: Rev, snap?: boolean, more?: boolean, sets: Array<Set>, };

/**
 * One file of a worktree's changes. A binary file counts no lines.
 */
export type ChangedFile = { path: string, change: FileChange, insertions: number | null, deletions: number | null, };

export type Changes = "none" | "pending" | "kept" | "discarded";

export type CheckoutReading = { member: Member, samples: Array<AnchorSample>, };

export type Close = { s: StreamId, why?: CloseWhy | null, };

/**
 * `project.close`: no terminal starts in the project until `project.add`
 * names its folder again. With `stop`, its running terminals are stopped in
 * the same step, as `terminal.stop` does; without, they keep running.
 */
export type CloseProject = { id: ProjectId, stop: boolean, };

export type CloseWhy = "done" | "overflow" | "gone" | "denied";

export type Code = "unknown" | "invalid" | "denied" | "conflict" | "gone" | "kept_copy_remains" | "not_built" | "kept_checkout_changed" | "kept_other_branch" | "copy_in_use" | "busy" | "failed";

export type Collection = "thoughts" | "projects" | "sessions" | "terminals" | "questions" | "results" | "layouts" | "prefs" | "devices" | "previews" | "looks" | "cards" | "glance" | "agents" | "dictations";

/**
 * A kind 0 frame. Unknown fields are ignored, so a newer peer may add fields
 * without bumping the version.
 */
export type Control = { "t": "hello" } & Hello | { "t": "welcome" } & Welcome | { "t": "refuse" } & Refuse | { "t": "call" } & Request | { "t": "reply" } & Reply | { "t": "change" } & Change | { "t": "credit" } & Credit | { "t": "mark" } & Mark | { "t": "close" } & Close;

/**
 * A UUID v7 in text, minted by whoever creates the record.
 * The core itself, named in `welcome` so a client can hold records from several cores.
 */
export type CoreId = string;

/**
 * The result of `core.status`.
 */
export type CoreStatus = { build: string, v: Versions,
/**
 * Live terminals, which retiring now would end.
 */
terminals: number,
/**
 * Opaque identity of the live terminals that an immediate restart would end.
 */
terminal_set?: string, };

export type CreateFolder = { path: string, name: string, };

/**
 * Grants `n` more bytes on stream `s`.
 */
export type Credit = { s: StreamId, n: number, };

/**
 * Where a model put a thought, the brief it wrote for that place, and the
 * agent the person chose for the thought (none: the usual one).
 */
export type Decided = { to: Place, brief: string | null, agent: string | null, };

/**
 * What starts an MCP server, as `claude mcp add-json` takes it, without
 * its variables and headers.
 */
export type Definition = {
/**
 * `stdio`, `http` or `sse`.
 */
type: string, command?: string, args?: Array<string>, url?: string, };

/**
 * `delete`: removes plain data, a preview, and a terminal that is not
 * running with its history and its previews, the only way history is
 * removed by hand; one a session refers to is `conflict`. Deleting a
 * preference restores its default.
 */
export type Delete = { "c": "prefs", id: PrefKey, } | { "c": "layouts", id: ProjectId, } | { "c": "thoughts", id: ThoughtId, } | { "c": "terminals", id: TerminalId, } | { "c": "previews", id: PreviewId, } | { "c": "cards", id: CardId, } | { "c": "looks", id: LookId, };

/**
 * `agents.detect`: whether each agent this core can run is installed on the
 * PATH its terminals get and signed in, as the agent itself says. Without
 * `agents`, every one. Each check runs the agent's own commands, each at
 * most 4 s. A core runs them only here and the first time in its life that
 * a thought is given to the agent, never as it starts: a client calls this
 * when the person looks at their agents, picks one, or asks to check again.
 * With `unchecked`, only the agents whose commands this core has not run
 * yet are checked, so the call may be made each time the person looks.
 */
export type DetectAgents = { agents?: Array<string> | null, unchecked: boolean, };

export type DevPreview = { servers: Array<DevServer>, command?: Array<string> | null, };

export type DevServer = { address: string, terminal?: TerminalId | null, };

export type Device = { id: DeviceId, rev: Rev, name: string, last_seen: Time | null, revoked: boolean, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type DeviceId = string;

/**
 * A dictation that is under way or has ended without becoming a thought
 * (design §8): its words are there to be placed in a field, or it failed.
 * Memory only: one that became its thought has no row.
 */
export type Dictation = { id: DictationId, rev: Rev, phase: DictationPhase,
/**
 * What was heard: the transcript so far while a recorder that
 * transcribes reports it, and the whole of it once it is `heard`, or
 * when it could not be captured.
 */
text: string,
/**
 * How loud the microphone is, 0 to 100, while recording.
 */
level: number, target: DictationTarget,
/**
 * Why it failed, in words the interface shows as they are.
 */
error: string | null, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type DictationId = string;

/**
 * `heard`: the words are in `text`, and the core does nothing with
 * them; the interface places them in its field.
 */
export type DictationPhase = "recording" | "transcribing" | "heard" | "failed";

/**
 * What a dictation becomes.
 */
export type DictationTarget = { "kind": "thought" } & Capture | { "kind": "text" };

/**
 * The reply of `thought.changes`: the files, and the stream of the diff
 * as `git diff` prints it, which ends once all of it is sent.
 */
export type Diff = { stream: Opened,
/**
 * The files changed, by path, as many as fit a reply.
 */
files: Array<ChangedFile>,
/**
 * Files changed that `files` leaves out.
 */
more: number,
/**
 * Bytes of the diff. The stream carries at most [`MAX_DIFF`] of them.
 */
size: number,
/**
 * The stream ends before the diff does.
 */
cut: boolean, };

export type EditPage = { project_id?: ProjectId | null, edit: PageEdit, };

export type EditPageAnswer = { project_id?: ProjectId | null, name: string, version: string, edit: AnswerEdit, };

/**
 * Arguments of a call that takes none: `{}`.
 */
export type Empty = Record<string, never>;

/**
 * How a file of text is encoded, in the words a page's `TextDecoder`
 * takes. UTF-16 only where the file says so with its first bytes.
 */
export type Encoding = "utf-8" | "utf-16le" | "utf-16be";

/**
 * The one error shape of every failed call.
 */
export type Error = { code: Code, message: string,
/**
 * Operating-system diagnostics for Details when the action has a shorter message.
 */
details?: string, };

/**
 * Why a folder is taken for a project, strongest first.
 */
export type Evidence = "opened" | "agent" | "git" | "package" | "signs";

export type FetchAnswerSketch = { project_id?: ProjectId | null, name: string, version: string, piece?: string | null, offset: Offset, };

export type FetchPage = { project_id?: ProjectId | null, name: string, file?: string | null, offset: Offset, version?: string | null, };

/**
 * `type`: a file became a link, or the reverse.
 */
export type FileChange = "added" | "modified" | "deleted" | "type";

/**
 * What a file is, by its first bytes and then by its name
 * (`file.read`): the formats a web view draws, text, and everything
 * else, which no preview shows.
 */
export type FileKind = "text" | "markdown" | "html" | "svg" | "png" | "jpeg" | "gif" | "webp" | "pdf" | "other";

/**
 * The reply of `file.read`.
 */
export type FileRead = {
/**
 * The file's bytes from its first, which ends once all of them are
 * sent, or at the cut. None when there is nothing to send: the file
 * still has the stamp `unless` named, or it is of the kind `other`.
 */
stream: Opened | null,
/**
 * Bytes in the file.
 */
size: number, kind: FileKind,
/**
 * For text of every kind (text, markdown, html, svg): how to decode it.
 */
encoding: Encoding | null,
/**
 * The stream ends before the file does: text of more than
 * [`MAX_FILE_TEXT`] bytes is cut there, between two characters.
 */
cut: boolean,
/**
 * Changes whenever the file does: its size and when it was last
 * written. To be handed back as `unless`.
 */
stamp: string, };

/**
 * `projects.find`: the projects a text names or points at, the likeliest
 * first: by name as written, as speech writes it, and by the line about
 * each. With no text, the most recently used.
 */
export type Find = { text: string,
/**
 * At most 8; 3 without.
 */
limit?: number | null,
/**
 * `text` is a whole thought: the places its own words name or
 * describe. Otherwise it is typed into a field to find a project: the
 * projects whose names it matches.
 */
thought: boolean, };

export type Finds = { found: Array<Found>, };

/**
 * What `dictation.finish` may turn a dictation into: only the words.
 */
export type FinishAs = "text";

/**
 * `dictation.finish`: the recording is over. With `as: "text"` a
 * dictation started for a new thought ends as words only, as one started
 * with the `text` target does: the person let go and wants to read or
 * edit before sending, so nothing is captured and the words are in its
 * row once it is `heard`. It counts until the thought is captured: also
 * in a second finish while the words are still on their way.
 */
export type FinishDictation = { id: DictationId, as?: FinishAs | null, };

/**
 * `fixture.clock`: from now on the core's clock reads `now` and moves only
 * when called again; every hold that has ended by then ends before the reply.
 */
export type FixtureClock = { now: Time, };

export type FixtureCommit = { project: ProjectId, time: Time,
/**
 * The agent its co-author line names.
 */
agent: string | null, files: Array<FixtureFile>, };

export type FixtureFile = { path: string,
/**
 * The part, in place of the code registry's.
 */
part: string | null, added: number | null, removed: number | null, };

/**
 * One launch: the terminal it started takes the session's id, and carries
 * the session token a real launch puts in the agent's environment.
 */
export type FixtureLaunch = { thought: ThoughtId, session: SessionId, prompt: string, token: Secret, };

/**
 * What the fixture launcher and host were asked, oldest first.
 */
export type FixtureLog = { launched: Array<FixtureLaunch>,
/**
 * The thoughts of the follow-ups handed to a running session.
 */
delivered: Array<ThoughtId>,
/**
 * Follow-ups that `pause` keeps untyped, one to an adopted session while
 * its shim holds the terminal for it.
 */
held: Array<ThoughtId>, killed: Array<TerminalId>, settled: Array<ThoughtId>,
/**
 * The questions the host would have been told about.
 */
notified: Array<QuestionId>,
/**
 * The thoughts it would have been told wait for the person's key.
 */
waited: Array<ThoughtId>, };

/**
 * `fixture.records`: writes rows only the state machine writes otherwise, so
 * records can be proven without it (design §13): the thoughts and projects
 * given are inserted or replaced and the questions, with their answers,
 * and results inserted, in one
 * transaction published like a `put`'s. Other collections are `invalid`.
 * Only a core built with its test fixtures answers it.
 */
export type FixtureRecords = { sets: Array<Set>, };

/**
 * `fixture.script`: selects the fixture router and launcher, which a core
 * built with its test fixtures has instead of the real ones (design §13), and
 * scripts them. Until it is called such a core has neither, like a release
 * build. The reply is everything they were asked since.
 */
export type FixtureScript = {
/**
 * What the router answers for every thought from now on.
 */
route: Route,
/**
 * The launcher refuses every launch, delivery and settle with this.
 */
refuse?: string | null,
/**
 * The launcher starts each run in a terminal the store refuses (one of a
 * project that does not exist), so recording the launch fails.
 */
unrecordable: boolean,
/**
 * A follow-up waits untyped, one to an adopted session held by its
 * shim, until a script without `pause` arrives.
 */
pause: boolean,
/**
 * Runs start for real: new captures name this agent, and the core's
 * launcher starts them in terminals. Without it the fixture launcher
 * only records what it is asked, as `refuse` and `unrecordable` say.
 */
agent?: string | null,
/**
 * An agent whose historical events a stand-in launcher is replaying.
 */
record_as?: string | null, };

/**
 * `fixture.stream`: a stream of known bytes with no terminal behind it, for
 * tests and measurement (design §13). Only a core built with its test
 * fixtures answers it. The reply is the stream.
 *
 * Both directions carry the fixture's bytes from offset 0: byte `i` is the
 * top byte of the 32-bit product `(i mod 65521) × 0x9E3779B1`. The core
 * closes the stream with `done` once it sent `send` bytes and took
 * `receive` bytes, or with `denied` at the first byte taken that differs.
 */
export type FixtureStream = {
/**
 * What the caller grants the core on this stream at once.
 */
credit: number,
/**
 * Bytes the core sends.
 */
send: Offset,
/**
 * Bytes the core takes. It never grants more than are still to come.
 */
receive: Offset,
/**
 * Most bytes the core puts in one data frame, and the credit it keeps
 * granted toward it; up to `MAX_CREDIT`.
 */
chunk: number,
/**
 * Offsets of the sent bytes where the core puts a plain mark, ascending.
 */
marks?: Array<Offset>, };

/**
 * `fixture.usage`: figures a page check gives the service instead of an
 * agent's files, git and the plan's record. Only a core built with its test
 * fixtures answers it.
 */
export type FixtureUsage = {
/**
 * Sessions with their turns, stored as a reading would.
 */
sessions: Array<UsageSession>, limits: Array<AgentLimits>, waits: Array<FixtureWait>, writes: Array<FixtureWrite>, commits: Array<FixtureCommit>,
/**
 * Live sessions given as they are.
 */
now: Array<UsageNow>, };

export type FixtureWait = { agent: string,
/**
 * The agent's own id of the session.
 */
session: string, start: Time, end: Time | null, source: WaitSource, };

/**
 * A record line of an agent's: when it wrote and where in the plan.
 */
export type FixtureWrite = { project: ProjectId, agent: string,
/**
 * The agent's own id of the session, as a line from a Align52 terminal
 * names it; absent as from an outside agent.
 */
session: string | null, time: Time,
/**
 * The entry's key; `part/<name>` is that part.
 */
place: string, };

export type FolderEntry = { name: string, path: string, };

export type FolderInfo = { settings: FolderSettings, branch: string | null,
/**
 * Unknown when there is no local upstream reference. Never fetch to fill these.
 */
ahead: number | null, behind: number | null, };

export type FolderOptions = { project_id: ProjectId, set?: FolderSettings | null, };

export type FolderPage = { path: string, entries: Array<FolderEntry>, next?: string | null, };

/**
 * Each folder keeps its own launch and preview choices.
 */
export type FolderSettings = { isolate: Isolate, dev_command?: string | null, preview_address?: string | null, };

/**
 * One project `projects.find` found.
 */
export type Found = {
/**
 * A workspace, or a project Align52 knows that is not open.
 */
to: Place, name: string,
/**
 * Its folder as a person reads it: `~/work/cuegrid`.
 */
folder: string,
/**
 * Why it is found, in a few words.
 */
why: string, };

/**
 * `session.full_permissions`: asks whether full permissions are enabled for
 * adopted agents, and communicates the adopting shim's final per-run board
 * channel choice (after probe and command-budget checks) in the same request.
 */
export type FullPermissions = {
/**
 * Final board-channel choice from the adopting shim: `Some(true)` means
 * the shim omitted the board CLI/env option and relies on the session
 * hook; `Some(false)` means the shim attached the board option on CLI/env;
 * `None` preserves what `session.adopt` recorded.
 */
board_via_hook?: boolean,
/**
 * For Claude Code when `board_via_hook == Some(true)`: whether the shim
 * passed `--plugin-dir`, so the hook names the skill rather than CLI help.
 */
plugin_loaded?: boolean, };

export type GivePage = { target?: string | null, page?: string | null, version?: string | null, project_id: ProjectId, session_id: SessionId, text: string, bracketed: boolean, };

/**
 * What a host shows with no page running. Memory only.
 */
export type Glance = { rev: Rev, working: number, needs_you: number,
/**
 * Done and not read yet.
 */
done: number,
/**
 * Failed and not read yet: stopped, refused, interrupted or ended
 * without an answer, and not yet seen (`thought.read`) or retried.
 */
failed: number,
/**
 * The oldest open question, which the waiting-terminal shortcut jumps to.
 */
question: QuestionId | null,
/**
 * `core.retire {when: idle}` was called: the core exits when its last terminal ends.
 */
retiring: boolean,
/**
 * When the usage figures (`usage.read`) last changed; zero before.
 */
usage: Time, };

export type Grant = { link: string, grant: string, usage: KeyUse, };

/**
 * `route.guess`: where a task being written would go by the core's ranking
 * alone, which asks and sends no one (the quiet target).
 */
export type Guess = { to: Place | null, };

export type Hello = { v: Versions, role: Role,
/**
 * Free text naming the program, for logs.
 */
client: string, auth?: Auth | null,
/**
 * The `host.*` calls a host answers.
 */
abilities?: Array<string>, };

/**
 * `route.hint`: where a capture would go, asked while it is typed (the
 * destination chip). The same match the router makes, with no effect.
 */
export type Hint = { text: string,
/**
 * As `thought.capture`'s `current`.
 */
current?: SessionId | null,
/**
 * As `thought.capture`'s `view`: said in Align52's window.
 */
view?: ProjectId | null, };

/**
 * `history`: finished thoughts older than `before`, newest first; with
 * `after`, first the questions and results of `before` after that id.
 */
export type History = { before?: ThoughtId | null, after?: string | null, limit: Limit, };

/**
 * Thoughts that left the live set, each with its questions and results,
 * cut where the rows stop fitting one snapshot chunk: a short page is not
 * the end, an empty one is.
 */
export type HistoryPage = { thoughts: Array<Thought>, questions: Array<Question>, results: Array<TurnResult>,
/**
 * Set when the page was cut among a thought's questions and results:
 * the id of the last it holds, in id order (nil for none). The next
 * page asks with it as `after` and that thought as `before`: the last
 * in `thoughts`, or the `before` this page was asked with.
 */
after?: string, };

/**
 * A question opened, or (`thought` in its place) a thought a model was
 * torn about waits for the person's key. `title` and `body` are the
 * words a system notification says; `session` is the session whose
 * terminal shows the question (a click brings the window there), none for
 * the router's question and a waiting thought, which Home shows.
 */
export type HostNotify = { question: QuestionId | null, thought: ThoughtId | null, title: string, body: string, session: SessionId | null,
/**
 * The thought waits no more: what was shown of it is taken back.
 */
withdrawn?: boolean,
/**
 * Said once as a host comes (the app started, or the core did), before
 * each one's own: every thought that waits for the person now. What
 * was shown of any other is taken back, also from an earlier run.
 */
waiting?: Array<ThoughtId>, };

export type HostUpdate = { "state": "off" } | { "state": "unknown" } | { "state": "looking" } | { "state": "current", version: string, } | { "state": "available", version: string, notes: string,
/**
 * Short first line of the release notes for the sidebar notice, when it fits on one line.
 */
headline?: string, } | { "state": "downloading", version: string, percent: number | null, } | { "state": "installing", version: string, } | { "state": "installed", version: string, } | { "state": "restarting", version: string, } | { "state": "restart_failed", operation: RestartOperation, version: string,
/**
 * Short failure label for the one-line sidebar failed row.
 */
kind?: string, why: string, details: string, } | { "state": "failed", operation: UpdateFailureOperation,
/**
 * Short failure label for the one-line sidebar failed row.
 */
kind?: string, details: string, why: string, version: string | null, };

export type HostUpdateArgs = { look?: boolean, now?: boolean, install?: boolean, };

/**
 * Who the core took the connection to be.
 */
export type Identity = "device" | "session" | "none";

/**
 * When a thought gets its own worktree; `busy` means when the project has
 * a session that is not idle or ended.
 */
export type Isolate = "busy" | "always" | "never";

/**
 * How a write to the plan was tied to the turn that made it.
 */
export type Joined = "session" | "time";

/**
 * A sandbox's usage, kept by this computer's core under the sandbox's real project once its container goes
 * (`usage.keep`). `source` names the sandbox: keeping it again replaces what was kept, so nothing counts twice.
 */
export type KeepUsage = { project: ProjectId, source: string, sessions: Array<UsageKept>, };

export type KeyStream = { link: string, input: string, credit: number, };

export type KeyUse = "speech_transcription";

/**
 * How a figure is known.
 */
export type Known = "measured" | "estimated" | "unknown";

/**
 * The ordinary command and a presence bit suffice on a remote environment.
 * Only an explicitly selected agent in a registered sandbox can receive a prefix.
 */
export type LaunchCommand = { agent: string, command: string, omitted: boolean, };

/**
 * A project's workspace layout; the tree is the UI's and opaque to the core.
 */
export type Layout = {
/**
 * The project's id.
 */
id: ProjectId, rev: Rev, tree: unknown, };

export type LayoutPatch = { tree: unknown, };

/**
 * A page size from 1 to 100, which bounds every history reply.
 */
export type Limit = number;

/**
 * The window a limit counts over.
 */
export type LimitKind = "five_hour" | "weekly" | "model" | "spend" | "other";

/**
 * Where a limit was read.
 */
export type LimitSource = "get_usage" | "status_line" | "rollout" | "status_payload";

/**
 * What the provider said of one window.
 */
export type LimitState = { "state": "used", percent: number, resets: Time | null, } | { "state": "absent" } | { "state": "unknown", why: string, };

/**
 * Where counted lines come from.
 */
export type LinesFrom = "commits";

export type ListFolders = { path?: string | null, cursor?: string | null, };

export type ListPages = { canvas?: boolean | null, project_id?: ProjectId | null, since?: string | null, cursor?: PageCursor | null, };

/**
 * The reply to `dictation.start`.
 */
export type Listening = {
/**
 * Where the samples go, 16 kHz, one channel, signed 16-bit
 * little-endian, when the core transcribes; none: the caller
 * transcribes and reports with `dictation.report`.
 */
stream: Opened | null,
/**
 * The longest a recording lasts.
 */
seconds: number, };

/**
 * One place Align52 looks for projects (docs/projects-design.md): an
 * agent's history, or a folder the person keeps projects in.
 */
export type Look = { id: LookId, rev: Rev, kind: LookKind,
/**
 * Of an agent's history: the agent, by its id.
 */
agent: string | null,
/**
 * Of a folder to look in: the folder, canonical.
 */
folder: string | null,
/**
 * Read when Align52 looks. The person switches it; an agent's history
 * is off until they turn it on.
 */
on: boolean, state: LookState,
/**
 * The projects it found the last time it was read.
 */
found: number,
/**
 * When it was last read.
 */
looked: Time | null,
/**
 * What stopped it, in words: why it read nothing, or that it stopped
 * before it read all there is.
 */
note: string | null,
/**
 * What it reads as it was when it was last read: the modified times
 * of its folders, as one value; of a folder to look in, followed by
 * the folders it watches, one a line. When they are the same, nothing
 * new is there to find and it is not read again.
 */
stamp: string | null, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 * One place Align52 learns of projects from: an agent's history, or a folder to look in.
 */
export type LookId = string;

/**
 * What a look reads. Another kind (an account on a code host) is one
 * more word here and one more row of the core's table of kinds.
 */
export type LookKind = "agent" | "folder";

/**
 * What the person changes of a look.
 */
export type LookPatch = { on?: boolean | null, };

export type LookState = "new" | "ready" | "gone" | "many" | "failed" | "denied";

/**
 * `projects.look`: every look that is on, read again; what it found is
 * in the `looks` and `cards` records.
 */
export type Looked = {
/**
 * The projects Align52 knows now, copies not counted.
 */
projects: number,
/**
 * Milliseconds the looking took.
 */
ms: number, };

/**
 * The parent service owns every resource. The child service only runs work.
 */
export type ManagePlaceSandbox = { id: string, project_id: ProjectId, action: PlaceSandboxAction, };

/**
 * Something that happened at byte offset `at` of stream `s`.
 */
export type Mark = { s: StreamId, at: Offset, size?: Size | null,
/**
 * Replay is over; bytes from here on are live.
 */
live?: boolean,
/**
 * The reader fell out of the ring, or reconnected from an offset no
 * longer in it; a replay follows.
 */
gap?: boolean,
/**
 * With `gap`: the source offset of the byte after this mark, where the
 * replay starts. From here on stream offset `at + k` is source offset
 * `from + k`, as `Opened.from` says for stream offset 0.
 */
from?: Offset | null,
/**
 * Present once the process exited: its code, or null when it has none.
 */
exit?: number | null, };

export type Member = { target: string, project_id: ProjectId, checkout: string, };

export type Mode = "ask" | "nudge" | "note";

/**
 * One model offered by an agent, with its own effort levels when they vary
 * by model.
 */
export type ModelChoice = { id: string, label: string, efforts: Array<string>,
/**
 * True when the agent places this model under a secondary "More models"
 * section (such as Claude Code's `overflow` catalog section).
 */
more?: boolean, };

export type MotionAmbient = "off" | "still" | "breathing";

/**
 * The editable fields of a note; a missing one is left as it is.
 */
export type NotePatch = { text?: string | null, strokes?: Array<Array<[number, number]>> | null, };

/**
 * Where a live session stands.
 */
export type NowState = "starting" | "working" | "waiting" | "prompt";

/**
 * `projects.offer`: what Align52 can look at, found by `stat` alone,
 * with nothing inside read: the agents whose history is on this machine
 * and the folders a person may keep projects in.
 */
export type Offer = { agents: Array<OfferedAgent>, places: Array<OfferedPlace>, };

export type OfferedAgent = {
/**
 * By the id `agents.detect` lists.
 */
agent: string, name: string, };

export type OfferedPlace = {
/**
 * Canonical.
 */
folder: string,
/**
 * The projects Align52 knows directly in it: a folder derived from
 * them has some; one of the usual names (`~/projects`) may have none.
 */
projects: number, };

/**
 * A byte position in a stream since it opened.
 */
export type Offset = number;

export type OpenFolder = { path: string, };

/**
 * `remote.page`: a program in a session on an environment asked for a
 * browser. The address goes to the laptop, which alone decides whether it
 * opens (`host/src/targets/pages.rs`). It carries one-time values, so it is
 * never printed: not in a log, and not by `Debug`.
 */
export type OpenPage = { address: string,
/**
 * The program that asked, as the stand-in opener found it. Only shown.
 */
program?: string | null, };

/**
 * `preview.open`: shows a file, or a web address of this machine, beside
 * a terminal. The same target beside the same terminal again is the
 * preview it already has.
 */
export type OpenPreview = {
/**
 * The terminal it is shown beside. A device names it; an agent's is
 * the terminal of its token, and it may name no other.
 */
terminal?: TerminalId | null,
/**
 * A path, whole, from `cwd` or from the home folder with `~/`; or a
 * web address.
 */
target: string,
/**
 * The folder a path that is not whole is taken from; without it, the
 * folder the terminal started in.
 */
cwd?: string | null, };

/**
 * `terminal.open`: attaches to terminal `id` and replies with a stream of
 * its output, which also carries input to it. With `start`, a terminal no
 * record has yet is started first; the same id with the same `start`
 * attaches, with another is `conflict`. Without `start`, an id no record
 * has is `gone`. A terminal is never started twice: one that exited or was
 * lost is replayed from its history (design §3, §9).
 *
 * The stream starts at `from` while that offset is still in the
 * terminal's ring; otherwise with a `gap` mark and a replay from the ring's
 * start, and at the ring's start when `from` is left out. The reply's
 * `from` says where it started. Then come a size mark with the size in
 * effect there, the bytes, a size mark at each later resize, a `live` mark
 * where the ring ended at the time of opening, an `exit` mark after the
 * last byte, and the close, `done`. `cols` and `rows` resize a running
 * terminal: the last caller wins. Input is accepted while the process runs,
 * from at most `MAX_TERMINAL_CLIENTS` clients attached at once: one more
 * open of a running terminal is `conflict` until one closes its stream.
 */
export type OpenTerminal = { id: TerminalId, start?: StartTerminal | null, cols: number, rows: number,
/**
 * The terminal offset the caller has everything before.
 */
from?: Offset | null,
/**
 * What the caller grants the core on this stream at once.
 */
credit: number, };

/**
 * The reply of a call that opens a stream; that call's args carry the
 * credit the caller grants toward it.
 */
export type Opened = { s: StreamId,
/**
 * Bytes the core lets the caller send on this stream.
 */
credit: number,
/**
 * For a source with offsets of its own, a terminal's output: the offset
 * in that source of the stream's first byte. Stream offsets (a mark's
 * `at`) count from 0 on every stream; source offsets are what a
 * reconnect names.
 */
from?: Offset | null, };

/**
 * An agent the person added (design §7): any program that takes what it is
 * told as an argument, does the work and exits. Align52 hears nothing of
 * it but its end.
 */
export type OwnAgent = {
/**
 * `own-` and 1 to 16 lower-case letters and digits, made where it is
 * added and never changed: thoughts and sessions keep it.
 */
id: string,
/**
 * As the person calls it, 1 to 40 characters.
 */
name: string,
/**
 * Its command line: the program, then its arguments, apart by spaces,
 * with quotes around one that has spaces; `{prompt}` in an argument
 * is what the run is told. No shell reads it.
 */
command: string,
/**
 * The person removed it: it runs nothing and is not listed, and is
 * kept so that what it ran still says who ran it, and so that it can
 * be added back as it was.
 */
removed?: boolean, };

export type PageAnchor = { target?: string | null, project_id?: ProjectId | null, checkout?: string | null, path: string, symbol?: string | null, fingerprint?: string | null, seen?: Time | null, };

export type PageAnchorNotes = { project_id?: ProjectId | null, name: string, version: string, };

export type PageAnswer = { name: string, page_version: string, version: string, marks: { [key in string]?: string }, remarks: { [key in string]?: string }, page_remark?: string | null, sketches: { [key in string]?: AnswerSketch }, page_sketch?: AnswerSketch | null, prompt: string, };

export type PageAnswersSpec = { parts: Array<string>, marks: Array<AnswerMark>, pick_one: Array<Array<string>>, };

export type PageCell = { project_id: ProjectId, name: string, version: string, cell?: number | null, action: CellAction, };

export type PageContent = { name: string, title: string, state: PageState, form: string, file: string, version: string, pieces: Array<string>, bytes: Array<number>, next?: Offset | null, };

export type PageCursor = { version: string, after: string, };

export type PageDelivery = { s: StreamId, lengths: Array<Offset>, };

export type PageEdit = { "kind": "show" } & ShowPage | { "kind": "paper", show: ShowPage, original: string | null, version: string | null, } | { "kind": "order", names: Array<string>, } | { "kind": "remove_from_board", name: string, version: string, } | { "kind": "restore_page", name: string, version: string, } | { "kind": "delete_forever", name: string, version: string, } | { "kind": "rename_area", area: string, name: string, versions: { [key in string]?: string }, } | { "kind": "bin_area", area: string, versions: { [key in string]?: string }, } | { "kind": "restore_piece", name: string, version: string, } | { "kind": "place_area", area: string, places: { [key in string]?: PagePlace }, } | { "kind": "chosen", name: string, text: string, } | { "kind": "built", name: string, } | { "kind": "still_true", name: string, } | { "kind": "bin", names: Array<string>, reason: string | null, } | { "kind": "empty_bin", versions: { [key in string]?: string }, } | { "kind": "save_note", id: string | null, version: string | null, text: string, place: PagePlace | null, on: string | null, } | { "kind": "note", target: string, text: string, } | { "kind": "place_note", id: string, place: PagePlace, on: string | null, } | { "kind": "bin_note", id: string, version: string, } | { "kind": "restore_note", id: string, version: string, } | { "kind": "delete_note", id: string, version: string, };

export type PageFile = { name: string, digest: string, };

/**
 * What an answering hook observed. The caller's token identifies the run and project.
 */
export type PageHook = { "kind": "page_begin" } | { "kind": "page_shell_begin", call: string, } | { "kind": "page_shell_end", call: string, } | { "kind": "page_writes", paths: Array<string>, cwd: string | null, } | { "kind": "page_end", quiet: boolean, } | { "kind": "start" };

export type PageHookAnswer = { context: string | null, };

export type PageIndex = { project?: string | null, epoch?: number | null, preview?: DevPreview | null, version: string, areas: Array<string>, pages: Array<BoardPage>, notes: Array<BoardNote>, next?: PageCursor | null, bin_disk?: BinDisk | null, tidy?: BoardTidy | null, };

export type PageMaker = { target?: string | null, agent: string, session?: SessionId | null, };

export type PagePiece = { name: string, label?: string | null, state: PageState, source?: PieceSource | null, binned?: BinInfo | null, };

export type PagePlace = { x: number, y: number, };

export type PagePublication = { project_id: ProjectId, action: PublicationAction, };

export type PageRunReceipt = { generation: string, record: boolean, };

export type PageState = "draft" | "chosen" | "truth" | "idea_bin";

export type PageTransfer = { credit: number, companions: Array<string>, };

/**
 * What placing a thought with an agent costs the person (design §8):
 * nothing more than they pay already, as a subscription's small model
 * is included in it (`plan`), or what their provider bills for each
 * use, as with a key, or where Align52 cannot know (`billed`).
 */
export type Pays = "plan" | "billed";

export type PendingEdit = { request: string, conflict: string | null, };

/**
 * Written only by the state machine.
 */
export type Phase = "captured" | "routed" | "working" | "done" | "failed";

export type PieceSource = { file: PageFile, form: string, selector?: string | null, };

/**
 * Where a thought goes: a new run in a project, or a follow-up to a session.
 */
export type Place = { "project": ProjectId } | { "session": SessionId } | { "card": CardId };

export type PlaceRuntime = { runtime: string | null,
/**
 * Whether that runtime answers: one that is installed may be stopped. Absent from an older
 * machine, and where nothing was asked of it.
 */
running: boolean | null,
/**
 * The version of a Git that is too old to review a sandbox made with it, empty on a machine
 * without Git: no sandbox starts there. Absent where Git will do, from an older machine, and
 * where nothing was asked.
 */
git?: string, container: string | null,
/**
 * The same summary or review the host supplies for a local sandbox.
 */
result: unknown, };

/**
 * Host-only request on a machine's authenticated link. With neither action, probe
 * the machine without creating a checkout or starting a container.
 */
export type PlaceSandbox = { start: StartPlaceSandbox | null, manage: ManagePlaceSandbox | null, };

export type PlaceSandboxAction = { "kind": "read" } | { "kind": "title", title: string, } | { "kind": "end", title: string | null, } | { "kind": "cancel_sign_in" } | { "kind": "diff", path: string | null, offset: number, } | { "kind": "settle", keep: boolean, };

/**
 * An agent that can place thoughts, as `route.terms` lists it.
 */
export type PlaceTool = {
/**
 * The agent, by the id `agents.detect` lists.
 */
agent: string,
/**
 * The model its tool is asked for.
 */
model: string,
/**
 * What a placing costs the person, as far as Align52 can tell.
 */
pays: Pays,
/**
 * About how long it takes to place a spoken thought, in milliseconds,
 * as measured; none where it was not.
 */
ms: number | null, };

/**
 * How a thought's place came about (design §5): who decided where it
 * goes, or that it waits for later. The last decision counts: a
 * thought kept for later that the person then sends somewhere is
 * `picked`.
 */
export type Placed = "picked" | "name" | "model" | "follow_up" | "answer" | "kept" | "kept_answer" | "kept_name" | "kept_model";

/**
 * What bringing the setup of this computer to an environment does there.
 */
export type Plan = {
/**
 * Files written into the agent's configuration folder.
 */
files: Array<Write>,
/**
 * Keys of `settings.json`, each merged by itself.
 */
settings: Record<string, unknown>,
/**
 * The agent's own commands, in order: marketplaces, plugins, servers.
 */
steps: Array<Step>,
/**
 * The servers set up without their keys, which the person enters on
 * that machine.
 */
needs_key: Array<string>,
/**
 * What is not brought, each as a sentence that says why.
 */
left: Array<string>, };

/**
 * One part of the plan that brings this computer's setup, and how many
 * parts it has. Each part is applied by itself.
 */
export type PlanPage = { plan: Plan, part: number, parts: number, };

/**
 * Which part of this computer's plan to read: the first is 0.
 */
export type PlanPart = { part: number, };

/**
 * “Home”: a missing agent reports no usage. A missing limit is unknown.
 * The unit and the reporting period belong to the agent's own plan.
 */
export type PlanUsage = { run?: RunUsage, agent: string, plan: string, unit: string, used: number, limit: number | null, resets: Time | null, };

/**
 * A preference row: `{id, value, rev}`, where the key fixes the value's type.
 */
export type Pref = { rev: Rev, } & ({ "id": "hold", "value": number } | { "id": "motion_ambient", "value": MotionAmbient } | { "id": "terminal_font", "value": string } | { "id": "terminal_size", "value": number } | { "id": "terminal_line_height", "value": number } | { "id": "speech_by", "value": SpeechBy | null } | { "id": "speech_languages", "value": Array<string> } | { "id": "keys", "value": Array<string> } | { "id": "capture_key", "value": Shortcut | null } | { "id": "talk_key", "value": Shortcut | null } | { "id": "question_key", "value": Shortcut | null } | { "id": "keep_days", "value": number } | { "id": "terminal_bold_bright", "value": boolean } | { "id": "terminal_contrast", "value": boolean } | { "id": "theme", "value": WindowTheme } | { "id": "text_size", "value": TextSize } | { "id": "session_rows", "value": SessionRows } | { "id": "session_defaults", "value": Array<SessionDefault> } | { "id": "agent_full_permissions", "value": boolean } | { "id": "agent_board_permissions", "value": boolean } | { "id": "agent_options", "value": Array<string> } | { "id": "own_agents", "value": Array<OwnAgent> } | { "id": "agent_commands", "value": Array<AgentCommand> } | { "id": "setup_hidden", "value": boolean } | { "id": "update_checks", "value": boolean });

export type PrefKey = "hold" | "motion_ambient" | "terminal_font" | "terminal_size" | "terminal_line_height" | "speech_by" | "speech_languages" | "keys" | "capture_key" | "talk_key" | "keep_days" | "terminal_bold_bright" | "terminal_contrast" | "theme" | "text_size" | "session_rows" | "session_defaults" | "agent_full_permissions" | "agent_board_permissions" | "agent_options" | "own_agents" | "setup_hidden" | "update_checks" | "question_key" | "agent_commands";

/**
 * A preference write: `{id, patch}`, where the key fixes the value's type.
 */
export type PrefPatch = { "id": "hold", "patch": number } | { "id": "motion_ambient", "patch": MotionAmbient } | { "id": "terminal_font", "patch": string } | { "id": "terminal_size", "patch": number } | { "id": "terminal_line_height", "patch": number } | { "id": "speech_by", "patch": SpeechBy | null } | { "id": "speech_languages", "patch": Array<string> } | { "id": "capture_key", "patch": Shortcut | null } | { "id": "talk_key", "patch": Shortcut | null } | { "id": "question_key", "patch": Shortcut | null } | { "id": "keep_days", "patch": number } | { "id": "terminal_bold_bright", "patch": boolean } | { "id": "terminal_contrast", "patch": boolean } | { "id": "theme", "patch": WindowTheme } | { "id": "text_size", "patch": TextSize } | { "id": "session_rows", "patch": SessionRows } | { "id": "session_defaults", "patch": Array<SessionDefault> } | { "id": "agent_full_permissions", "patch": boolean } | { "id": "agent_board_permissions", "patch": boolean } | { "id": "agent_options", "patch": Array<string> } | { "id": "own_agents", "patch": Array<OwnAgent> } | { "id": "setup_hidden", "patch": boolean } | { "id": "update_checks", "patch": boolean } | { "id": "agent_commands", "patch": Array<AgentCommand> };

/**
 * Something shown beside a terminal (design §9, "Previews"): a file, or a
 * web address of this machine. `preview.open` writes it, under the rules
 * of what may be shown, and `delete` closes it; it goes with its
 * terminal's record. Where it stands is the layout's.
 */
export type Preview = { id: PreviewId, rev: Rev,
/**
 * The terminal it is shown beside, a session's or a shell's.
 */
terminal_id: TerminalId, kind: PreviewKind,
/**
 * A file's whole path with every link followed, as `file.read` takes
 * it; or the web address, as it was given.
 */
target: string,
/**
 * The file's name, or the address's host and port.
 */
title: string,
/**
 * Who opened it: the person at a device, or the agent in the
 * terminal with `align52 preview`.
 */
by: PreviewBy, };

export type PreviewBy = "person" | "agent";

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type PreviewId = string;

export type PreviewKind = "file" | "web";

/**
 * `route.preview`: the model that places tasks is asked about the words
 * written so far, which starts nothing and makes no task. `task` is the id
 * the task will have; at most [`PREVIEWS`](crate::PREVIEWS) are sent for it, and
 * a newer one drops the answer of an older.
 */
export type PreviewWords = { task: ThoughtId, text: string,
/**
 * As `thought.capture`'s `current` and `view`: a preview is made for no
 * task said in Align52's window, so the core sends nothing for one.
 */
current?: SessionId | null, view?: ProjectId | null, };

/**
 * What a preview found: where the model puts the task, its first choice
 * first, or the places it is torn between; none where there is nothing to
 * show (nothing sent, the model had no answer, or it is for the person to say).
 */
export type Previewed = { choices: Array<Place>,
/**
 * The model was asked with exactly the words sent: the choices stand for
 * them, and Return may take one. False where a last word was held back
 * (it looked like the start of a key): they stand for fewer words.
 */
whole: boolean, };

export type Project = { id: ProjectId, rev: Rev, name: string,
/**
 * Canonical and unique among projects.
 */
folder: string, kind: ProjectKind, color: string, git: boolean, isolate: Isolate,
/**
 * Container images remembered for this project's sandboxes, most recently used first
 * (at most [`crate::MAX_SANDBOX_IMAGES`]).
 */
sandbox_images?: Array<string>, sandbox_network?: SandboxNetwork, open: boolean, available: boolean, };

export type ProjectBind = {
/**
 * Only the requests explicitly discarded while this runner was away.
 */
discard_waiting?: string[], project_id: ProjectId, owner_project_id: ProjectId, member_target: string, project: string, owner: string, epoch: number, members: Array<Member>, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type ProjectId = string;

export type ProjectKind = "folder" | "scratch";

/**
 * Align52's entries in one project's folder: `guide` (the guide files in `.align52/`), `instructions` (its block in
 * AGENTS.md or CLAUDE.md), `hooks` (page hooks) and `permissions` (board permissions).
 */
export type ProjectLeft = { folder: string, kinds: Array<string>, };

/**
 * No `set` reads the values. A write returns the values the core kept.
 */
export type ProjectOptions = { project_id: ProjectId, set?: ProjectSettings | null, };

/**
 * The editable fields of a project; a missing one is left as it is.
 */
export type ProjectPatch = { name?: string | null, color?: string | null, isolate?: Isolate | null, sandbox_images?: Array<string> | null, sandbox_network?: SandboxNetwork | null, };

/**
 * “Package 28. Record”. A stable place and its name at the time of the action.
 */
export type ProjectRecord = { target?: string,
/**
 * “Record”. Inverse data for an atomic write, absent on legacy or informational rows.
 */
blocks?: Array<RecordedBlock>, id: string, when: Time, who: string, tool: string, action: string, thing: string, place: string, decision: boolean, replaces: string | null,
/**
 * “Same page”: the session that wrote from a Align52 terminal, and that terminal. Absent for the person,
 * the helper, an outside agent and lines written before this field.
 */
session?: SessionId, terminal?: TerminalId, reason?: string, };

export type ProjectSettings = { dev_command?: string, preview_address?: string, agents_md: boolean, board_level?: BoardLevel, };

/**
 * Remove all named checkouts on one machine together, without touching their files.
 */
export type ProjectUnbind = { project: string, epoch: number, folders: Array<ProjectId>, check_only: boolean, };

/**
 * One project's figures over the period.
 */
export type ProjectUsage = { project: ProjectId,
/**
 * Every part of the plan in its order, then the parts no longer in it
 * that turns wrote to, then the turns that wrote to no part.
 */
parts: Array<UsagePart>, writes: WriteCoverage,
/**
 * Lines per part, source and session.
 */
lines: Array<UsageLines>,
/**
 * Whether the lines were read: unknown with the reason in
 * `lines_note` when the folder is no git checkout or git could not be
 * asked.
 */
lines_known: Known, lines_note: string | null,
/**
 * When git's numbers were last read.
 */
lines_read: Time | null,
/**
 * The sessions with turns in the period, the largest first.
 */
sessions: Array<UsageSpent>,
/**
 * Sessions left out of `sessions` to keep the answer small.
 */
more_sessions: number,
/**
 * The project has a code registry that maps at least one file or folder
 * to an element; false says no file of the project is mapped to a part,
 * whatever its commits changed.
 */
registry: boolean, };

export type ProviderAdvice = { key: string, percent: number | null,
/**
 * The provider's short title.
 */
title: string, detail: string | null, };

export type ProviderHabit = { key: string,
/**
 * The share of the use it drives, 0 to 100.
 */
percent: number | null, count: number | null, };

/**
 * The provider's reading of one period's use.
 */
export type ProviderHabits = { requests: number | null, sessions: number | null,
/**
 * Which habits drive the use (`subagent_heavy`, `long_context`,
 * `cron` for sessions active over many hours), by the provider's keys.
 */
habits: Array<ProviderHabit>,
/**
 * The provider's advice, each with its own short title.
 */
advice: Array<ProviderAdvice>,
/**
 * Which kinds of sub-agent, skill, plugin and tool server took what share.
 */
agents: Array<ProviderNamed>, skills: Array<ProviderNamed>, plugins: Array<ProviderNamed>, mcp_servers: Array<ProviderNamed>, };

/**
 * One model's own window measured against the weekly allowance.
 */
export type ProviderModelShare = {
/**
 * The model or group the window is scoped to, by the provider's name.
 */
name: string,
/**
 * What it has taken of the weekly allowance, 0 to 100.
 */
used_percent_of_weekly: number | null,
/**
 * What it may take of the weekly allowance, 0 to 100.
 */
allowance_percent_of_weekly: number | null, };

export type ProviderNamed = { name: string, percent: number | null, };

/**
 * What `get_usage` says of the week beyond its windows, read by field name;
 * every figure and word here is the provider's.
 */
export type ProviderReading = {
/**
 * When the provider said it.
 */
read: Time,
/**
 * When the weekly window the shares count in began.
 */
window_started: Time | null,
/**
 * `seven_day_breakdown.rows`: the share of the weekly window's use per
 * surface (Claude Code, chats, Cowork, other).
 */
surfaces: Array<ProviderShare>,
/**
 * `weekly_scoped_shares`: how much of the weekly allowance a model's
 * own window may take and has taken.
 */
models: Array<ProviderModelShare>,
/**
 * `behaviors.day`: today.
 */
day: ProviderHabits | null,
/**
 * `behaviors.week`: the last seven days.
 */
week: ProviderHabits | null, };

/**
 * One surface's part of the weekly window.
 */
export type ProviderShare = {
/**
 * The provider's key: `claude_code`, `chat`, `cowork`, `other`.
 */
key: string,
/**
 * The provider's own name of it.
 */
name: string | null,
/**
 * Its share of the window's use, 0 to 100.
 */
percent: number | null,
/**
 * Its use as a share of the weekly limit, 0 to 100.
 */
percent_of_limit: number | null, };

export type Publication = { path: string, publisher: string, version: string, digest: string, foreign: boolean, committed: boolean, };

export type PublicationAction = { "kind": "folder", set: string | null, } | { "kind": "publish", name: string, version: string, folder: string, upload: string, previous: string | null, } | { "kind": "withdraw", name: string, version: string, previous: string, };

/**
 * `put`: writes plain data. Fields the state machine owns cannot be named
 * here: a patch with a field it does not have is `invalid`.
 */
export type Put = {
/**
 * Refused with `conflict` unless the row is still at this revision.
 */
if_rev?: Rev | null, } & ({ "c": "prefs" } & PrefPatch | { "c": "layouts", id: ProjectId, patch: LayoutPatch, } | { "c": "projects", id: ProjectId, patch: ProjectPatch, } | { "c": "cards", id: CardId, patch: CardPatch, } | { "c": "looks", id: LookId, patch: LookPatch, } | { "c": "thoughts", id: ThoughtId, patch: NotePatch, });

/**
 * Everything except `state` and `answered` is written once.
 */
export type Question = { id: QuestionId, rev: Rev, thought_id: ThoughtId | null, session_id: SessionId | null, turn: number | null, source: QuestionSource, prompt: string, state: QuestionState,
/**
 * When the agent went on after this question was answered in its terminal.
 */
answered?: Time, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type QuestionId = string;

export type QuestionSource = "agent" | "permission";

export type QuestionState = "open" | "answered" | "withdrawn";

/**
 * `thought.changes`: the changes of a thought's worktree against the
 * commit it started from, committed on its branch or not. The reply lists
 * the files; the stream carries the diff, the whole or one file's.
 */
export type ReadChanges = { id: ThoughtId,
/**
 * What the caller grants the core on the stream at once.
 */
credit: number,
/**
 * One file's diff instead of the whole: a path the list names.
 */
path?: string | null, };

/**
 * `file.read`: the bytes of a file inside a folder the person opened in
 * Align52, or inside a copy Align52 made of one, as a stream.
 */
export type ReadFile = {
/**
 * The file's whole path. Links on the way to it are followed before
 * the rule is applied.
 */
path: string,
/**
 * What the caller grants the core on the stream at once.
 */
credit: number,
/**
 * The `stamp` of an earlier reply: when the file still has it, nothing
 * is read and the reply has no stream. How a preview asks whether its
 * file changed.
 */
unless?: string | null, };

export type ReadPageAnswer = { project_id?: ProjectId | null, name: string, version?: string | null, since?: string | null, };

export type ReadRecord = { project_id?: ProjectId | null, before?: string | null, decisions: boolean, };

/**
 * `session.sandbox_diff`: an agent on this computer reads its project's ended
 * sandboxes waiting for review, or one ended sandbox's changed files and
 * unified diff (`align52 sandbox diff [<name>]`). Reading never keeps or
 * discards.
 */
export type ReadSandboxDiff = {
/**
 * The sandbox's display name (for example `sandbox-a31c52`). When omitted,
 * lists this project's ended sandboxes waiting for review.
 */
name?: string,
/**
 * Bytes the caller grants the core on the diff stream at once.
 */
credit: number, };

/**
 * `usage.read`: everything a usage view draws.
 */
export type ReadUsage = {
/**
 * The day whose sessions to give, `YYYY-MM-DD` in `zone`; today when absent.
 */
day: string | null,
/**
 * The caller's offset from UTC in minutes, east positive.
 */
zone: number,
/**
 * Read the limits again now, where an agent allows it.
 */
refresh: boolean,
/**
 * Narrows `sessions` to this project and adds its view (`project`).
 */
project: ProjectId | null,
/**
 * The first and last day `days`, `projects`, `project` and (when `day` is
 * absent) `sessions` count, `YYYY-MM-DD` in `zone`, inclusive, within the
 * retained months; the seven days ending today when absent.
 */
from: string | null, to: string | null, };

/**
 * Why a thought failed.
 */
export type Reason = "launch" | "turn_failed" | "interrupted" | "exited" | "stopped";

export type RecordPage = { lines: Array<ProjectRecord>, next: string | null, };

/**
 * The previous Markdown block or pin JSON and its sibling position. A null
 * previous block means insertion. A null digest means the write removed it.
 */
export type RecordedBlock = { at: string, file: string, previous: string | null, previous_after: string | null, written_digest: string | null, };

/**
 * Arguments that name one record.
 */
export type Ref<I> = { id: I, };

export type Refuse = { why: RefuseWhy, };

export type RefuseWhy = "auth" | "revoked";

export type Register = { name: string, };

export type RemoteCapture = { capture: Capture, commands: Array<LaunchCommand>, };

export type RemoteTerminal = { terminal: OpenTerminal, commands: Array<LaunchCommand>, };

/**
 * What `remote.remove` found or did. `remove` lists what goes (or went, once applied); `keep` the worktrees with
 * work not kept elsewhere, which stay; `left` what stays because Align52 did not make it, it is a link, or removing
 * it failed. `terminals` counts the sessions that end (or ended).
 */
export type Removal = { applied: boolean, terminals: number, terminal_set?: string | null, remove: Array<string>, keep: Array<string>, left: Array<string>,
/**
 * What Align52 wrote into the person's projects here, which the removal leaves there, read before its records
 * of it go.
 */
projects: Array<ProjectLeft>,
/**
 * A record of what Align52 wrote into projects could not be read: what stays there is not all listed.
 */
projects_unlisted: boolean, };

/**
 * `remote.remove`: what removing Align52 from this environment takes away and what stays, and with `apply`, the
 * removal itself. `apply` ends the sessions first, and only when they are still `expected_terminal_set`.
 */
export type Remove = { apply: boolean, expected_terminal_set?: string | null, };

export type Reply = { id: CallId, } & ({ "ok": unknown } | { "err": Error });

/**
 * `dictation.report`, from a recorder that transcribes: while recording,
 * the transcript so far and the level; once finished, the transcript.
 */
export type ReportDictation = { id: DictationId, text?: string | null,
/**
 * 0 to 100.
 */
level?: number | null, };

/**
 * A `call` frame. The name stays text so that a name this side does not know
 * still gets a `reply` with `unknown` instead of ending the connection.
 */
export type Request = { id: CallId, name: string, args: object, };

/**
 * `terminal.resize`: one size per terminal, the last caller's. It reaches
 * the process and becomes a size mark at the offset where it happened.
 */
export type ResizeTerminal = { id: TerminalId, cols: number, rows: number, };

export type RestartOperation = "restart";

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type ResultId = string;

export type ResultKind = "answer" | "failure" | "changes";

/**
 * The arguments of `core.retire`.
 */
export type Retire = { when: When, expected_terminal_set?: string,
/**
 * Remember live terminals and reopen them on the next boot, resuming
 * agent sessions that carry a resume handle.
 */
relaunch?: boolean, };

/**
 * Orders committed changes within one run of the core.
 */
export type Rev = number;

/**
 * The revision a snapshot was taken at, or a write committed at.
 */
export type Revision = { rev: Rev, };

export type Role = "page" | "host" | "cli";

/**
 * Where a router sends a thought (design §8): the answer of `route.hint`,
 * and what `fixture.script` has the fixture router answer.
 */
export type Route = { "confidence": "clear", to: Place, brief: string, said: string | null, } | { "confidence": "ambiguous", prompt: string, candidates: Array<Candidate>, } | { "confidence": "unknown" };

/**
 * `route.terms`: what placing by a model sends and to whom (design §8),
 * retained for readers of the earlier protocol.
 */
export type RouteTerms = {
/**
 * The instructions the model gets with every thought, in full.
 */
instructions: string,
/**
 * What is sent with them, one line for each kind of field.
 */
sends: Array<string>,
/**
 * How much of each text is sent, in one sentence; a core of 2.0.0 says none.
 */
cuts?: string,
/**
 * The version of these terms, which an agreement names: one to an
 * older version covers nothing.
 */
terms: number,
/**
 * The agents whose tool can be asked, in the order Align52 proposes:
 * those that cost the person nothing more first, then the fastest.
 */
tools: Array<PlaceTool>, };

/**
 * How a thought found its destination and its brief (design §8).
 */
export type Routing = {
/**
 * Who was asked: an agent's id for the model behind its tool, or
 * `local` for the match on names.
 */
by: string,
/**
 * The model asked, when one was.
 */
model: string | null,
/**
 * Still being asked: the thought does not launch before the answer
 * or the end of its time limit.
 */
pending: boolean,
/**
 * Why the model was not asked or its answer not used, and the match
 * on names, or the person's words as they are, were.
 */
fallback: string | null,
/**
 * The person's words that justify a follow-up to a session.
 */
quote: string | null,
/**
 * A few words a model gave the work for a name: the name of the
 * session a new run of the thought starts.
 */
title: string | null,
/**
 * Why the match on names started it where it did when no name was
 * said for certain, in a few words: what only that project has
 * ("its name and “widgetpack”").
 */
lead: string | null,
/**
 * Milliseconds the answer took.
 */
ms: number | null,
/**
 * The other places a model was torn between, after the one the
 * thought went to, the likelier first: the decision line offers each
 * on a key of its own (design §8, "The decision").
 */
others: Array<Place>,
/**
 * What a model decided, kept while the person may place the thought
 * anew on the decision line: back where the model put it, it has the
 * model's brief and the agent it had; anywhere else, the person's own
 * words and the agent they chose for it.
 */
decided: Decided | null,
/**
 * A tool was found to no longer offer the model asked of it while this
 * thought was placed: the page asks for the terms again.
 */
lost?: boolean, };

/**
 * Rows put whole, and ids of rows that stopped being live.
 */
export type Rows<R, I> = { put?: Array<R>, del?: Array<I>, };

/**
 * `idle`: a shell with nothing running in it, waiting for a command;
 * `running`: a program, a job or an agent's session (`what`); `ended`:
 * its program exited; `unknown`: the system does not say.
 */
export type RunState = "idle" | "running" | "ended" | "unknown";

/**
 * “Settings › Agents”. A run can report its own usage figures.
 * “Vision and Build”. An identified token reading from a single worker session.
 */
export type RunUsage = { reading: string, tokens: number, };

/**
 * `terminal.runs`: what runs in a terminal, as the core sees it when asked,
 * which is when the person closes it; nothing watches it meanwhile.
 */
export type Runs = { state: RunState,
/**
 * What runs, by name, what has the terminal's foreground first: an
 * agent's live session by its agent's name, a program by its command
 * line, a job left in the background by its own.
 */
what: Array<string>,
/**
 * The live session of an agent in it, idle or not.
 */
session: SessionId | null, };

/**
 * A session's request for a sandbox, on its row in the one change that
 * says it (`Session::sandbox_ask`): in memory only, and gone from the row's
 * next change. Each has its own `id`, so a window answers it once.
 */
export type SandboxAsk = { id: string, network: SandboxNetwork, };

/**
 * What `session.sandbox` passed on: the project by its name, and what the
 * sandbox will reach.
 */
export type SandboxAsked = { project: string, network: SandboxNetwork, };

/**
 * The reply of `session.sandbox_diff`: either the list of ended sandboxes
 * waiting for review in this project, or one ended sandbox's review details
 * with the unified diff carried on a stream.
 */
export type SandboxDiffReply = { "kind": "list", sandboxes: Array<SandboxReviewItem>, } | { "kind": "diff", sandbox: SandboxReviewItem, oversized?: string, notices?: Array<SandboxReviewNotice>, files: Array<ChangedFile>,
/**
 * Files changed that `files` leaves out when the reply is bounded.
 */
more: number, stream: Opened,
/**
 * Bytes of the diff. The stream carries at most [`crate::MAX_DIFF`] of them.
 */
size: number,
/**
 * The stream ends before the diff does.
 */
cut: boolean, };

/**
 * Outbound network policy for a project's sandbox containers.
 */
export type SandboxNetwork = "none" | "providers" | "full";

/**
 * One ended sandbox waiting for review in a project.
 */
export type SandboxReviewItem = { name: string, image: string, network: SandboxNetwork, files: number, insertions: number, deletions: number, };

/**
 * One review notice flagged on a changed file (for example executable mode or Git settings).
 */
export type SandboxReviewNotice = { path: string, label: string, };

/**
 * 32 random bytes as 64 hex digits: a device key or a session token.
 */
export type Secret = string;

/**
 * `key.remove`: the server whose key goes.
 */
export type Server = { server: string, };

export type Session = { id: SessionId, rev: Rev, project_id: ProjectId, agent: string, terminal_id: TerminalId | null,
/**
 * Started by hand in a shell rather than launched by the core.
 */
adopted: boolean, state: SessionState,
/**
 * The thought of the current turn.
 */
thought_id: ThoughtId | null, turn: number,
/**
 * The agent's own handle for resuming.
 */
resume: string | null, name: string | null, named_at: Time | null, model: string | null, cwd: string, exit: number | null, error: string | null,
/**
 * Ended because the core stopped or restarted rather than the agent
 * exiting or the person closing its terminal.
 */
lost?: boolean,
/**
 * The last 40 activity lines, oldest first; kept in memory only.
 */
activity: Array<string>,
/**
 * Its agent asked for a sandbox (`session.sandbox`): on the row in the
 * one change that says so, never stored and not on the row again.
 */
sandbox_ask?: SandboxAsk, };

/**
 * Overrides for new sessions; omitted fields follow the installed agent.
 */
export type SessionDefault = { agent: string, model?: string, effort?: string, };

/**
 * `session.event`: what the session's agent reports, in the core's one vocabulary.
 */
export type SessionEvent = {
/**
 * The sender's own id for this event; the core ignores a repeat.
 */
id: string,
/**
 * The session's turn the event belongs to, when the sender knows it; a
 * turn start names the turn it begins. The core ignores an event for
 * another turn (design §5).
 */
turn?: number | null,
/**
 * Sent for one of the agent's sub-agents, whose events the core ignores.
 */
subagent?: boolean,
/**
 * The agent's own handle for continuing this conversation in a later
 * run, when its report carries one; the session keeps the latest.
 */
resume?: string | null, } & ({ "kind": "ready" } | { "kind": "turn_started", prompt?: string | null, } | { "kind": "activity", text: string, } | { "kind": "continued" } | { "kind": "turn_finished", answer?: string | null, } | { "kind": "turn_failed", error?: string | null, } | { "kind": "turn_interrupted" } | { "kind": "question", question: Ask, } | { "kind": "exited", code?: number | null, });

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type SessionId = string;

export type SessionRows = "two_lines" | "one_line";

/**
 * Written only by the state machine. A session with an open question
 * shows asking; that is read from its questions, not stored here.
 */
export type SessionState = "starting" | "idle" | "working" | "ended";

/**
 * The rows of one collection that one change touches.
 */
export type Set = { "c": "thoughts" } & Rows<Thought, ThoughtId> | { "c": "projects" } & Rows<Project, ProjectId> | { "c": "sessions" } & Rows<Session, SessionId> | { "c": "terminals" } & Rows<Terminal, TerminalId> | { "c": "questions" } & Rows<Question, QuestionId> | { "c": "results" } & Rows<TurnResult, ResultId> | { "c": "layouts" } & Rows<Layout, ProjectId> | { "c": "prefs" } & Rows<Pref, PrefKey> | { "c": "devices" } & Rows<Device, DeviceId> | { "c": "previews" } & Rows<Preview, PreviewId> | { "c": "looks" } & Rows<Look, LookId> | { "c": "cards" } & Rows<Card, CardId> | { "c": "glance", put: Array<Glance>, } | { "c": "agents" } & Rows<AgentHealth, string> | { "c": "dictations" } & Rows<Dictation, DictationId>;

/**
 * `key.set`: stores the key of a server in the system's credential
 * store. No call returns a key.
 */
export type SetKey = { server: string, key: string, };

/**
 * “Keeping work”. A person can discard a pending copy or reverse a kept result
 * once its session has ended. The attempt makes a repeat answer from its record.
 */
export type Settle = { id: ThoughtId, attempt: AttemptId, };

export type SharedOptions = { project_id: ProjectId, set?: SharedSettings | null, };

export type SharedSettings = { board_level: BoardLevel, sandbox_network: SandboxNetwork, };

/**
 * `shim.hold`, which the core calls on the shim of an adopted session before
 * it types a follow-up into the shell's terminal (design §7). With `hold` the
 * shim confirms its agent runs in the foreground and keeps the terminal
 * until a call without it, sent once the text is written; a shim whose agent
 * has ended answers `gone`. With `stop` the shim ends its agent, as
 * `thought.stop` stops a run, and never the shell it runs in.
 */
export type ShimHold = { hold: boolean, stop: boolean, };

/**
 * A key combination in a portable form: the modifiers held, and the key
 * by its place on the keyboard, the `code` of a keyboard event in a page
 * (`Space`, `KeyJ`, `F5`). Never a display string: each side writes it
 * out in its system's own words.
 */
export type Shortcut = { control: boolean,
/**
 * Option on a Mac.
 */
alt: boolean, shift: boolean,
/**
 * Command on a Mac, the Windows key elsewhere.
 */
meta: boolean, code: string, };

export type ShowPage = { run_reason?: string | null, fresh_name?: boolean | null, source_path?: string | null, files: Array<string>, area?: string | null, name?: string | null, title?: string | null, threads: Array<string>, anchors: Array<string>, pieces: Array<string>, answer?: Array<string> | null, marks?: Array<string> | null, pick_one?: Array<Array<string>> | null, };

/**
 * A terminal size: `[cols, rows]`.
 */
export type Size = [number, number];

export type Source = "typed" | "voice" | "terminal" | "generated" | "sheet";

/**
 * What the `speech_by` preference names: a server that speaks the
 * OpenAI transcription endpoint, and the model it is asked for.
 */
export type SpeechBy = {
/**
 * Where `/v1/audio/transcriptions` is added: `https://api.openai.com`.
 */
server: string, model: string, };

/**
 * `speech.terms`: what a speech service is sent (design §8), for the
 * person to read before they consent with the `speech_by` preference.
 */
export type SpeechTerms = {
/**
 * What is sent, one line for each thing.
 */
sent: Array<string>,
/**
 * What is added to the server's address: where it is sent.
 */
path: string,
/**
 * The longest recording, which is the most that is sent at once.
 */
seconds: number, };

/**
 * `thought.start`. The attempt is committed before anything is spawned, so
 * repeating this call never launches twice.
 */
export type Start = { id: ThoughtId, attempt: AttemptId, };

/**
 * `dictation.start` (design §8): the caller records, and is the only one
 * that may finish the dictation.
 */
export type StartDictation = { id: DictationId, target: DictationTarget,
/**
 * The caller can transcribe by itself when no speech service is set up.
 */
local: boolean, };

export type StartPlaceSandbox = { id: string, agent: string | null, project_id: ProjectId, source: ProjectId | null, image: string, network: SandboxNetwork, };

/**
 * What a new terminal runs.
 */
export type StartTerminal = {
/**
 * The open project whose folder it runs in; without one it runs in the
 * person's home folder and belongs to no project.
 */
project?: ProjectId | null,
/**
 * The program and its arguments, started directly with no shell around
 * it; empty starts the person's login shell.
 */
argv: Array<string>,
/**
 * By default the program's name.
 */
title?: string | null,
/**
 * The agent started in this terminal, if any.
 */
agent?: string | null, };

/**
 * The window remembers its last selection on this device. The core checks
 * that the folder is still open before the shell restores it.
 */
export type StartupProject = { last?: ProjectId | null, };

/**
 * Derived in the same transaction as the phase: `needs_you` while the
 * thought has any open question, otherwise its phase.
 */
export type Status = "needs_you" | "captured" | "routed" | "working" | "done" | "failed";

/**
 * One of Claude Code's own commands, run there as the person. The program
 * is always Claude Code's; a plan names only one of these three.
 */
export type Step = { "kind": "marketplace", name: string, source: string, } | { "kind": "plugin", id: string, } | { "kind": "server", name: string, definition: Definition, };

/**
 * A stream id, never reused on its connection.
 */
export type StreamId = number;

/**
 * One sub-agent's tokens in a session.
 */
export type SubAgentSpent = {
/**
 * The agent's own id of the sub-agent (its file or thread).
 */
id: string,
/**
 * The recorded task, or the agent's recorded name or kind.
 */
name: string | null,
/**
 * Models seen in its counted turns during this period.
 */
models: Array<string>, tokens: number, };

/**
 * `sub`: a second one replaces the first; an empty list ends it.
 */
export type Subscribe = { collections: Array<Collection>, };

export type TakeBackWrite = { project_id?: ProjectId | null, record: string, };

export type Terminal = {
/**
 * The agent started in this terminal, while it runs; cleared when the
 * terminal becomes a plain shell again.
 */
agent?: string, id: TerminalId, rev: Rev, project_id: ProjectId | null, kind: TerminalKind, title: string, cwd: string, argv: Array<string>, cols: number, rows: number, state: TerminalState, exit: number | null,
/**
 * Bytes of output, as of the row's last write: at start, at each
 * resize, and at exit, when it is final. A stream counts the rest.
 */
offset: Offset, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type TerminalId = string;

export type TerminalKind = "shell" | "agent" | "task";

export type TerminalState = "running" | "exited" | "lost";

export type TextSize = "small" | "default" | "large";

/**
 * The primary record. A note is a thought with mode `note`.
 */
export type Thought = { id: ThoughtId, rev: Rev, text: string, strokes: Array<Array<[number, number]>>, source: Source, mode: Mode, phase: Phase, status: Status, reason: Reason | null, live: boolean, project_id: ProjectId | null,
/**
 * The project Align52 knows and the person has not opened that the
 * thought goes to: it becomes a workspace, its `project_id`, when the
 * thought starts there, and stays named here, so what is said of the
 * thought can say it is new there. None in a row older than the field.
 */
card_id: CardId | null, session_id: SessionId | null, brief: string | null,
/**
 * How it found its destination and its brief; none when no router was
 * asked: a note, or a pick whose words go on as they are.
 */
route: Routing | null,
/**
 * How its place came about, written when it is placed or kept for
 * later; none until then, and in a row older than the field.
 */
placed: Placed | null, agent: string | null, model: string | null, effort?: string, workdir: Workdir | null, hold_until: Time | null, read: boolean, created: Time, updated: Time, };

/**
 * A UUID v7 in text, minted by whoever creates the record.
 */
export type ThoughtId = string;

/**
 * Milliseconds since the Unix epoch.
 */
export type Time = number;

/**
 * Token counters. A counter the agent does not record is absent.
 */
export type Tokens = {
/**
 * Input not read from a cache.
 */
input: number | null, output: number | null, cache_read: number | null, cache_write: number | null,
/**
 * The part of `output` the agent counts as reasoning.
 */
reasoning: number | null,
/**
 * Every token the agent counted: input, output and both caches, as
 * the agent itself totals them where it does.
 */
total: number, };

/**
 * A result of a turn.
 */
export type TurnResult = { id: ResultId, rev: Rev, thought_id: ThoughtId, session_id: SessionId | null, turn: number | null, kind: ResultKind, summary: string, };

/**
 * `session.turn_usage`: a session's turn ended, or its agent reported
 * limits. The service reads the session's files from where it stopped.
 */
export type TurnUsage = {
/**
 * The file the agent keeps the session in, as its hook names it.
 */
transcript: string | null,
/**
 * The agent's own id of the session, where its file is found by it.
 */
session: string | null,
/**
 * Limits the hook's payload carried.
 */
limits: Array<UsageLimit>, };

/**
 * One write to the plan in a turn.
 */
export type TurnWrite = { time: Time,
/**
 * The part of the entry written (`part/<name>`); absent for an entry of
 * the whole project and for one no longer in the plan.
 */
part: string | null, joined: Joined, };

/**
 * `agents.update`: runs the maker's own update command of one agent where
 * this core runs, and answers at once. What becomes of it is in the agent's
 * row (`AgentHealth.update`), whose version, models and efforts are read
 * again as the command ends. Asked while it runs, it changes nothing.
 */
export type UpdateAgent = { agent: string, };

export type UpdateFailureOperation = "check" | "download" | "install";

/**
 * An update of an agent that was asked for and has not made it another
 * version.
 */
export type UpdateRun = { state: UpdateState,
/**
 * The version it is and was before: with another one nothing is left to
 * say of the update.
 */
from: string | null,
/**
 * The line of the command that says why, as it printed it.
 */
why: string | null, };

export type UpdateState = "running" | "asks" | "failed" | "unchanged";

export type UploadPage = { project_id?: ProjectId | null, name: string, offset: Offset, bytes: Array<number>, };

/**
 * An account of an agent's, as the agent names who is signed in. The
 * limits list holds one entry per account of an agent; an entry without
 * one is the only one of its agent.
 */
export type UsageAccount = {
/**
 * Opaque and stable: the same on every machine for the same account;
 * never a secret and never made from one.
 */
key: string,
/**
 * What a person knows the account by: for Claude Code its email.
 */
name: string, };

export type UsageArea = { name: string | null, by_agent: Record<string, number>, added: number, removed: number, commits: number, };

/**
 * The tokens of one agent, model and project on one day.
 */
export type UsageDay = {
/**
 * `YYYY-MM-DD` in the zone asked for, by when each turn began.
 */
day: string, agent: string, model: string | null, project: ProjectId | null, tokens: Tokens,
/**
 * The part of `tokens` sub-agents used.
 */
sub_agents: Tokens, known: Known,
/**
 * API value at list prices in US dollars; absent where the model has no
 * price.
 */
value_usd?: number, };

/**
 * Every session a core has usage of (`usage.export`).
 */
export type UsageExport = { sessions: Array<UsageKept>, };

/**
 * Range totals used by the Statistics dashboard. Hours are indexed from local midnight
 * on the first day and supplied only for ranges of up to seven days.
 */
export type UsageInstrument = { hours: Record<string, number[]>, previous: number, earliest_month: string, areas: Array<UsageArea>, page_writes: number, lines_incomplete: boolean, };

/**
 * One session's usage as a core keeps it, with every turn under its own key: only numbers, ids, model names and
 * times, never what was said. A sandbox's core gives them up (`usage.export`) before its container goes, and this
 * computer's core keeps them under the sandbox's real project (`usage.keep`).
 */
export type UsageKept = { session: UsageSession, turns: Array<UsageKeptTurn>, };

export type UsageKeptTurn = { turn: string, usage: UsageTurn, };

/**
 * One window of an agent's limits, as last read.
 */
export type UsageLimit = { kind: LimitKind,
/**
 * The provider's own name of the window: a limit id, a model, a bucket.
 */
name: string, state: LimitState,
/**
 * When the provider said it.
 */
read: Time, source: LimitSource,
/**
 * Percentage points of the window's used share that this device's own use
 * does not explain; absent until two readings exist in the window.
 */
elsewhere?: number, };

/**
 * Lines added and removed, measured, by part and, where certain, by session.
 */
export type UsageLines = {
/**
 * The part the files belong to: through the project's code registry
 * for commits, the package's part for a worktree. Absent for files no
 * part holds.
 */
part: string | null, from: LinesFrom,
/**
 * The agent and its own id of the session the lines are attributed to:
 * for commits, only when a commit names one agent as its co-author and
 * one session of that agent in the project was in a turn at the commit's
 * time; for a worktree, its worker's session.
 */
agent: string | null, session: string | null, joined: Joined | null, added: number, removed: number,
/**
 * Files whose lines were counted; a binary file counts none.
 */
files: number,
/**
 * Commits counted; none for a worktree.
 */
commits: number, };

/**
 * One live session of Align52's.
 */
export type UsageNow = { session: SessionId, agent: string,
/**
 * The agent's own id of the session, once its hooks named it.
 */
agent_session: string | null, project: ProjectId, terminal: TerminalId | null, state: NowState,
/**
 * Since when it is in `state`: when its wait began, when the service saw
 * it start working, or when its last turn ended; absent where the
 * service did not see the change.
 */
since: Time | null,
/**
 * Its tokens with its sub-agents so far in this session.
 */
tokens: Tokens,
/**
 * When that turn ended.
 */
tokens_at: Time | null,
/**
 * Today's working spans of this session from its turns; `end` is absent
 * for the open turn.
 */
spans: Array<UsageSpan>,
/**
 * It runs as a worker in a pane of Align52's.
 */
worker: boolean, };

/**
 * One part's tokens and writes over the period. A turn's tokens, its
 * sub-agents' included, go to the parts it wrote to in the share of its
 * writes there; a turn that wrote to no part goes to the row without one.
 */
export type UsagePart = {
/**
 * `part/<name>`; absent for the turns that wrote to no part.
 */
part: string | null,
/**
 * Its name in the plan; absent for a part no longer in it.
 */
name: string | null, tokens: number,
/**
 * The part of `tokens` that is estimated: from turns that wrote to more
 * than one part, or sub-agents tied to a turn by time. The rest is
 * measured.
 */
estimated: number, writes: number, turns: number, };

/**
 * Days, `YYYY-MM-DD` in the zone asked for, inclusive.
 */
export type UsagePeriod = { from: string, to: string, };

/**
 * One session of an agent on this machine, with its sub-agents.
 */
export type UsageSession = { agent: string,
/**
 * The agent's own id of the session.
 */
session: string,
/**
 * The terminal of Align52's that ran it, when one did.
 */
terminal: TerminalId | null,
/**
 * The folder it worked in, when the agent records one.
 */
folder: string | null,
/**
 * The project of Align52's that holds `folder`.
 */
project: ProjectId | null, models: Array<string>, first: Time, last: Time, tokens: Tokens,
/**
 * The part of `tokens` its sub-agents used.
 */
sub_agents: Tokens,
/**
 * What the agent itself estimated the session cost, in US dollars:
 * its own estimate, never a bill. Absent where the agent records none.
 */
agent_cost_usd: number | null,
/**
 * API value at list prices in US dollars; absent where any counted model
 * has no price.
 */
value_usd?: number, known: Known,
/**
 * Why its figures can be short.
 */
note: string | null,
/**
 * Its records that should have named their counts and did not; they
 * are not in these figures.
 */
unread: number,
/**
 * When the service last read its files.
 */
read: Time,
/**
 * Its turns on the day asked for, newest last; empty in a stored row.
 */
turns: Array<UsageTurn>,
/**
 * Turns on that day left out of `turns` to keep the answer small.
 */
more_turns: number,
/**
 * Its waits on the person that overlap the day asked for, oldest first;
 * empty in a stored row.
 */
waits: Array<UsageWait>,
/**
 * It ran as a worker in a pane of Align52's. The service sets it from its
 * own terminals; only a fixture session's given value stands.
 */
worker: boolean, };

/**
 * One project's tokens over the period.
 */
export type UsageShare = {
/**
 * Absent for the sessions whose folder is in no project.
 */
project: ProjectId | null, tokens: Tokens,
/**
 * The part of `tokens` sub-agents used.
 */
sub_agents: Tokens, sessions: number, };

/**
 * How the service knows one agent's figures.
 */
export type UsageSource = { agent: string, tokens: Known,
/**
 * Its figures come per turn.
 */
turns: boolean, limits: Known,
/**
 * What a reader of its figures should know.
 */
note: string | null,
/**
 * Whether its figures name its sub-agents' tokens: unknown where it
 * reports none.
 */
sub_agents: Known,
/**
 * Its own count can run short of what it used, so a view says it beside
 * the figure.
 */
short: boolean, };

/**
 * One working span of a live session today.
 */
export type UsageSpan = { start: Time,
/**
 * Absent for the open turn.
 */
end: Time | null, };

/**
 * Where one session's tokens went over the period: its own thread and
 * each sub-agent.
 */
export type UsageSpent = { agent: string, session: string, terminal: TerminalId | null, worker: boolean, first: Time, last: Time,
/**
 * Its tokens in the period, sub-agents included.
 */
tokens: Tokens,
/**
 * The part of `tokens` its own thread used.
 */
main: Tokens,
/**
 * Its sub-agents, the largest first.
 */
sub_agents: Array<SubAgentSpent>,
/**
 * Earlier services capped the list. This service always sends zero.
 */
more_sub_agents: number, };

/**
 * One turn of a session, or one part of it on one model: for Copilot,
 * which records its counts only when a run of it ends, one run.
 */
export type UsageTurn = {
/**
 * When its first counted record was written.
 */
time: Time,
/**
 * When its last counted record was written.
 */
end: Time, model: string | null,
/**
 * A sub-agent's turn, counted in its parent session.
 */
sub_agent: boolean, tokens: Tokens,
/**
 * Its writes to its project's plan, oldest first: each record line of
 * the writer's agent made while this turn was under way. A sub-agent's
 * turn takes those made while its own session's thread was in no turn.
 * Empty in a stored row.
 */
writes: Array<TurnWrite>, };

export type UsageView = { instrument?: UsageInstrument,
/**
 * When the service last finished reading the agents' folders.
 */
read: Time | null,
/**
 * A reading of the agents' folders is under way.
 */
reading: boolean, sources: Array<UsageSource>, limits: Array<AgentLimits>,
/**
 * Daily totals, oldest first. Honours `from`..=`to` when given; the
 * default read includes the last 30 days.
 */
days: Array<UsageDay>,
/**
 * The sessions with turns on `day` when given, in `from`..=`to` when a
 * range is given without `day`, or today otherwise; of the project asked
 * for only, where one is.
 */
sessions: Array<UsageSession>,
/**
 * Session details omitted from a range. Daily totals and shares are complete.
 */
more_sessions?: number,
/**
 * The days `projects` and `project` count.
 */
period: UsagePeriod,
/**
 * Every live session of Align52's, across projects.
 */
now: Array<UsageNow>,
/**
 * Tokens per project over the period, the largest first.
 */
projects: Array<UsageShare>,
/**
 * The project asked for.
 */
project: ProjectUsage | null, };

/**
 * One wait of a session on the person: from when its question or its
 * permission opened until it was answered or withdrawn.
 */
export type UsageWait = { start: Time,
/**
 * Absent while it still waits.
 */
end: Time | null, source: WaitSource, };

/**
 * `[min, max]`, both inclusive.
 */
export type Versions = [number, number];

/**
 * What made an agent wait on the person.
 */
export type WaitSource = "question" | "permission";

export type Welcome = {
/**
 * The highest shared version, or 0 when none is shared.
 */
v: number, core: CoreId, build: string, as: Identity,
/**
 * Names rather than typed calls: a newer core lists calls this crate does not know.
 */
calls: Array<string>,
/**
 * Set when the core could not unpack its data-folder board kit at startup;
 * omitted in the normal case so wire frames stay unchanged.
 */
kit_unavailable?: boolean, };

export type When = "now" | "idle";

export type WindowTheme = "graphite" | "black" | "slate" | "umber";

/**
 * The worktree a thought runs in when its project isolates (design §7,
 * "Isolation"). It belongs to this thought alone; follow-ups to its
 * sessions work in it too.
 */
export type Workdir = {
/**
 * “Packages, send-off and results”. Project-relative paths in a failed automatic merge.
 */
conflict_files?: Array<string>,
/**
 * `<data>/worktrees/<name>`, canonical.
 */
path: string,
/**
 * `align52/<name>`, made for this worktree from `base`.
 */
branch: string,
/**
 * The branch Keep brings the changes into, recorded at creation: the
 * one the project folder was on. None when it was on no branch (a
 * detached HEAD); Keep then refuses and the branch is the person's to merge.
 */
destination: string | null,
/**
 * The commit the worktree started from: the project folder's HEAD then.
 */
base: string,
/**
 * The project folder had uncommitted changes of its own when the
 * worktree was made. The run started from `base` without them, and
 * they stay where they are.
 */
left_out: boolean, changes: Changes,
/**
 * The changes against `base`, committed on the branch or not, as the
 * last look found them: files changed, lines added, lines removed.
 */
files: number, insertions: number, deletions: number, };

/**
 * A file of the plan: its path in the configuration folder and its text.
 */
export type Write = { path: string, text: string, };

/**
 * How many of the period's writes of agents to the plan were tied to a turn.
 */
export type WriteCoverage = {
/**
 * Every line of an agent's in the project's record in the period.
 */
writes: number, by_session: number, by_time: number, };

export type WriteReceipt = { rev: Rev, at: string, record: string, };

/** Every call: its arguments, its result, and who may make it. */
export type Calls = {
  "sub": { args: Subscribe; result: Revision; access: "device" };
  "put": { args: Put; result: Revision; access: "device" };
  "delete": { args: Delete; result: Revision; access: "device" };
  "history": { args: History; result: HistoryPage; access: "device" };
  "thought.capture": { args: Capture; result: null; access: "device" };
  "thought.start": { args: Start; result: null; access: "device" };
  "thought.stop": { args: Ref<ThoughtId>; result: null; access: "device" };
  "thought.retry": { args: Ref<ThoughtId>; result: null; access: "device" };
  "thought.settle": { args: Settle; result: null; access: "device" };
  "thought.read": { args: Ref<ThoughtId>; result: null; access: "device" };
  "thought.changes": { args: ReadChanges; result: Diff; access: "device" };
  "question.focus": { args: Ref<QuestionId>; result: null; access: "device" };
  "session.event": { args: SessionEvent; result: null; access: "session" };
  "session.full_permissions": { args: FullPermissions; result: boolean; access: "session" };
  "session.write_hint": { args: Empty; result: boolean; access: "session" };
  "session.adopt": { args: Adopt; result: SessionId; access: "session" };
  "session.sandbox": { args: AskSandbox; result: SandboxAsked; access: "session" };
  "session.sandbox_diff": { args: ReadSandboxDiff; result: SandboxDiffReply; access: "session" };
  "session.resume": { args: Ref<SessionId>; result: TerminalId; access: "device" };
  "route.hint": { args: Hint; result: Route; access: "device" };
  "route.guess": { args: Hint; result: Guess; access: "device" };
  "route.preview": { args: PreviewWords; result: Previewed; access: "device" };
  "route.terms": { args: Empty; result: RouteTerms; access: "device" };
  "placings.count": { args: Empty; result: number; access: "device" };
  "placings.clear": { args: Empty; result: null; access: "device" };
  "agents.detect": { args: DetectAgents; result: Agents; access: "device" };
  "agents.update": { args: UpdateAgent; result: null; access: "device" };
  "setup.plan": { args: PlanPart; result: PlanPage; access: "device" };
  "setup.bring": { args: BringPlan; result: Brought; access: "device" };
  "terminal.open": { args: OpenTerminal; result: Opened; access: "device" };
  "terminal.resize": { args: ResizeTerminal; result: null; access: "device" };
  "terminal.stop": { args: Ref<TerminalId>; result: null; access: "device" };
  "terminal.runs": { args: Ref<TerminalId>; result: Runs; access: "device" };
  "project.add": { args: AddProject; result: ProjectId; access: "device" };
  "project.scan": { args: Empty; result: null; access: "device" };
  "project.close": { args: CloseProject; result: null; access: "device" };
  "pages.list": { args: ListPages; result: PageIndex; access: "either" };
  "pages.upload": { args: UploadPage; result: null; access: "either" };
  "pages.edit": { args: EditPage; result: string; access: "either" };
  "pages.anchor_notes": { args: PageAnchorNotes; result: Array<string>; access: "either" };
  "pages.content": { args: FetchPage; result: PageContent; access: "either" };
  "pages.give": { args: GivePage; result: null; access: "device" };
  "pages.answer_read": { args: ReadPageAnswer; result: PageAnswer; access: "device" };
  "pages.answer": { args: EditPageAnswer; result: PageAnswer; access: "device" };
  "pages.answer_sketch": { args: FetchAnswerSketch; result: AnswerSketchContent; access: "device" };
  "device.publication": { args: PagePublication; result: string; access: "device" };
  "device.page_run": { args: PageRunReceipt; result: boolean; access: "device" };
  "pages.cell": { args: PageCell; result: CellOutput | null; access: "device" };
  "session.page_hook": { args: PageHook; result: PageHookAnswer; access: "session" };
  "pages.record": { args: ReadRecord; result: RecordPage; access: "device" };
  "session.usage": { args: PlanUsage; result: null; access: "session" };
  "session.turn_usage": { args: TurnUsage; result: null; access: "session" };
  "settings.project": { args: ProjectOptions; result: ProjectSettings; access: "device" };
  "pages.take_back": { args: TakeBackWrite; result: WriteReceipt; access: "device" };
  "agents.usage": { args: Empty; result: Array<PlanUsage>; access: "device" };
  "usage.read": { args: ReadUsage; result: UsageView; access: "device" };
  "usage.export": { args: Empty; result: UsageExport; access: "device" };
  "usage.keep": { args: KeepUsage; result: null; access: "device" };
  "project.startup": { args: StartupProject; result: ProjectId | null; access: "device" };
  "look.add": { args: AddLook; result: LookId; access: "device" };
  "projects.offer": { args: Empty; result: Offer; access: "device" };
  "projects.look": { args: Empty; result: Looked; access: "device" };
  "projects.find": { args: Find; result: Finds; access: "device" };
  "fs.list": { args: ListFolders; result: FolderPage; access: "device" };
  "fs.mkdir": { args: CreateFolder; result: FolderEntry; access: "device" };
  "settings.folder": { args: FolderOptions; result: FolderInfo; access: "device" };
  "settings.shared": { args: SharedOptions; result: SharedSettings; access: "device" };
  "remote.place_sandbox": { args: PlaceSandbox; result: PlaceRuntime; access: "device" };
  "remote.project_unbind": { args: ProjectUnbind; result: null; access: "device" };
  "remote.project_bind": { args: ProjectBind; result: null; access: "device" };
  "remote.board_apply": { args: BoardApply; result: BoardResult; access: "device" };
  "remote.board_anchor": { args: AnchorCheck; result: Array<AnchorSample>; access: "device" };
  "remote.board_transfer": { args: BoardTransfer; result: BoardResult; access: "device" };
  "remote.board_pending": { args: BoardPending; result: Array<PendingEdit>; access: "device" };
  "remote.board_give": { args: BoardGive; result: null; access: "device" };
  "host.board_forward": { args: BoardForward; result: BoardReceipt; access: "ability" };
  "remote.agent_capture": { args: RemoteCapture; result: null; access: "device" };
  "remote.capture": { args: RemoteCapture; result: null; access: "device" };
  "remote.terminal": { args: RemoteTerminal; result: Opened; access: "device" };
  "remote.bind": { args: Bind; result: null; access: "device" };
  "remote.key_grant": { args: Grant; result: null; access: "device" };
  "remote.key_input": { args: KeyStream; result: Opened; access: "device" };
  "remote.key_output": { args: KeyStream; result: Opened; access: "device" };
  "remote.remove": { args: Remove; result: Removal; access: "device" };
  "remote.open": { args: OpenFolder; result: null; access: "anyone" };
  "remote.page": { args: OpenPage; result: null; access: "session" };
  "file.read": { args: ReadFile; result: FileRead; access: "device" };
  "preview.open": { args: OpenPreview; result: PreviewId; access: "either" };
  "dictation.start": { args: StartDictation; result: Listening; access: "device" };
  "dictation.report": { args: ReportDictation; result: null; access: "device" };
  "dictation.finish": { args: FinishDictation; result: null; access: "device" };
  "dictation.cancel": { args: Ref<DictationId>; result: null; access: "device" };
  "speech.terms": { args: Empty; result: SpeechTerms; access: "device" };
  "key.set": { args: SetKey; result: null; access: "device" };
  "key.remove": { args: Server; result: null; access: "device" };
  "device.revoke": { args: Ref<DeviceId>; result: null; access: "device" };
  "core.status": { args: Empty; result: CoreStatus; access: "anyone" };
  "core.retire": { args: Retire; result: null; access: "device" };
  "shim.hold": { args: ShimHold; result: null; access: "ability" };
  "host.notify": { args: HostNotify; result: null; access: "ability" };
  "fixture.stream": { args: FixtureStream; result: Opened; access: "device" };
  "fixture.script": { args: FixtureScript; result: FixtureLog; access: "device" };
  "fixture.copy_completed": { args: Settle; result: null; access: "device" };
  "fixture.clock": { args: FixtureClock; result: null; access: "device" };
  "fixture.records": { args: FixtureRecords; result: Revision; access: "device" };
  "fixture.usage": { args: FixtureUsage; result: null; access: "device" };
};
