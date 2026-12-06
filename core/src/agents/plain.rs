//! Command-line parsing shared by the five launch adapters.
/// The words of a command line: apart by spaces, with single or double
/// quotes around one that has spaces. No shell reads it, so nothing in it
/// is expanded and a backslash is itself.
pub fn words(line: &str) -> Result<Vec<String>, String> {
    let (mut words, mut word, mut open, mut begun) = (Vec::new(), String::new(), None, false);
    for c in line.chars() {
        match (open, c) {
            (Some(quote), c) if c == quote => open = None,
            (Some(_), c) => word.push(c),
            (None, '"' | '\'') => (open, begun) = (Some(c), true),
            (None, c) if c.is_whitespace() => {
                if begun {
                    words.push(std::mem::take(&mut word));
                }
                begun = false;
            }
            (None, c) => {
                word.push(c);
                begun = true;
            }
        }
    }
    if open.is_some() {
        return Err("A quote in the command is not closed".into());
    }
    if begun {
        words.push(word);
    }
    Ok(words)
}

pub fn own(list: &[align52_proto::OwnAgent]) -> Result<(), String> {
    if list.is_empty() {
        Ok(())
    } else {
        Err("Choose one of the five supported agents.".into())
    }
}
