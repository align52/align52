//! Group checks by the member and checkout recorded on the page. Only hashes come back.
use super::*;
use align52_proto::{BoardPage, PageAnchor, PageIndex};
use std::collections::BTreeSet;

type Scope = (Uuid, ProjectId, String);
type Samples = BTreeMap<Scope, BTreeMap<String, AnchorSample>>;
fn scope(anchor: &PageAnchor) -> Option<Scope> {
    Some((anchor.target.as_ref()?.parse().ok()?, anchor.project_id?, anchor.checkout.clone()?))
}
fn name(a: &PageAnchor) -> String {
    a.symbol.as_ref().map_or_else(|| a.path.clone(), |s| format!("{}:{s}", a.path))
}
fn collect(me: &Manager, origin: Uuid, board: &ProjectBoard, pages: &[BoardPage]) -> Samples {
    sample(board, pages, Instant::now, |target, check, until| {
        let link = me.board_link(target).ok()?;
        let Outcome::Ok(rows) = me.board_call(origin, target, &link, "remote.board_anchor", json!(check), until) else {
            return None;
        };
        serde_json::from_value(rows).ok()
    })
}

fn sample(
    board: &ProjectBoard,
    pages: &[BoardPage],
    now: impl Fn() -> Instant,
    mut ask: impl FnMut(Uuid, AnchorCheck, Instant) -> Option<Vec<AnchorSample>>,
) -> Samples {
    let deadline = now() + Duration::from_secs(5);
    let mut groups = BTreeMap::<Scope, BTreeSet<String>>::new();
    for a in pages.iter().flat_map(|p| &p.anchors).take(256) {
        if let Some(key) = scope(a) {
            if board.member(key.0).is_some_and(|m| m.project_id == key.1 && m.checkout == key.2)
                && (groups.len() < 8 || groups.contains_key(&key))
            {
                groups.entry(key).or_default().insert(name(a));
            }
        }
    }
    let mut all = Samples::new();
    // Exactly one registered checkout and one batch per member. Missing answers
    // stay unknown in evaluate; a failed batch never induces another call.
    for (key, names) in groups {
        let at = now();
        if at >= deadline {
            break;
        }
        let check = AnchorCheck {
            project: board.project,
            project_id: key.1,
            epoch: board.epoch,
            checkout: key.2.clone(),
            anchors: names.iter().cloned().collect(),
        };
        if let Some(rows) = ask(key.0, check, deadline.min(at + Duration::from_secs(2))) {
            all.insert(
                key,
                rows.into_iter().filter(|s| names.contains(&s.anchor)).map(|s| (s.anchor.clone(), s)).collect(),
            );
        }
    }
    all
}
fn evaluate(p: &mut BoardPage, samples: &Samples, mut notes: Option<&mut Vec<String>>) {
    if !p.anchors.iter().any(|a| a.target.is_some()) {
        return;
    }
    let mut changed = false;
    for (i, a) in p.anchors.iter().enumerate() {
        let watch = p.anchor_watch.as_mut().and_then(|ws| ws.get_mut(i));
        if a.target.is_none() {
            changed |= watch.is_some_and(|w| w.changed == Some(true));
            continue;
        }
        let n = name(a);
        let sample = scope(a).and_then(|k| samples.get(&k)).and_then(|m| m.get(&n));
        let difference = sample.map(|s| s.symbol.as_ref().or(s.file.as_ref()) != a.fingerprint.as_ref());
        changed |= difference == Some(true);
        if let Some(w) = watch {
            w.changed = difference
        }
        if let Some(notes) = notes.as_deref_mut() {
            notes.retain(|line| line != &format!("The checkout for {} has not been checked.", a.path));
            match sample {
                None => notes.push(format!("The checkout for {n} is unavailable.")),
                Some(s) if a.symbol.is_some() && s.symbol.is_none() => {
                    notes.push(format!("Could not locate {n}. Tracking the whole file."))
                }
                Some(_) if difference == Some(true) => notes.push(format!("{n} changed in its checkout.")),
                _ => {}
            }
        }
    }
    p.described_files_changed = changed;
}
pub(super) fn assess(me: &Manager, origin: Uuid, board: &ProjectBoard, reading: &str, outcome: Outcome) -> Outcome {
    let Outcome::Ok(v) = outcome else { return outcome };
    if reading == "pages.list" {
        let Ok(mut index) = serde_json::from_value::<PageIndex>(v) else { return Outcome::Err(denied()) };
        let measured = collect(me, origin, board, &index.pages);
        for p in &mut index.pages {
            evaluate(p, &measured, None);
        }
        Outcome::Ok(json!(index))
    } else {
        let Ok(mut page) = serde_json::from_value::<BoardPage>(v["page"].clone()) else {
            return Outcome::Err(denied());
        };
        let Ok(mut notes) = serde_json::from_value::<Vec<String>>(v["notes"].clone()) else {
            return Outcome::Err(denied());
        };
        let measured = collect(me, origin, board, std::slice::from_ref(&page));
        evaluate(&mut page, &measured, Some(&mut notes));
        Outcome::Ok(json!(notes))
    }
}

pub(super) fn validation(
    me: &Manager,
    owner: &Link,
    board: &ProjectBoard,
    apply: &BoardApply,
) -> Option<BoardValidation> {
    let mut read = apply.clone();
    read.forward.name = "pages.anchor_notes".into();
    read.forward.args = json!({"name":apply.forward.args["edit"]["name"],"_board_inspect":true});
    let origin = apply.origin_target;
    let Outcome::Ok(value) = me.board_call(
        origin,
        board.owner,
        owner,
        "remote.board_apply",
        json!(read),
        Instant::now() + Duration::from_secs(15),
    ) else {
        return None;
    };
    let page: BoardPage = serde_json::from_value(value["page"].clone()).ok()?;
    let scopes = collect(me, origin, board, std::slice::from_ref(&page));
    let readings = scopes
        .into_iter()
        .map(|((target, project_id, checkout), samples)| CheckoutReading {
            member: Member { target, project_id, checkout },
            samples: samples.into_values().collect(),
        })
        .collect();
    Some(BoardValidation { version: page.version, readings })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_registered_scopes_get_one_batch_within_the_collection_deadline() {
        use std::cell::Cell;
        let mut page: BoardPage = serde_json::from_value(json!({
            "name":"design","title":"Design","form":"plain","files":[],"maker":{"agent":"fixture"},
            "time":1,"version":"one","state":"draft","pieces":[],"threads":[],"described_files_changed":false,"anchors":[]
        })).unwrap();
        let members: Vec<_> = (1..=5)
            .map(|id| Member { target: Uuid::from_u128(id), project_id: ProjectId::mint(), checkout: "/root".into() })
            .collect();
        let board = ProjectBoard { project: Uuid::new_v4(), owner: members[0].target, epoch: 1, members };
        for m in &board.members {
            for (checkout, path) in [("/root", "a"), ("/root", "b"), ("00000000-0000-7000-8000-000000000001", "z")] {
                page.anchors.push(
                    serde_json::from_value(
                        json!({"target":m.target,"project_id":m.project_id,"checkout":checkout,"path":path}),
                    )
                    .unwrap(),
                );
            }
        }
        let start = Instant::now();
        let clock = Cell::new(start);
        let mut calls = vec![];
        assert!(sample(
            &board,
            &[page],
            || clock.get(),
            |target, batch, until| {
                assert_eq!(batch.checkout, "/root");
                assert_eq!(batch.anchors, ["a", "b"]);
                calls.push(target);
                clock.set(until);
                None
            }
        )
        .is_empty());
        assert_eq!(calls, board.members[..3].iter().map(|m| m.target).collect::<Vec<_>>());
        assert_eq!(clock.get(), start + Duration::from_secs(5));
    }
    #[test]
    fn only_a_reading_from_the_recorded_checkout_can_mark_an_anchor_changed() {
        let target = Uuid::now_v7();
        let project_id = ProjectId::mint();
        let mut page: BoardPage = serde_json::from_value(json!({
            "name":"design","title":"Design","form":"plain","files":[],
            "maker":{"agent":"fixture"},"time":1,"version":"one","state":"draft",
            "pieces":[],"threads":[],"described_files_changed":true,
            "anchors":[{"target":target,"project_id":project_id,"checkout":"worker","path":"src.rs","fingerprint":"first"}],
            "anchor_watch":[{"changed":true,"located":false,"acknowledgments":0}]
        })).unwrap();
        let sample = AnchorSample { anchor: "src.rs".into(), file: Some("second".into()), symbol: None };
        let group = BTreeMap::from([("src.rs".into(), sample)]);
        let mut samples = Samples::from([((target, project_id, "another".into()), group.clone())]);
        let mut notes = Vec::new();
        evaluate(&mut page, &samples, Some(&mut notes));
        assert_eq!(notes, ["The checkout for src.rs is unavailable."]);
        assert_eq!(page.anchor_watch.as_ref().unwrap()[0].changed, None);
        assert!(!page.described_files_changed);
        samples.insert((target, project_id, "worker".into()), group);
        evaluate(&mut page, &samples, None);
        assert_eq!(page.anchor_watch.as_ref().unwrap()[0].changed, Some(true));
        assert!(page.described_files_changed);
    }
}
