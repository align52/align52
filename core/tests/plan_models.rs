//! “Routing” and “Settings › Models”, through the same calls as the Composer.
mod common;
use align52_proto::*;
use common::*;

#[test]
fn open_projects_start_once_unassigned_words_wait_and_only_sidebar_names_switch() {
    let mut s = Scene::new("direct");
    let clock = s.project("Harbour Clock");
    let note = ThoughtId::mint();
    s.w.ok::<call::ThoughtCapture>(&typed(note, "Sort the photos"));
    assert_eq!(s.w.model.thought(note).mode, Mode::Note);
    assert!(s.log().launched.is_empty());
    let name = Hint {
        text: "harbour clock".into(),
        current: None,
        view: Some(s.project),
    };
    let hint = s.w.ok::<call::RouteHint>(&name);
    assert!(
        matches!(hint,Route::Clear{to:Place::Project(id),brief,..} if id==clock && brief.is_empty())
    );
    assert!(s.log().launched.is_empty());
    let id = ThoughtId::mint();
    let capture = Capture {
        project_id: Some(clock),
        ..typed(id, "Sort the photos")
    };
    s.w.ok::<call::ThoughtCapture>(&capture);
    s.w.ok::<call::ThoughtCapture>(&capture);
    let t = s.w.model.thought(id);
    assert_eq!(
        (t.status, t.project_id, t.hold_until),
        (Status::Working, Some(clock), None)
    );
    assert!(t.route.is_none());
    assert_eq!(s.log().launched.len(), 1);
    s.w.ok::<call::ProjectClose>(&CloseProject {
        id: clock,
        stop: true,
    });
    assert_eq!(s.w.ok::<call::RouteHint>(&name), Route::Unknown);
    let calls = &s.w.c.welcome.calls;
    for retired in [
        "route.preview",
        "route.guess",
        "route.terms",
        "placings.count",
        "placings.clear",
        "projects.find",
        "projects.look",
        "projects.offer",
        "look.add",
    ] {
        assert!(!calls.iter().any(|c| c == retired));
    }
}
