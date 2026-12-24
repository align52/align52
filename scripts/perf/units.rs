// Isolated hot operations. No Tauri runtime. Only a single in-memory fixture on stdin.
use align52_proto::{
    Call, CallId, Control, Decoder, Frame, Name, PageContent, ProjectId, board::BoardRoute,
    call::PagesContent, encode_control,
};
use serde_json::{Value, json};
use std::{
    alloc::{GlobalAlloc, Layout, System},
    fs,
    hint::black_box,
    os::unix::fs::PermissionsExt,
    path::Path,
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
    time::Instant,
};

static ALLOCS: AtomicUsize = AtomicUsize::new(0);
static BYTES: AtomicUsize = AtomicUsize::new(0);
struct Count;
unsafe impl GlobalAlloc for Count {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        BYTES.fetch_add(l.size(), Relaxed);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Relaxed);
        BYTES.fetch_add(n, Relaxed);
        unsafe { System.realloc(p, l, n) }
    }
}
#[global_allocator]
static COUNTER: Count = Count;
fn cpu() -> (f64, f64) {
    unsafe {
        let mut r = std::mem::zeroed::<libc::rusage>();
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, &mut r), 0);
        let ms = |t: libc::timeval| t.tv_sec as f64 * 1e3 + t.tv_usec as f64 / 1e3;
        (ms(r.ru_utime), ms(r.ru_stime))
    }
}
fn bench(n: usize, mut operation: impl FnMut() -> usize) -> Value {
    let size = operation();
    let mut rows = vec![];
    for _ in 0..7 {
        let (u, s) = cpu();
        let start = Instant::now();
        ALLOCS.store(0, Relaxed);
        BYTES.store(0, Relaxed);
        for _ in 0..n {
            black_box(operation());
        }
        let allocations = ALLOCS.load(Relaxed) / n;
        let allocated = BYTES.load(Relaxed) / n;
        let wall = start.elapsed().as_secs_f64() * 1000. / n as f64;
        let (u1, s1) = cpu();
        let mut load = [0.; 3];
        unsafe {
            libc::getloadavg(load.as_mut_ptr(), 3);
        }
        rows.push(json!({"n":n,"size":size,"allocations":allocations,"allocated":allocated,
          "load":load,"wall":wall,"user":(u1-u)/n as f64,"sys":(s1-s)/n as f64,"cpu":(s1-s+u1-u)/n as f64}));
    }
    Value::Array(rows)
}
fn main() {
    let (page, req): (PageContent, Vec<u8>) =
        serde_json::from_reader(std::io::stdin().lock()).unwrap();
    let frame = PagesContent::reply(CallId(1), Ok(page.clone()));
    let mut raw = vec![];
    encode_control(&frame, &mut raw).unwrap();
    let mut queue = Vec::with_capacity(raw.len());
    let mut result = json!({});
    // host/src/core.rs Core::prepare. Exclude the move gate and device identity.
    let dest = Path::new("output/perf/install");
    let mut serial = 0;
    result["install"] = bench(1, || {
        serial += 1;
        let dir = dest.join(serial.to_string());
        let exe = dir.join("align52");
        assert!(!exe.exists());
        fs::create_dir_all(dir).unwrap();
        let partial = exe.with_extension("partial");
        let n = fs::copy(".target/release/align52", &partial).unwrap();
        fs::set_permissions(&partial, fs::Permissions::from_mode(0o755)).unwrap();
        fs::rename(partial, exe).unwrap();
        n as usize
    });
    let installed = dest.join("1/align52");
    result["installed"] = bench(1000, || {
        assert!(black_box(&installed).exists());
        0
    });
    result["encode"] = bench(80, || {
        // Call::reply, conn::Link::send, the ordinary queue branch of Link::push.
        let f = PagesContent::reply(CallId(1), Ok(black_box(page.clone())));
        let mut b = Vec::new();
        encode_control(&f, &mut b).unwrap();
        queue.clear();
        queue.extend_from_slice(&b);
        black_box(&queue);
        b.len()
    });
    result["stream"] = bench(4000, || {
        let mut b = Vec::new();
        align52_proto::encode_data(align52_proto::StreamId(1), black_box(&page.bytes), &mut b)
            .unwrap();
        black_box(&b);
        b.len()
    });
    // The page endpoint spends credit directly into an existing socket queue
    // through Room::put. This row isolates framing, excluding file I/O and SHA.
    result["pageFrame"] = bench(4000, || {
        queue.clear();
        align52_proto::encode_data_in(align52_proto::StreamId(1), &mut queue, |out| {
            out.extend_from_slice(black_box(&page.bytes));
        })
        .unwrap();
        black_box(&queue);
        queue.len()
    });
    let boards = Mutex::new(Vec::<u8>::new());
    let writer = Mutex::new(Vec::with_capacity(req.len()));
    result["request"] = bench(18000, || {
        // targets/boards.rs mark_frame, common read on an unlinked local folder.
        let mut decoder = Decoder::new();
        decoder.push(black_box(&req));
        let Some(Frame::Control(Control::Call(c))) = decoder.next_frame().unwrap() else {
            panic!()
        };
        black_box(Name::parse(&c.name).and_then(BoardRoute::for_name).unwrap());
        black_box(serde_json::from_value::<ProjectId>(c.args["project_id"].clone()).unwrap());
        assert!(boards.lock().unwrap().is_empty());
        let mut w = writer.lock().unwrap();
        w.clear();
        w.extend_from_slice(&req);
        black_box(&w);
        w.len()
    });
    result["copy"] = bench(6000, || {
        for piece in black_box(&raw).chunks(64 << 10) {
            black_box(piece.to_vec());
        }
        raw.len()
    });
    let small = &raw[..768];
    result["small"] = bench(3000, || {
        serde_json::to_string(black_box(small)).unwrap().len()
    });
    result["remote"] = bench(25, || {
        let envelope = json!({"target":"01930000-0000-7000-8000-000000000001","generation":1,
            "connection":1,"sequence":1,"bytes":black_box(&raw)});
        black_box(envelope.to_string()).len()
    });
    println!("{}", result);
}
