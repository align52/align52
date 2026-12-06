//! Portable names and projections for definition pages. The original blob is immutable.
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

fn document(text: &str) -> Option<Value> {
    serde_json::from_str(text)
        .ok()
        .or_else(|| serde_yaml_ng::from_str(text).ok())
}

// Keep complete top-level keys at an edit boundary. The parser consumes each
// value, so a similarly named key inside an unfinished nested object never wins.
fn json_prefix(text: &str) -> Option<Value> {
    let mut rest = text.trim_start().strip_prefix('{')?.trim_start();
    let mut fields = serde_json::Map::new();
    loop {
        let mut keys = serde_json::Deserializer::from_str(rest).into_iter::<String>();
        let Some(Ok(key)) = keys.next() else { break };
        let Some(value) = rest[keys.byte_offset()..].trim_start().strip_prefix(':') else {
            break;
        };
        let mut values = serde_json::Deserializer::from_str(value).into_iter::<Value>();
        let parsed = values.next().and_then(Result::ok);
        fields.insert(key, parsed.unwrap_or(Value::Null));
        let Some(next) = value[values.byte_offset()..].trim_start().strip_prefix(',') else {
            break;
        };
        rest = next.trim_start();
    }
    Some(Value::Object(fields))
}

pub(super) fn suffix(file: &str) -> Option<&'static str> {
    for (form, suffixes) in [
        (
            "openapi",
            &[".openapi", ".openapi.yaml", ".openapi.yml", ".openapi.json"][..],
        ),
        (
            "asyncapi",
            &[
                ".asyncapi",
                ".asyncapi.yaml",
                ".asyncapi.yml",
                ".asyncapi.json",
            ],
        ),
        ("json-schema", &[".schema.json", ".jsonschema"]),
        ("typescript", &[".d.ts", ".d.mts", ".d.cts"]),
        ("diff", &[".diff", ".patch"]),
        ("graphql", &[".graphql", ".graphqls", ".gql"]),
        ("protobuf", &[".proto"]),
        ("prisma", &[".prisma"]),
        ("dbml", &[".dbml"]),
    ] {
        if suffixes.iter().any(|s| file.ends_with(s)) {
            return Some(form);
        }
    }
    None
}

pub(super) fn detect(file: &str, text: &str) -> Option<&'static str> {
    let file = file.to_lowercase();
    let ext = file.rsplit_once('.').map_or("", |(_, e)| e);
    if let Some(form) = suffix(&file) {
        return Some(form);
    }
    if !matches!(ext, "ts" | "mts" | "cts" | "sql") && super::run::cell_extension(ext) {
        return Some("cell");
    }
    let start = text.trim_start();
    for (prefix, form) in [
        ("<!doctype html", "html"),
        ("<html", "html"),
        ("<svg", "svg"),
    ] {
        if start
            .get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        {
            return Some(form);
        }
    }
    let plain = matches!(ext, "" | "txt");
    if (plain || matches!(ext, "json" | "yaml" | "yml"))
        && (start.starts_with('{') || text.contains("api:") || text.contains("swagger:"))
        && let Some(v) = document(text).or_else(|| json_prefix(text))
    {
        if v["openapi"]
            .as_str()
            .is_some_and(|version| version.starts_with("3."))
            || v["swagger"].as_str() == Some("2.0")
        {
            return Some("openapi");
        }
        if v.get("asyncapi").is_some() {
            return Some("asyncapi");
        }
        if v["$schema"]
            .as_str()
            .is_some_and(|s| s.contains("json-schema.org"))
            || v.get("$defs").is_some()
            || (v["type"] == "object" && v.get("properties").is_some())
        {
            return Some("json-schema");
        }
    }
    static SIGNS: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| {
        [
        ("diff", r"(?m)^(?:diff --git |--- [^\n]+\n\+\+\+ )"),
        ("typescript",r"(?m)^\s*(?:(?:export|default|declare)\s+)*(?:interface\s+\w+[^{}]*\{|type\s+\w+[^=]*=)"),
        ("prisma",r"(?m)^\s*(?:model|view|datasource|generator)\s+\w+\s*\{"),
        ("dbml",r"(?im)^\s*(?:Table\s+[^\n]+\{|Ref\s*[:{])"),
        ("graphql",r"(?m)^\s*(?:type|input|schema|interface|enum|scalar)\s+(?:Query\b|Mutation\b|Subscription\b|\w+\s*\{[^}]*\w\s*:\s*\[?[A-Z]|\{\s*query\s*:)"),
        ("protobuf",r#"(?m)^\s*(?:(?:syntax|edition)\s*=\s*"(?:proto[23]|20\d\d)"|service\s+\w+\s*\{\s*rpc\s)"#),
        ("code",r"^#![^\n]*(?:python|ruby|node|bash|zsh|fish|/sh)\b"),
    ].into_iter().map(|(f,s)|(f,Regex::new(s).unwrap())).collect()
    });
    for (f, re) in SIGNS.iter() {
        if (plain || (*f == "typescript" && matches!(ext, "ts" | "mts" | "cts")))
            && re.is_match(text)
        {
            return Some(f);
        }
    }
    if (plain || ext == "sql") && !blocks("sql", text).is_empty() {
        return Some("sql");
    }
    if super::run::cell_extension(ext) {
        return Some("cell");
    }
    matches!(
        ext,
        "pyi"
            | "rs"
            | "go"
            | "rb"
            | "zsh"
            | "fish"
            | "c"
            | "h"
            | "cc"
            | "cpp"
            | "cxx"
            | "hh"
            | "hpp"
            | "hxx"
            | "cs"
            | "java"
            | "kt"
            | "kts"
            | "swift"
            | "php"
            | "json"
            | "jsonc"
            | "yml"
            | "yaml"
            | "css"
            | "scss"
            | "toml"
            | "lua"
    )
    .then_some("code")
}

struct Block<'a> {
    name: String,
    source: &'a str,
}
fn blocks<'a>(form: &str, text: &'a str) -> Vec<Block<'a>> {
    // Match lexical tokens before recognizing declarations, so comments, strings and
    // balanced expressions in defaults do not become table names or end a piece.
    static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)/\*.*?(?:\*/|$)|(?:--|//)[^\n]*|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|[\w$]+|[^\s]"#).unwrap()
    });
    let tok: Vec<_> = TOKENS
        .find_iter(text)
        .filter(|m| !["/*", "--", "//"].iter().any(|p| m.as_str().starts_with(p)))
        .collect();
    let word = |i: usize| tok.get(i).map_or("", |m| m.as_str());
    let mut result = Vec::new();
    let mut i = 0;
    while i < tok.len() {
        let start = i;
        let (open, close) = match form {
            "sql" if word(i).eq_ignore_ascii_case("create") => {
                i += 1;
                if ["temp", "temporary", "unlogged"].contains(&word(i).to_lowercase().as_str()) {
                    i += 1;
                }
                if !word(i).eq_ignore_ascii_case("table") {
                    continue;
                }
                i += 1;
                if word(i).eq_ignore_ascii_case("if")
                    && word(i + 1).eq_ignore_ascii_case("not")
                    && word(i + 2).eq_ignore_ascii_case("exists")
                {
                    i += 3;
                }
                ("(", ")")
            }
            "dbml" if word(i).eq_ignore_ascii_case("table") => {
                i += 1;
                ("{", "}")
            }
            "prisma" if matches!(word(i), "model" | "view") => {
                i += 1;
                ("{", "}")
            }
            _ => {
                i += 1;
                continue;
            }
        };
        let mut name = String::new();
        loop {
            let item = if word(i) == "[" {
                let first = i + 1;
                i = first;
                while i < tok.len() && word(i) != "]" {
                    i += 1;
                }
                if first == i || i == tok.len() {
                    break;
                }
                &text[tok[first].start()..tok[i].start()]
            } else {
                word(i).trim_matches(['"', '`'])
            };
            if item.is_empty() {
                break;
            }
            name.push_str(item);
            i += 1;
            if word(i) != "." {
                break;
            }
            name.push('.');
            i += 1;
        }
        if form == "dbml" && word(i).eq_ignore_ascii_case("as") {
            i += 2;
        }
        if form == "dbml" && word(i) == "[" {
            while i < tok.len() && word(i) != "]" {
                i += 1;
            }
            i += 1;
        }
        if name.is_empty() || word(i) != open {
            continue;
        }
        let mut depth = 1;
        i += 1;
        while depth > 0 && i < tok.len() {
            if word(i) == open {
                depth += 1;
            }
            if word(i) == close {
                depth -= 1;
            }
            i += 1;
        }
        if word(i) == ";" {
            i += 1;
        }
        result.push(Block {
            name,
            source: &text[tok[start].start()..tok[i - 1].end()],
        });
    }
    result
}

fn path_item<'a>(doc: &'a Value, item: &'a Value) -> &'a Value {
    item["$ref"]
        .as_str()
        .and_then(|r| r.strip_prefix('#'))
        .and_then(|r| doc.pointer(r))
        .unwrap_or(item)
}
const METHODS: [&str; 8] = [
    "get", "put", "post", "delete", "options", "head", "patch", "trace",
];
pub(super) fn selectors(form: &str, text: &str) -> Vec<String> {
    if form != "openapi" {
        return blocks(form, text).into_iter().map(|b| b.name).collect();
    }
    let Ok(doc) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(text) else {
        return vec![];
    };
    let mut ops = vec![];
    if let Some(paths) = doc["paths"].as_mapping() {
        for (path, item) in paths {
            let Some(path) = path.as_str() else {
                continue;
            };
            let mut resolved = item;
            if let Some(reference) = item["$ref"].as_str().and_then(|r| r.strip_prefix("#/")) {
                resolved = &doc;
                for part in reference.split('/') {
                    resolved = &resolved[part.replace("~1", "/").replace("~0", "~").as_str()];
                }
            }
            if let Some(methods) = resolved.as_mapping() {
                for (method, op) in methods {
                    if let Some(method) = method.as_str()
                        && METHODS.contains(&method)
                        && op.is_mapping()
                    {
                        ops.push(format!("{method} {path}"));
                    }
                }
            }
        }
    }
    ops
}
pub(super) fn project(form: &str, text: &str, selector: &str) -> Option<Vec<u8>> {
    if form == "openapi" {
        let mut doc = document(text)?;
        let (method, path) = selector.split_once(' ')?;
        let mut item = path_item(&doc, &doc["paths"][path]).as_object()?.clone();
        item.get(method)?;
        item.retain(|k, _| !METHODS.contains(&k.as_str()) || k == method);
        doc["paths"] = serde_json::json!({path:item});
        return serde_json::to_vec_pretty(&doc).ok();
    }
    let tables = blocks(form, text);
    let table = tables.iter().find(|b| b.name == selector)?;
    let mut output = table.source.to_owned();
    // Keep incoming references too: some dialects declare the whole relationship
    // on the other table. Retain the original declaration, including quoted names.
    let qualified = selector
        .split('.')
        .map(|part| {
            let q = regex::escape(part);
            format!(r#"(?:{q}|"{q}"|`{q}`|\[{q}\])"#)
        })
        .collect::<Vec<_>>()
        .join(r"\s*\.\s*");
    let reference = match form {
        "sql" => format!(r"(?i)\breferences\s+{qualified}(?:\s|\(|$)"),
        "dbml" => format!(r"(?i)(?:[<>-]|\bref\s*:)\s*{qualified}\s*\."),
        "prisma" => format!(r"(?m)^\s*\w+\s+{qualified}(?:\s|\?|\[|$)"),
        _ => return None,
    };
    let reference = Regex::new(&reference).ok()?;
    for other in tables
        .iter()
        .filter(|b| b.name != selector && reference.is_match(b.source))
    {
        output.push('\n');
        output.push_str(other.source);
    }
    static DBML_REFS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^[ \t]*ref\b(?:[^\n{]*\{[^}]*\}|[^\n]+)").unwrap());
    static SQL_ALTERS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)(?:^|;)[ \t\r\n]*(alter\s+table\s+[^;]+;?)").unwrap());
    let mut append = |statement: &str| {
        output.push('\n');
        output.push_str(statement.trim());
    };
    if form == "sql" {
        let owner = Regex::new(&format!(
            r"(?i)^alter\s+table\s+(?:only\s+)?{qualified}(?:\s|$)"
        ))
        .ok()?;
        for stmt in SQL_ALTERS.captures_iter(text) {
            if owner.is_match(&stmt[1]) || reference.is_match(&stmt[1]) {
                append(&stmt[1]);
            }
        }
    } else if form == "dbml" {
        let endpoint = Regex::new(&format!(r"(?:^|[\s:{{<>-]){qualified}\s*\.")).ok()?;
        for stmt in DBML_REFS.find_iter(text) {
            if endpoint.is_match(stmt.as_str()) {
                append(stmt.as_str());
            }
        }
    }
    Some(output.into_bytes())
}
pub(super) fn structured(form: &str) -> bool {
    matches!(form, "openapi" | "sql" | "prisma" | "dbml")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn definitions_win_over_cell_extensions() {
        for (file, source, form) in [
            ("view.d.mts", "<html>", "typescript"),
            ("source.py", "<html>", "cell"),
            ("untitled", "<HTML>", "html"),
            (
                "view.ts",
                "export interface Lap {seconds:number}",
                "typescript",
            ),
            ("view.ts", "console.log(42)", "cell"),
            ("lap.sql", "SELECT 42", "cell"),
            (
                "lap.sql",
                "-- create table fake()\nCREATE TABLE lap (id int)",
                "sql",
            ),
            ("api.yaml", "asyncapi: 3.0.0", "asyncapi"),
            (
                "draft.json",
                r#"{"paths": {}, "openapi": "3.1.0", "#,
                "openapi",
            ),
            ("nested.json", r#"{"info":{"openapi":"3.1.0","#, "code"),
            (
                "lap.json",
                r#"{"type":"object","properties":{}}"#,
                "json-schema",
            ),
        ] {
            assert_eq!(detect(file, source), Some(form));
        }
    }
    #[test]
    fn projections_keep_the_named_endpoint_and_its_context() {
        let doc = "openapi: 3.1.0\npaths:\n  /Laps/:\n    post: {}\n  /Laps:\n    parameters: [{name: pool}]\n    post: {}\n    get: {}\ncomponents: {schemas: {Lap: {type: object}}}";
        assert_eq!(
            selectors("openapi", doc),
            ["post /Laps/", "post /Laps", "get /Laps"]
        );
        let selection: Value =
            serde_json::from_slice(&project("openapi", doc, "get /Laps").unwrap()).unwrap();
        assert_eq!(selection["paths"]["/Laps"]["parameters"][0]["name"], "pool");
        assert!(selection["paths"]["/Laps"].get("post").is_none());
        assert_eq!(selection["components"]["schemas"]["Lap"]["type"], "object");
        let sql = r#"CREATE TABLE public."Lap time" (id int); CREATE TABLE splits (lap int REFERENCES public."Lap time"(id));"#;
        assert_eq!(selectors("sql", sql), ["public.Lap time", "splits"]);
        let incoming = String::from_utf8(project("sql", sql, "public.Lap time").unwrap()).unwrap();
        assert!(incoming.contains("CREATE TABLE splits"));
        let dbml = "Table parent {id int [pk]}\nTable child {pid int}\nRef parent_child {\nchild.pid > parent.id\n}";
        let parent = String::from_utf8(project("dbml", dbml, "parent").unwrap()).unwrap();
        assert!(parent.contains("Ref parent_child {\nchild.pid > parent.id\n}"));
        assert!(
            String::from_utf8(project("sql", sql, "splits").unwrap())
                .unwrap()
                .starts_with("CREATE TABLE splits")
        );
    }
}
