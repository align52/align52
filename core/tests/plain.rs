mod common;
use align52_core::agents::plain;
use align52_proto::{
    PrefPatch, Put, PutTarget, Status, ThoughtId,
    call::{self, Code},
};
use common::*;
#[test]
fn a_command_line_is_words_apart_by_spaces_and_no_shell_reads_it() {
    let words = |line: &str| plain::words(line).unwrap();
    assert_eq!(
        words("program run -t {prompt}"),
        ["program", "run", "-t", "{prompt}"]
    );
    assert_eq!(words("  tool   --ask  "), ["tool", "--ask"]);
    // Quotes keep spaces, and an empty pair is an empty word.
    assert_eq!(
        words(r#""/Applications/My Tool/run" --say 'do: {prompt}' """#),
        ["/Applications/My Tool/run", "--say", "do: {prompt}", ""]
    );
    assert_eq!(words(r#"a"b c"d 'x"y'"#), ["ab cd", "x\"y"]);
    // Nothing is expanded, and a backslash is itself.
    assert_eq!(
        words(r"C:\tools\run.exe $HOME ~ * ; rm"),
        [r"C:\tools\run.exe", "$HOME", "~", "*", ";", "rm"]
    );
    assert!(words("").is_empty());
    assert_eq!(
        plain::words("tool 'open").unwrap_err(),
        "A quote in the command is not closed"
    );
}

fn launched(s: &mut Scene, t: ThoughtId) {
    s.w.until("the run started or failed", |m| {
        let th = &m.thoughts[&t];
        let session = th.session_id.and_then(|id| m.sessions.get(&id));
        th.status == Status::Failed || session.is_some_and(|s| s.terminal_id.is_some())
    });
}

fn put(w: &mut Watch, patch: PrefPatch) -> Result<(), call::Error> {
    let target = PutTarget::Prefs(patch);
    let put = Put {
        target,
        if_rev: None,
    };
    w.call::<call::Put>(&put).map(|_| ())
}

#[test]
fn what_the_person_lets_an_agent_do_reaches_its_runs_and_nothing_else_does() {
    let mut s = Scene::real("po", "fixture");
    let started = |s: &mut Scene| -> Vec<String> {
        let t = s.capture("tidy up");
        s.tick(HOLD_MS);
        launched(s, t);
        let session = s.w.model.thought(t).session_id.unwrap();
        let terminal = s.w.model.session(session).terminal_id.unwrap();
        s.w.model.terminals[&terminal].argv.clone()
    };
    // Off until they turn it on.
    assert!(!started(&mut s).contains(&"--more".to_owned()));
    // Only what an agent of this core has can be turned on.
    for unknown in ["fixture.other", "nobody.more", "more"] {
        let e = put(&mut s.w, PrefPatch::AgentOptions(vec![unknown.into()])).unwrap_err();
        assert_eq!(e.code, Code::Invalid);
        assert_eq!(e.message, format!("no agent has the option {unknown}"));
    }
    put(
        &mut s.w,
        PrefPatch::AgentOptions(vec!["fixture.more".into()]),
    )
    .unwrap();
    let argv = started(&mut s);
    assert!(argv.contains(&"--more".to_owned()), "{argv:?}");
    put(&mut s.w, PrefPatch::AgentOptions(Vec::new())).unwrap();
    assert!(!started(&mut s).contains(&"--more".to_owned()));
}
