//! The board's order. Each bucket of an area (its pages by state) sorts its cards newest first, by
//! their time or by the rank the person gave a card by dragging it; a page that changes bucket loses
//! its rank. A card has no place of its own; an area the person moved as a whole keeps the place it
//! went to, shared by its pages.
use super::*;

/// The key a card sorts by in its bucket, highest first.
pub(super) fn key(page: &BoardPage) -> Time {
    page.rank.unwrap_or(page.time)
}

/// Gives the cards `names`, all of one bucket of one area, the order they are listed in. Their
/// ranks are the ones they had, handed out again from the highest, so no other card moves.
/// Returns false when the order was already so.
pub(super) fn reorder(index: &mut Index, names: &[String]) -> Result<bool, Error> {
    let first = names
        .first()
        .and_then(|name| index.get(name))
        .ok_or_else(|| Error::new(Code::Gone, "The page no longer exists."))?;
    let (area, state) = (first.area.clone(), first.state);
    let mut seen = BTreeSet::new();
    let mut keys = Vec::with_capacity(names.len());
    for name in names {
        let page = index
            .get(name)
            .ok_or_else(|| Error::new(Code::Gone, "The page no longer exists."))?;
        if !seen.insert(name) || page.state == PageState::IdeaBin {
            return Err(conflict());
        }
        if page.area != area || page.state != state {
            return Err(invalid(
                "A card stays in its own bucket: its state decides where it is.",
            ));
        }
        keys.push(key(page).get());
    }
    keys.sort_unstable_by(|a, b| b.cmp(a));
    for i in 1..keys.len() {
        keys[i] = keys[i].min(keys[i - 1].saturating_sub(1));
    }
    let mut changed = false;
    for (name, rank) in names.iter().zip(keys) {
        let page = index.get_mut(name).unwrap();
        let rank = Time::new(rank).ok_or_else(conflict)?;
        if key(page) != rank {
            page.rank = Some(rank);
            page.touched = Some(crate::effects::wall());
            changed = true;
        }
    }
    Ok(changed)
}

/// Clears the places cards were given one by one before the board kept an order: in an area whose
/// shown pages stand at different places, every shown page takes the area's one place — the place
/// most of them share, or the corner of them all when each was placed, as a move of the whole area
/// left them — or none; a page outside any area keeps no place. Returns false when nothing changed.
pub(super) fn settle(index: &mut Index) -> bool {
    let mut changed = false;
    for page in index.values_mut() {
        if page.area.is_none() && page.place.take().is_some() {
            changed = true;
        }
    }
    let areas: BTreeSet<String> = index.values().filter_map(|p| p.area.clone()).collect();
    for area in areas {
        let shown = |p: &BoardPage| p.area.as_ref() == Some(&area) && p.state != PageState::IdeaBin;
        let total = index.values().filter(|p| shown(p)).count();
        let mut count = BTreeMap::<(i32, i32), usize>::new();
        for place in index
            .values()
            .filter(|p| shown(p))
            .filter_map(|p| p.place.as_ref())
        {
            *count.entry((place.x, place.y)).or_default() += 1;
        }
        if count.len() < 2 {
            continue;
        }
        let placed: usize = count.values().sum();
        let shared = count
            .iter()
            .filter(|(_, n)| **n > 1)
            .max_by(|a, b| a.1.cmp(b.1).then(b.0.cmp(a.0)))
            .map(|(at, _)| *at);
        let corner = (placed == total).then(|| {
            (
                count.keys().map(|at| at.0).min().unwrap(),
                count.keys().map(|at| at.1).min().unwrap(),
            )
        });
        let to = shared.or(corner).map(|(x, y)| PagePlace { x, y });
        for page in index.values_mut().filter(|p| shown(p)) {
            page.place.clone_from(&to);
        }
        changed = true;
    }
    changed
}

/// The place a page coming back to `area` takes: the one the area's other shown pages share, none
/// when they have none, its own when it is alone.
pub(super) fn area_place(
    index: &Index,
    area: Option<&String>,
    except: &str,
) -> Option<Option<PagePlace>> {
    let area = area?;
    let mut others = index
        .iter()
        .filter(|(k, p)| {
            *k != except && p.area.as_ref() == Some(area) && p.state != PageState::IdeaBin
        })
        .peekable();
    others.peek()?;
    Some(others.find_map(|(_, p)| p.place.clone()))
}

/// Settles the index once, when it still holds places given card by card. Writes nothing after.
pub(crate) fn convert(plan: &Plan) -> Result<(), Error> {
    let current = snapshot::load(&plan.root)?;
    if current.settled.get() == Some(&true) {
        return Ok(());
    }
    let mut index = current.pages.clone();
    if !settle(&mut index) {
        let _ = current.settled.set(true);
        return Ok(());
    }
    let row = record::line("you", "Page", "cleared card places", "board", "board");
    transaction::commit(
        plan,
        &[
            files::Replacement {
                path: plan.document(INDEX)?,
                before: current.raw.clone(),
                after: encode(&index)?,
            },
            record::replacement(&plan.root, &row)?,
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(area: Option<&str>, name: &str, state: PageState, time: u64) -> BoardPage {
        BoardPage {
            publication: None,
            publish_folder: None,
            run_reason: None,
            runnable: None,
            kept_on_board: None,
            place: None,
            generation: None,
            followed_file: None,
            anchor_watch: None,
            area: area.map(Into::into),
            name: name.into(),
            title: name.into(),
            form: "html".into(),
            files: vec![PageFile {
                name: "page.html".into(),
                digest: "d".into(),
            }],
            maker: PageMaker {
                target: None,
                agent: "codex".into(),
                session: None,
            },
            time: Time::new(time).unwrap(),
            version: name.into(),
            state,
            selected: None,
            pieces: vec![],
            threads: vec![],
            anchors: vec![],
            described_files_changed: false,
            binned: None,
            chosen_note: None,
            rank: None,
            touched: None,
            answers: None,
        }
    }
    fn board(pages: Vec<BoardPage>) -> Index {
        pages
            .into_iter()
            .map(|p| (super::super::key(&p), p))
            .collect()
    }
    fn order(index: &Index, area: &str, state: PageState) -> Vec<String> {
        let mut cards: Vec<_> = index
            .iter()
            .filter(|(_, p)| p.area.as_deref() == Some(area) && p.state == state)
            .collect();
        cards.sort_by(|a, b| key(b.1).cmp(&key(a.1)).then(a.0.cmp(b.0)));
        cards.into_iter().map(|(k, _)| k.clone()).collect()
    }
    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn a_card_moves_within_its_bucket_and_no_other_card_moves() {
        let mut index = board(vec![
            page(Some("app"), "a", PageState::Draft, 300),
            page(Some("app"), "b", PageState::Draft, 200),
            page(Some("app"), "c", PageState::Draft, 100),
            page(Some("app"), "built", PageState::Truth, 250),
        ]);
        assert_eq!(
            order(&index, "app", PageState::Draft),
            ["app/a", "app/b", "app/c"]
        );
        assert!(reorder(&mut index, &names(&["app/c", "app/a", "app/b"])).unwrap());
        assert_eq!(
            order(&index, "app", PageState::Draft),
            ["app/c", "app/a", "app/b"]
        );
        assert_eq!(index["app/built"].rank, None);
        assert!(!reorder(&mut index, &names(&["app/c", "app/a", "app/b"])).unwrap());
        // A new page arrives in front of the order the person gave.
        index.insert(
            "app/d".into(),
            page(Some("app"), "d", PageState::Draft, 400),
        );
        assert_eq!(
            order(&index, "app", PageState::Draft),
            ["app/d", "app/c", "app/a", "app/b"]
        );
    }

    #[test]
    fn equal_times_still_take_the_given_order() {
        let mut index = board(vec![
            page(None, "a", PageState::Draft, 100),
            page(None, "b", PageState::Draft, 100),
            page(None, "c", PageState::Draft, 100),
        ]);
        reorder(&mut index, &names(&["c", "b", "a"])).unwrap();
        let ranks: Vec<_> = ["c", "b", "a"]
            .iter()
            .map(|n| key(&index[*n]).get())
            .collect();
        assert_eq!(ranks, [100, 99, 98]);
    }

    #[test]
    fn a_card_never_leaves_its_bucket_or_its_area() {
        let mut index = board(vec![
            page(Some("app"), "a", PageState::Draft, 300),
            page(Some("app"), "b", PageState::Chosen, 200),
            page(Some("site"), "c", PageState::Draft, 100),
            page(Some("app"), "gone", PageState::IdeaBin, 50),
        ]);
        let before = index.clone();
        let err = reorder(&mut index, &names(&["app/b", "app/a"])).unwrap_err();
        assert_eq!(err.code, Code::Invalid);
        assert_eq!(
            reorder(&mut index, &names(&["site/c", "app/a"]))
                .unwrap_err()
                .code,
            Code::Invalid
        );
        assert_eq!(
            reorder(&mut index, &names(&["app/a", "app/gone"]))
                .unwrap_err()
                .code,
            Code::Conflict
        );
        assert_eq!(
            reorder(&mut index, &names(&["app/a", "app/a"]))
                .unwrap_err()
                .code,
            Code::Conflict
        );
        assert_eq!(
            reorder(&mut index, &names(&["app/none"])).unwrap_err().code,
            Code::Gone
        );
        assert_eq!(index, before);
    }

    #[test]
    fn hand_places_clear_once_and_area_moves_stay() {
        let at = |x, y| Some(PagePlace { x, y });
        let mut hand = page(Some("app"), "a", PageState::Draft, 1);
        hand.place = at(48, 72);
        let mut other = page(Some("app"), "b", PageState::Truth, 2);
        other.place = at(600, -24);
        let free = page(Some("app"), "c", PageState::Truth, 3);
        // An area moved as a whole before: every page placed, each at its own spot.
        let mut moved: Vec<_> = (0..3)
            .map(|i| {
                let mut p = page(Some("site"), &format!("p{i}"), PageState::Truth, i);
                p.place = at(200 + 288 * i32::try_from(i).unwrap(), -168);
                p
            })
            .collect();
        moved[2].place = at(200, 120);
        // An area moved as a whole since: one place its flowing pages share.
        let mut marked: Vec<_> = (0..3)
            .map(|i| {
                let mut p = page(Some("docs"), &format!("p{i}"), PageState::Draft, i);
                p.place = at(900, 900);
                p
            })
            .collect();
        marked[0].place = at(1200, 960);
        // One page alone in its moved area.
        let mut alone = page(Some("lone"), "only", PageState::Draft, 9);
        alone.place = at(-400, 0);
        let mut top = page(None, "loose", PageState::Draft, 4);
        top.place = at(5, 5);
        let mut binned = page(Some("app"), "old", PageState::IdeaBin, 0);
        binned.place = at(7, 7);
        let mut index =
            board([vec![hand, other, free, alone, top, binned], moved, marked].concat());
        assert!(settle(&mut index));
        let place = |k: &str| index[k].place.clone();
        assert_eq!(
            (place("app/a"), place("app/b"), place("app/c")),
            (None, None, None)
        );
        assert_eq!(place("loose"), None);
        assert_eq!(
            place("app/old"),
            at(7, 7),
            "a page in the idea bin is not on the board"
        );
        for k in ["site/p0", "site/p1", "site/p2"] {
            assert_eq!(place(k), at(200, -168), "{k}");
        }
        for k in ["docs/p0", "docs/p1", "docs/p2"] {
            assert_eq!(place(k), at(900, 900), "{k}");
        }
        assert_eq!(place("lone/only"), at(-400, 0));
        let settled = index.clone();
        assert!(
            !settle(&mut index),
            "settled once, the board stays as it is"
        );
        assert_eq!(index, settled);
    }

    #[test]
    fn the_person_orders_a_bucket_and_the_board_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let agent = PageMaker {
            target: None,
            agent: "codex".into(),
            session: None,
        };
        let you = PageMaker {
            target: None,
            agent: "you".into(),
            session: None,
        };
        locked(root, |plan| {
            for name in ["a", "b", "c"] {
                let show = ShowPage {
                    run_reason: None,
                    fresh_name: None,
                    source_path: None,
                    files: vec![format!("{name}.html")],
                    area: Some("app".into()),
                    name: Some(name.into()),
                    title: None,
                    threads: vec![],
                    anchors: vec![],
                    pieces: vec![],
                    answer: None,
                    marks: None,
                    pick_one: None,
                };
                plan.edit_pages(
                    PageEdit::Show(show),
                    vec![b"<p>Page</p>".to_vec()],
                    agent.clone(),
                )?;
            }
            let wanted = names(&["app/c", "app/a", "app/b"]);
            let ordered = PageEdit::Order {
                names: wanted.clone(),
            };
            assert_eq!(
                plan.edit_pages(ordered.clone(), vec![], agent.clone())
                    .unwrap_err()
                    .code,
                Code::Conflict,
                "only the person orders the board"
            );
            plan.edit_pages(ordered, vec![], you.clone())?;
            let listed = plan.current_pages()?;
            let pages: Index = listed
                .pages
                .into_iter()
                .map(|p| (super::super::key(&p), p))
                .collect();
            assert_eq!(order(&pages, "app", PageState::Draft), wanted);
            // Built, a page leaves the order of its bucket and sorts by its time in the next.
            plan.edit_pages(
                PageEdit::Built {
                    name: "app/a".into(),
                },
                vec![],
                agent.clone(),
            )?;
            let index = decode(files::document(root, INDEX)?.as_deref())?;
            assert_eq!(index["app/a"].rank, None);
            assert_eq!(
                plan.edit_pages(
                    PageEdit::Order {
                        names: names(&["app/a", "app/c"])
                    },
                    vec![],
                    you.clone()
                )
                .unwrap_err()
                .code,
                Code::Invalid
            );
            // Places given card by card before are cleared once; the area keeps a move as a whole.
            let mut index = decode(files::document(root, INDEX)?.as_deref())?;
            index.get_mut("app/a").unwrap().place = Some(PagePlace { x: 48, y: 48 });
            index.get_mut("app/b").unwrap().place = Some(PagePlace { x: 600, y: 0 });
            fs::write(plan.document(INDEX)?, encode(&index)?.unwrap()).unwrap();
            let listed = plan.current_pages()?;
            assert!(listed.pages.iter().all(|p| p.place.is_none()));
            let to = PagePlace { x: 960, y: -96 };
            let places = ["app/a", "app/b", "app/c"].map(|k| (k.to_owned(), to.clone()));
            plan.edit_pages(
                PageEdit::PlaceArea {
                    area: "app".into(),
                    places: places.into_iter().collect(),
                },
                vec![],
                you.clone(),
            )?;
            let version = |k: &str| -> Result<String, Error> {
                Ok(decode(files::document(root, INDEX)?.as_deref())?[k]
                    .version
                    .clone())
            };
            plan.edit_pages(
                PageEdit::RemoveFromBoard {
                    name: "app/b".into(),
                    version: version("app/b")?,
                },
                vec![],
                you.clone(),
            )?;
            let moved = PagePlace { x: 0, y: 480 };
            let places = ["app/a", "app/c"].map(|k| (k.to_owned(), moved.clone()));
            plan.edit_pages(
                PageEdit::PlaceArea {
                    area: "app".into(),
                    places: places.into_iter().collect(),
                },
                vec![],
                you.clone(),
            )?;
            plan.edit_pages(
                PageEdit::RestorePage {
                    name: "app/b".into(),
                    version: version("app/b")?,
                },
                vec![],
                you.clone(),
            )?;
            let index = decode(files::document(root, INDEX)?.as_deref())?;
            assert_eq!(
                index["app/b"].place,
                Some(moved),
                "back in its area, a page stands where the area went"
            );
            plan.current_pages()?;
            assert_eq!(
                decode(files::document(root, INDEX)?.as_deref())?,
                index,
                "nothing left to settle"
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_page_coming_back_takes_its_area_place() {
        let at = |x, y| Some(PagePlace { x, y });
        let mut back = page(Some("app"), "back", PageState::Draft, 1);
        back.place = at(1, 1);
        let mut moved = page(Some("app"), "moved", PageState::Draft, 2);
        moved.place = at(96, 48);
        let index = board(vec![back.clone(), moved]);
        assert_eq!(
            area_place(&index, back.area.as_ref(), "app/back"),
            Some(at(96, 48))
        );
        let alone = board(vec![back.clone()]);
        assert_eq!(area_place(&alone, back.area.as_ref(), "app/back"), None);
        let unmoved = board(vec![
            back.clone(),
            page(Some("app"), "new", PageState::Truth, 3),
        ]);
        assert_eq!(
            area_place(&unmoved, back.area.as_ref(), "app/back"),
            Some(None)
        );
    }
}
