//! Portable pages. Bytes travel separately from the index.
use crate::{Offset, ProjectId, SessionId, Time};
use serde::{Deserialize, Serialize};

words! { pub enum PageState { Draft, Chosen, Truth, IdeaBin } }
macro_rules! fields {
    ($name:ident { $($(#[$attr:meta])* $field:ident : $ty:ty),* $(,)? }) => {
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
        pub struct $name { $( $(#[$attr])* pub $field: $ty),* }
    };
}

fields!(PageMaker {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    agent: String,
    session: Option<SessionId>,
});
fields!(BinInfo {
    by: PageMaker,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    at: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    automatic: Option<bool>,
});
fields!(BinFile {
    version: u32,
    digest: String,
    #[cfg_attr(test, ts(type = "number"))]
    bytes: u64,
    shared: bool,
});
fields!(BinEntryDisk {
    address: String,
    files: Vec<BinFile>,
    #[cfg_attr(test, ts(type = "number"))]
    bytes: u64,
});
fields!(BinDisk {
    entries: Vec<BinEntryDisk>,
    file_count: u32,
    #[cfg_attr(test, ts(type = "number"))]
    total_bytes: u64,
});
fields!(PieceSource {
    file: PageFile,
    form: String,
    selector: Option<String>,
});
fields!(PagePiece {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    state: PageState,
    source: Option<PieceSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binned: Option<BinInfo>,
});
words! { pub enum AnswerMeaning { Keep, Drop, Neutral } }
fields!(AnswerMark {
    word: String,
    meaning: AnswerMeaning,
});
fields!(PageAnswersSpec {
    parts: Vec<String>,
    marks: Vec<AnswerMark>,
    #[serde(default)]
    pick_one: Vec<Vec<String>>,
});
fields!(PageAnchor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<ProjectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checkout: Option<String>,
    path: String,
    symbol: Option<String>,
    fingerprint: Option<String>,
    seen: Option<Time>,
});
fields!(PageFile {
    name: String,
    digest: String,
});
fields!(AnchorWatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    changed: Option<bool>,
    file: Option<String>, located: bool, acknowledgments: u8, notified: Option<String>
});
fields!(PagePlace { x: i32, y: i32 });
// A note is a piece of text whose first line is its title. `on` names the page or piece the
// note is attached to; then `place` is the note's offset from that page's tile, otherwise its
// place on the board. Neither set: the board chooses a place.
fields!(BoardNote {
    id: String,
    text: String,
    maker: PageMaker,
    time: Time,
    version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    place: Option<PagePlace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binned: Option<BinInfo>,
});
fields!(Publication {
    path: String,
    publisher: String,
    version: String,
    digest: String,
    foreign: bool,
    committed: bool,
});

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PublicationAction {
    Folder {
        set: Option<String>,
    },
    Publish {
        name: String,
        version: String,
        folder: String,
        upload: String,
        previous: Option<String>,
    },
    Withdraw {
        name: String,
        version: String,
        previous: String,
    },
}
fields!(PagePublication {
    project_id: ProjectId,
    action: PublicationAction
});

fields!(BoardPage {
    // Read projection only. Never written to the personal index.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    publication: Option<Publication>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    publish_folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    run_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runnable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept_on_board: Option<bool>,
    // Where the person moved the page's area as a whole: the start of the area's order, shared by
    // its pages. A card's own place is its rank in its bucket.
    place: Option<PagePlace>,
    generation: Option<String>, followed_file: Option<String>, anchor_watch: Option<Vec<AnchorWatch>>,
    area: Option<String>,
    name: String,
    title: String,
    form: String,
    files: Vec<PageFile>,
    maker: PageMaker,
    time: Time,
    version: String,
    state: PageState,
    selected: Option<String>,
    pieces: Vec<PagePiece>,
    threads: Vec<String>,
    anchors: Vec<PageAnchor>,
    described_files_changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binned: Option<BinInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chosen_note: Option<String>,
    // Where the card stands in the order of its bucket. It sorts like `time`, newest first, so a page
    // the person never moved keeps its place by age and a new one arrives in front.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rank: Option<Time>,
    // When the person last moved the card or brought it back, or a note was put on it or changed. A
    // draft's idle time counts from the later of this and `time`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    touched: Option<Time>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    answers: Option<PageAnswersSpec>,
});
// What time does to the board, as the service that holds the board sees it. `free` names the drafts
// whose session no longer runs: any session that shows one again takes it over. `due` says when each
// draft goes to the idea bin and when each bin entry leaves for good, by address, a note as `note:<id>`.
fields!(BoardTidy {
    free: Vec<String>,
    due: std::collections::BTreeMap<String, Time>,
});
fields!(PageCursor {
    version: String,
    after: String,
});
fields!(DevServer {address: String, terminal: Option<crate::TerminalId>});
fields!(DevPreview {servers: Vec<DevServer>, command: Option<Vec<String>>});
fields!(PageIndex {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    epoch: Option<u32>,
    preview: Option<DevPreview>,
    version: String,
    areas: Vec<String>,
    pages: Vec<BoardPage>,
    #[serde(default)]
    notes: Vec<BoardNote>,
    next: Option<PageCursor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bin_disk: Option<BinDisk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tidy: Option<BoardTidy>,
});
fields!(ListPages {
    // All rows, notes and bin membership, without pricing historical files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    canvas: Option<bool>,
    project_id: Option<ProjectId>,
    since: Option<String>,
    cursor: Option<PageCursor>,
});
fields!(FetchPage {
    project_id: Option<ProjectId>,
    name: String,
    file: Option<String>,
    offset: Offset,
    version: Option<String>,
});
fields!(PageContent {
    name: String,
    title: String,
    state: PageState,
    form: String,
    file: String,
    version: String,
    pieces: Vec<String>,
    bytes: Vec<u8>,
    next: Option<Offset>,
});
// Window form of pages.content. The reply retains PageContent's fields with
// empty bytes and no next offset. The stream carries the complete primary,
// then the requested companions in order. Only a Done close commits them.
fields!(PageTransfer {
    credit: u32,
    companions: Vec<String>,
});
fields!(PageDelivery {
    s: crate::StreamId,
    lengths: Vec<Offset>,
});
fields!(UploadPage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<ProjectId>,
    name: String,
    offset: Offset,
    bytes: Vec<u8>,
});
fields!(ShowPage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    run_reason: Option<String>,
    fresh_name: Option<bool>,
    source_path: Option<String>,
    files: Vec<String>,
    area: Option<String>,
    name: Option<String>,
    title: Option<String>,
    threads: Vec<String>,
    anchors: Vec<String>,
    pieces: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    answer: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    marks: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pick_one: Option<Vec<Vec<String>>>,
});
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PageEdit {
    Show(ShowPage),
    Paper {
        show: Box<ShowPage>,
        original: Option<String>,
        version: Option<String>,
    },
    // The cards of one bucket of one area in the order the person gave them.
    Order {
        names: Vec<String>,
    },
    RemoveFromBoard {
        name: String,
        version: String,
    },
    RestorePage {
        name: String,
        version: String,
    },
    DeleteForever {
        name: String,
        version: String,
    },
    RenameArea {
        area: String,
        name: String,
        versions: std::collections::BTreeMap<String, String>,
    },
    BinArea {
        area: String,
        versions: std::collections::BTreeMap<String, String>,
    },
    RestorePiece {
        name: String,
        version: String,
    },
    PlaceArea {
        area: String,
        places: std::collections::BTreeMap<String, PagePlace>,
    },
    Chosen {
        name: String,
        text: String,
    },
    Built {
        name: String,
    },
    StillTrue {
        name: String,
    },
    Bin {
        names: Vec<String>,
        reason: Option<String>,
    },
    EmptyBin {
        versions: std::collections::BTreeMap<String, String>,
    },
    SaveNote {
        id: Option<String>,
        version: Option<String>,
        text: String,
        place: Option<PagePlace>,
        on: Option<String>,
    },
    Note {
        target: String,
        text: String,
    },
    PlaceNote {
        id: String,
        place: PagePlace,
        on: Option<String>,
    },
    BinNote {
        id: String,
        version: String,
    },
    RestoreNote {
        id: String,
        version: String,
    },
    DeleteNote {
        id: String,
        version: String,
    },
}
fields!(GivePage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    project_id: ProjectId,
    session_id: SessionId,
    text: String,
    bracketed: bool
});
fields!(EditPage {
    project_id: Option<ProjectId>,
    edit: PageEdit,
});

fields!(PageCell { project_id: ProjectId, name: String, version: String, cell: Option<u32>, action: CellAction });
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CellAction {
    Read,
    RunNotebook { view: String },
    CloseNotebook { view: String },
    Run { database: Option<String> },
    Stop { run: String },
    Watch { run: String, after: u32 },
    SavePreview { markup: String },
}
words! { pub enum CellState { Running, Finished, Failed, Stopped, TimedOut, OutputLimit } }
fields!(CellOutput { run: String, sequence: u32, state: CellState, text: String, message: Option<String>, database: Option<String> });

fields!(PageRunReceipt {
    generation: String,
    record: bool
});

fields!(PageAnchorNotes { project_id: Option<ProjectId>, name: String, version: String });

fields!(AnswerSketch {
    file: String,
    path: String,
    digest: String,
});

fields!(PageAnswer {
    name: String,
    page_version: String,
    version: String,
    #[serde(default)]
    marks: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    remarks: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_remark: Option<String>,
    #[serde(default)]
    sketches: std::collections::BTreeMap<String, AnswerSketch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_sketch: Option<AnswerSketch>,
    prompt: String,
});

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnswerEdit {
    Mark { piece: String, mark: Option<String> },
    Remark { piece: Option<String>, text: String },
    AttachSketch { piece: Option<String>, file: String },
    RemoveSketch { piece: Option<String> },
}

fields!(ReadPageAnswer {
    project_id: Option<ProjectId>,
    name: String,
    version: Option<String>,
    since: Option<String>,
});

fields!(EditPageAnswer {
    project_id: Option<ProjectId>,
    name: String,
    version: String,
    edit: AnswerEdit,
});

fields!(FetchAnswerSketch {
    project_id: Option<ProjectId>,
    name: String,
    version: String,
    piece: Option<String>,
    offset: Offset,
});

fields!(AnswerSketchContent {
    file: String,
    path: String,
    digest: String,
    bytes: Vec<u8>,
    next: Option<Offset>,
});
