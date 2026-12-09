//! Portable pages. Bytes travel separately from the index.
use crate::{Offset, ProjectId, SessionId, Time};
use serde::{Deserialize, Serialize};

words! { pub enum PageState { Draft, Truth, IdeaBin } }
macro_rules! fields {
    ($name:ident { $($(#[$attr:meta])* $field:ident : $ty:ty),* $(,)? }) => {
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
        pub struct $name { $( $(#[$attr])* pub $field: $ty),* }
    };
}

fields!(PageMaker {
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
    state: PageState,
    source: Option<PieceSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binned: Option<BinInfo>,
});
fields!(PageAnchor {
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
fields!(BoardPage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept_on_board: Option<bool>,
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
});
fields!(PageCursor {
    version: String,
    after: String,
});
fields!(DevServer {address: String, terminal: Option<crate::TerminalId>});
fields!(DevPreview {servers: Vec<DevServer>, command: Option<Vec<String>>});
fields!(PageIndex {
    preview: Option<DevPreview>,
    version: String,
    areas: Vec<String>,
    pages: Vec<BoardPage>,
    #[serde(default)]
    notes: Vec<BoardNote>,
    next: Option<PageCursor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bin_disk: Option<BinDisk>,
});
fields!(ListPages {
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
fields!(UploadPage {
    name: String,
    offset: Offset,
    bytes: Vec<u8>,
});
fields!(ShowPage {
    fresh_name: Option<bool>,
    source_path: Option<String>,
    files: Vec<String>,
    area: Option<String>,
    name: Option<String>,
    title: Option<String>,
    threads: Vec<String>,
    anchors: Vec<String>,
    pieces: Vec<String>,
});
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PageEdit {
    Show(ShowPage),
    Paper {
        show: Box<ShowPage>,
        place: PagePlace,
        original: Option<String>,
        version: Option<String>,
    },
    Place {
        name: String,
        place: PagePlace,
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

fields!(PageAnchorNotes { project_id: Option<ProjectId>, name: String, version: String });
