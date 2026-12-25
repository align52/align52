//! Resolve named declarations at display and fingerprint time (“The code registry”).
//! Token offsets are temporary. Comments and quoted braces cannot close a declaration.
use super::*;
use std::ops::Range;

struct Token<'a> {
    word: &'a str,
    start: usize,
    end: usize,
}

fn tokens(text: &str, python: bool, rust: bool) -> impl Iterator<Item = Token<'_>> {
    let bytes = text.as_bytes();
    let mut i = 0;
    std::iter::from_fn(move || {
        while i < bytes.len() {
            let start = i;
            let c = bytes[i];
            i += 1;
            if c.is_ascii_whitespace() {
                continue;
            }
            if (!python && bytes[start..].starts_with(b"//")) || (python && c == b'#') {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if !python && bytes[start..].starts_with(b"/*") {
                i = text[start + 2..]
                    .find("*/")
                    .map_or(bytes.len(), |n| start + 4 + n);
                continue;
            }
            if c == b'"'
                || c == b'\x60'
                || c == b'\''
                    && (!rust
                        || !bytes.get(i).is_some_and(u8::is_ascii_alphabetic)
                        || bytes.get(i + 1) == Some(&b'\''))
            {
                let triple = python && bytes.get(i..i + 2) == Some(&[c, c]);
                if triple {
                    i += 2;
                }
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i = (i + 2).min(bytes.len());
                        continue;
                    }
                    if bytes[i] == c && (!triple || bytes.get(i + 1..i + 3) == Some(&[c, c])) {
                        i += if triple { 3 } else { 1 };
                        break;
                    }
                    i += 1;
                }
            } else if c.is_ascii_alphanumeric() || c == b'_' || c >= 128 {
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] >= 128)
                {
                    i += 1;
                }
            }
            return Some(Token {
                word: &text[start..i],
                start,
                end: i,
            });
        }
        None
    })
}

// A dense generated file can have one token per byte. Hash the whole file
// with one token of lookahead, and bound the optional declaration index.
fn declarations(text: &str, python: bool, rust: bool) -> Option<Vec<Token<'_>>> {
    const MAX: usize = 512 * 1024;
    let mut iter = tokens(text, python, rust);
    let list = iter.by_ref().take(MAX).collect();
    iter.next().is_none().then_some(list)
}

pub(super) fn fingerprint(text: &str, path: &str) -> String {
    let python = path.ends_with(".py") || path.ends_with(".pyi");
    use sha2::{Digest, Sha256};
    let mut ts = tokens(text, python, path.ends_with(".rs"))
        .enumerate()
        .peekable();
    let mut hash = Sha256::new();
    let mut normalized = Vec::new();
    let mut indents = vec![0];
    let mut nesting: i32 = 0;
    let mut end = 0;
    let js =
        ["js", "mjs", "cjs", "ts", "jsx", "tsx"].contains(&path.rsplit('.').next().unwrap_or(""));
    while let Some((i, token)) = ts.next() {
        if python && nesting == 0 && text[end..token.start].contains('\n') {
            let prefix = &text[line_start(text, token.start)..token.start];
            let indent = prefix.chars().fold(0, |col, c| {
                if c == '\t' {
                    col + 8 - col % 8
                } else {
                    col + 1
                }
            });
            while indents.len() > 1 && indents.last().is_some_and(|&n| n > indent) {
                indents.pop();
                normalized.extend_from_slice(b"\0<dedent>");
            }
            if indent > *indents.last().unwrap() {
                indents.push(indent);
                normalized.extend_from_slice(b"\0<indent>");
            }
        }
        end = token.end;
        match token.word {
            "(" | "[" | "{" => nesting += 1,
            ")" | "]" | "}" => nesting -= 1,
            _ => {}
        }
        if js && token.word == ";" && ts.peek().is_none_or(|(_, next)| next.word == "}") {
            continue;
        }
        if !python
            && token.word == ","
            && ts
                .peek()
                .is_some_and(|(_, next)| matches!(next.word, "]" | "}" | ")"))
        {
            continue;
        }
        if i > 0 {
            normalized.push(0);
        }
        normalized.extend(token.word.as_bytes());
        if normalized.len() >= 65536 {
            hash.update(&normalized);
            normalized.clear();
        }
    }
    hash.update(&normalized);
    agreement::hex(&hash.finalize())
}

fn line_start(text: &str, offset: usize) -> usize {
    text[..offset].rfind('\n').map_or(0, |i| i + 1)
}

fn declaration(text: &str, ts: &[Token], index: usize, python: bool) -> Range<usize> {
    let start = line_start(text, ts[index].start);
    if python {
        let indent = ts[index].start - start;
        let indent = text[start..start + indent]
            .bytes()
            .take_while(u8::is_ascii_whitespace)
            .count();
        let mut end = text.len();
        let mut body = false;
        let mut parens = 0;
        for t in &ts[index + 1..] {
            let line = line_start(text, t.start);
            if body
                && line > start
                && text[line..t.start].trim().is_empty()
                && t.start - line <= indent
            {
                end = line;
                break;
            }
            match t.word {
                "(" | "[" | "{" => parens += 1,
                ")" | "]" | "}" => parens -= 1,
                ":" if parens == 0 => body = true,
                _ => (),
            }
        }
        return start..text[..end].trim_end().len();
    }
    // A previous declaration or enclosing type can share this line.
    let start = ts[..index]
        .iter()
        .rev()
        .take_while(|t| t.start >= start)
        .find(|t| matches!(t.word, ";" | "{" | "}"))
        .map_or(start, |t| {
            let after = &text[t.end..ts[index].start];
            t.end + after.len() - after.trim_start().len()
        });
    let mut braces = 0;
    let mut parens = 0;
    let mut previous = &ts[index];
    for (offset, t) in ts[index + 1..].iter().enumerate() {
        // JavaScript/TypeScript and Go commonly omit a semicolon between declarations.
        if braces == 0
            && parens == 0
            && text[previous.end..t.start].contains('\n')
            && matches!(
                t.word,
                "export"
                    | "import"
                    | "const"
                    | "let"
                    | "var"
                    | "fn"
                    | "func"
                    | "function"
                    | "class"
                    | "type"
                    | "interface"
            )
        {
            return start..previous.end;
        }
        previous = t;
        match t.word {
            "(" | "[" => parens += 1,
            ")" | "]" => parens -= 1,
            "{" => braces += 1,
            "}" if braces > 0 => {
                braces -= 1;
                if braces == 0
                    && parens == 0
                    && !ts
                        .get(index + offset + 2)
                        .is_some_and(|next| matches!(next.word, "{" | "=" | "." | "("))
                {
                    return start..t.end;
                }
            }
            ";" if braces == 0 && parens == 0 => return start..t.end,
            _ => (),
        }
    }
    start..previous.end
}

pub(crate) fn locate(text: &str, path: &str, name: &str) -> Result<Option<Range<usize>>, Error> {
    let python = path.ends_with(".py") || path.ends_with(".pyi");
    let Some(ts) = declarations(text, python, path.ends_with(".rs")) else {
        return Ok(None);
    };
    locate_tokens(text, path, name, python, &ts)
}

pub(super) fn mentioned(text: &str, path: &str, names: &BTreeSet<&str>) -> Vec<String> {
    let python = path.ends_with(".py") || path.ends_with(".pyi");
    let Some(ts) = declarations(text, python, path.ends_with(".rs")) else {
        return Vec::new();
    };
    let candidates: BTreeSet<_> = ts
        .iter()
        .map(|t| t.word)
        .filter(|word| names.contains(word))
        .collect();
    candidates
        .into_iter()
        .filter(|name| locate_tokens(text, path, name, python, &ts).is_ok_and(|r| r.is_some()))
        .map(str::to_owned)
        .collect()
}

fn locate_tokens(
    text: &str,
    path: &str,
    name: &str,
    python: bool,
    ts: &[Token],
) -> Result<Option<Range<usize>>, Error> {
    let parts: Vec<_> = name.split("::").flat_map(|p| p.split('.')).collect();
    let mut scopes: Vec<Range<usize>> = Vec::new();
    for (depth, part) in parts.iter().enumerate() {
        let mut found = Vec::new();
        for (i, t) in ts.iter().enumerate() {
            if t.word != *part || (depth > 0 && !scopes.iter().any(|r| r.contains(&t.start))) {
                continue;
            }
            let prev = i.checked_sub(1).map_or("", |n| ts[n].word);
            let assignment = python
                && ts.get(i + 1).is_some_and(|t| matches!(t.word, "=" | ":"))
                && text[line_start(text, t.start)..t.start].trim().is_empty();
            if assignment {
                let mut end = t.end;
                let mut depth = 0;
                for next in &ts[i + 1..] {
                    if depth == 0 && text[end..next.start].contains('\n') {
                        break;
                    }
                    match next.word {
                        "(" | "[" | "{" => depth += 1,
                        ")" | "]" | "}" => depth -= 1,
                        _ => (),
                    }
                    end = next.end;
                }
                found.push(t.start..end);
                continue;
            }
            let named = matches!(
                prev,
                "fn" | "func"
                    | "function"
                    | "class"
                    | "type"
                    | "interface"
                    | "struct"
                    | "enum"
                    | "trait"
                    | "mod"
                    | "def"
                    | "const"
                    | "let"
                    | "var"
                    | "impl"
                    | "for"
            );
            // In Rust the implementation block, rather than the type declaration, contains its methods.
            if depth + 1 < parts.len()
                && path.ends_with(".rs")
                && !matches!(prev, "impl" | "for" | "mod" | "trait")
            {
                continue;
            }
            if depth + 1 == parts.len() && path.ends_with(".rs") && matches!(prev, "impl" | "for") {
                continue;
            }
            let method = !python
                && ts.get(i + 1).is_some_and(|n| n.word == "(")
                && !matches!(
                    prev,
                    "." | "=" | "return" | "(" | "," | ":" | "if" | "while" | "match" | "!"
                )
                && {
                    let mut nesting = 0;
                    ts[i + 1..]
                        .iter()
                        .enumerate()
                        .find_map(|(n, t)| {
                            if t.word == "(" {
                                nesting += 1
                            } else if t.word == ")" {
                                nesting -= 1
                            }
                            (nesting == 0).then(|| {
                                ts.get(i + n + 2)
                                    .is_some_and(|x| matches!(x.word, "{" | ":"))
                            })
                        })
                        .unwrap_or(false)
                };
            if named || method {
                found.push(declaration(text, ts, i, python));
            }
        }
        if found.is_empty() {
            return Ok(None);
        }
        scopes = found;
    }
    if scopes.len() != 1 {
        return Err(invalid(format!(
            "Several declarations match {name} in {path}."
        )));
    }
    Ok(scopes.pop())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formatting_preserves_literals_and_python_block_structure() {
        let hash = |s| fingerprint(s, "logic.py");
        assert_eq!(
            hash("if ready:\n  a()\n  b()"),
            hash("if ready:\n    a()\n    b()")
        );
        assert_ne!(
            hash("if ready:\n  a()\n  b()"),
            hash("if ready:\n  a()\nb()")
        );
        assert_ne!(hash("return 'a b'"), hash("return 'ab'"));
        let src = "export function Card(): { label: string } { return { label: 'a' }; }";
        assert_eq!(&src[locate(src, "card.tsx", "Card").unwrap().unwrap()], src);
    }
    #[test]
    fn floor_division_in_a_python_default_keeps_the_next_function_separate() {
        let text = "def half(x=10 // 2):\n    return x\n\ndef next():\n    pass\n";
        let range = locate(text, "count.py", "half").unwrap().unwrap();
        assert_eq!(&text[range], "def half(x=10 // 2):\n    return x");
    }

    #[test]
    fn two_functions_on_one_line_have_separate_ownership() {
        let text = "function first() {} export function second() { return 2; }";
        let range = locate(text, "count.js", "second").unwrap().unwrap();
        assert_eq!(&text[range], "export function second() { return 2; }");
    }
}
