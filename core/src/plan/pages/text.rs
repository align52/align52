//! Text form identification and portable diagram selectors for readers without a browser.
use graphviz_rust::dot_structures::{EdgeTy, Graph, Id, NodeId, Stmt, Vertex};
use regex::Regex;
use serde_json::Value;
use std::{collections::HashSet, sync::LazyLock};

macro_rules! pattern {
    ($s:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap());
        &*RE
    }};
}

fn mermaid_body(text: &str) -> &str {
    let source = text.trim();
    let source = source
        .strip_prefix("---")
        .and_then(|s| s.split_once("\n---"))
        .map_or(source, |(_, s)| s);
    let mut body = source.trim_start();
    while body.starts_with("%%") {
        body = body
            .split_once('\n')
            .map_or("", |(_, tail)| tail.trim_start());
    }
    body
}

pub(super) fn detect(file: &str, text: &str) -> Option<&'static str> {
    let lower = file.to_lowercase();
    for (name, extensions) in [
        ("mermaid", &[".mmd", ".mermaid"][..]),
        ("dot", &[".dot", ".gv"]),
        ("latex", &[".tex", ".latex", ".math"]),
        ("csv", &[".csv", ".tsv"]),
        (
            "vega-lite",
            &[".vl.json", ".vega-lite.json", ".vl", ".vega-lite"],
        ),
        ("json-table", &[".table.json"]),
        ("markdown", &[".md", ".markdown", ".mkd", ".mdown"]),
    ] {
        if extensions.iter().any(|e| lower.ends_with(e)) {
            return Some(name);
        }
    }
    let ext = lower.rsplit_once('.').map_or("", |(_, ext)| ext);
    if !matches!(ext, "" | "txt" | "json") {
        return None;
    }
    let text = text.trim_start_matches('\u{feff}').trim();
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        if v.as_array()
            .is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_object))
        {
            return Some("json-table");
        }
        let chart = [
            "mark", "layer", "facet", "repeat", "concat", "hconcat", "vconcat",
        ]
        .iter()
        .any(|k| v.get(k).is_some());
        if chart
            && v["$schema"].as_str().map_or_else(
                || v.get("data").is_some(),
                |s| pattern!(r"(?i)/schema/vega-lite/v\d+(?:\.\d+)*\.json$").is_match(s),
            )
        {
            return Some("vega-lite");
        }
    }
    if ext == "json" {
        return None;
    }
    let body = mermaid_body(text);
    if pattern!(r#"(?is)^(?:(?://|\#)[^\n]*\n\s*|/\*.*?\*/\s*)*(?:strict\s+)?(?:di)?graph\s*(?:"[^"]*"|[\w]+)?\s*\{"#).is_match(body) { return Some("dot"); }
    if pattern!(r"(?i)^(?:(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)|stateDiagram(?:-v2)?|sequenceDiagram|erDiagram|timeline|classDiagram|xychart(?:-beta)?)\b").is_match(body) { return Some("mermaid"); }
    if (text.starts_with("$$") && text[2..].contains("$$")) || (text.starts_with("\\[") && text.contains("\\]")) ||
        pattern!(r"^\\(?:begin\{(?:equation|align|aligned|gather|gathered|multline|cases|pmatrix|bmatrix|vmatrix|matrix|array|split)\*?\}|(?:documentclass|frac|dfrac|int|iint|oint|sum|prod|lim|sqrt|displaystyle)\b)").is_match(text) { return Some("latex"); }
    if pattern!(r"(?mR)^(?: {0,3}(?:#{1,6}\s+\S|[-*+]\s+\[[ xX]\]\s+\S|\x60{3,}|~{3,})|[^\n]*\|[^\n]*\n[ \t|]*:?-{2,}:?[ \t]*\||[^\s#<>\x60][^\n]*\n {0,3}(?:={2,}|-{3,})[ \t]*$)").is_match(text) { return Some("markdown"); }
    if !text.starts_with(['{', '[', '<', '#', '\\']) {
        for delimiter in [',', '\t'] {
            let widths: Vec<_> = text
                .lines()
                .filter(|l| !l.trim().is_empty())
                .take(6)
                .map(|line| {
                    let mut quoted = false;
                    line.chars()
                        .filter(|&ch| {
                            if ch == '"' {
                                quoted = !quoted;
                            }
                            ch == delimiter && !quoted
                        })
                        .count()
                })
                .collect();
            if widths.len() >= 2 && widths[0] > 0 && widths.iter().all(|w| *w == widths[0]) {
                return Some("csv");
            }
        }
    }
    None
}

fn dot_node(NodeId(id, _): NodeId, names: &mut Vec<String>) {
    match id {
        Id::Plain(s) => names.push(s),
        Id::Html(s) => names.push(s.trim_start_matches('<').trim_end_matches('>').to_owned()),
        Id::Escaped(s) => names.push(s.trim_matches('"').replace("\\\"", "\"")),
        Id::Anonymous(_) => (),
    }
}
fn dot_vertex(v: Vertex, names: &mut Vec<String>) {
    match v {
        Vertex::N(node) => dot_node(node, names),
        Vertex::S(s) => dot_statements(s.stmts, names),
    }
}
fn dot_statements(stmts: Vec<Stmt>, names: &mut Vec<String>) {
    for stmt in stmts {
        match stmt {
            Stmt::Node(n) => dot_node(n.id, names),
            Stmt::Subgraph(s) => dot_statements(s.stmts, names),
            Stmt::Edge(e) => match e.ty {
                EdgeTy::Pair(a, b) => {
                    dot_vertex(a, names);
                    dot_vertex(b, names);
                }
                EdgeTy::Chain(nodes) => {
                    for n in nodes {
                        dot_vertex(n, names);
                    }
                }
            },
            _ => (),
        }
    }
}

fn mermaid_nodes(text: &str) -> Vec<String> {
    let mut lines = mermaid_body(text).split(['\n', ';']).map(str::trim);
    let header = lines.next().unwrap_or("").to_ascii_lowercase();
    let mut names = vec![];
    let mut attributes = false;
    for line in lines.filter(|l| !l.is_empty() && !l.starts_with("%%")) {
        let line = line.split("%%").next().unwrap_or(line).trim();
        if header.starts_with("timeline") {
            if !["title ", "section ", "accTitle:", "accDescr:"]
                .iter()
                .any(|s| line.starts_with(s))
                && let Some((name, _)) = line.split_once(':')
            {
                names.push(name.trim().to_owned());
            }
        } else if header.starts_with("erdiagram") {
            if attributes {
                attributes = !line.contains('}');
                continue;
            }
            let mut words = line.split_whitespace();
            if let (Some(a), Some(edge)) = (words.next(), words.next()) {
                names.push(a.into());
                if edge == "{" {
                    attributes = !line.contains('}');
                } else if let Some(b) = words.next() {
                    names.push(b.into());
                }
            }
        } else if header.starts_with("sequencediagram") {
            let definition = pattern!(r"^(?:participant|actor)\s+([^\s:]+)").captures(line);
            if let Some(c) = definition {
                names.push(c[1].into());
            } else if let Some(c) =
                pattern!(r"^([^:\s-]+)\s*[-<]+[>x)]+[+-]?\s*([^:\s]+)\s*:").captures(line)
            {
                names.extend([c[1].into(), c[2].into()]);
            }
        } else if header.starts_with("statediagram") {
            if let Some(c) = pattern!(r#"^state\s+(?:"[^"]*"\s+as\s+)?([\w.-]+)"#).captures(line) {
                names.push(c[1].into());
            } else if line.contains("-->") || line.contains(':') {
                for part in line.split(':').next().unwrap_or("").split("-->") {
                    let id = part.trim();
                    if !id.is_empty() && id != "[*]" {
                        names.push(id.into());
                    }
                }
            }
        } else if header.starts_with("flowchart") || header.starts_with("graph") {
            if let Some(rest) = line.strip_prefix("subgraph ") {
                if let Some(id) = rest.split([' ', '[']).next() {
                    names.push(id.into());
                }
            } else if ![
                "end",
                "class ",
                "classDef ",
                "style ",
                "click ",
                "linkStyle ",
                "direction ",
            ]
            .iter()
            .any(|k| line == *k || line.starts_with(k) && k.ends_with(' '))
            {
                let links = pattern!(r"(?:[-=.]{2,}[>ox]?|<[-=.]{2,}>?)(?:\|[^|]*\|)?");
                for part in links.split(line) {
                    for node in part.split(" & ") {
                        if let Some(m) = pattern!(r"^[\w.:-]+").find(node.trim()) {
                            names.push(m.as_str().split(":::").next().unwrap().into());
                        }
                    }
                }
            }
        } else if header.starts_with("classdiagram")
            && let Some(c) = pattern!(r"^class\s+([\w.-]+)").captures(line)
        {
            names.push(c[1].into());
        }
    }
    names
}

pub(super) fn selectors(form: &str, text: &str) -> Vec<String> {
    let mut names = if form == "dot" {
        let mut names = vec![];
        if let Ok(Graph::Graph { stmts, .. } | Graph::DiGraph { stmts, .. }) =
            graphviz_rust::parse(text)
        {
            dot_statements(stmts, &mut names);
        }
        names
    } else {
        mermaid_nodes(text)
    };
    let mut seen = HashSet::new();
    names.retain(|name| !name.is_empty() && seen.insert(name.clone()));
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setext_heading_in_plain_text_accepts_crlf_with_a_body() {
        assert_eq!(
            detect("guide.txt", "Guide\r\n=====\r\nBody\r\n"),
            Some("markdown")
        );
    }
}
