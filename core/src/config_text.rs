//! Edit individual JSON/JSONC members without serializing their neighbours.
use serde::{Deserialize, Serialize};
use serde_json::{Value, value::RawValue};
use std::collections::BTreeMap;
use std::ops::Range;

type Result<T> = std::result::Result<T, String>;

/// A member or list entry Align52 actually inserted. Foreign equivalent entries have no receipt.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Addition {
    path: Vec<String>,
    item: bool,
    value: Value,
}

impl Addition {
    pub(crate) fn list_item(&self, path: &[&str]) -> Option<&Value> {
        (self.item && self.path == path).then_some(&self.value)
    }
}

pub(crate) struct Document {
    pub text: String,
    jsonc: bool,
}

impl Document {
    pub fn new(text: Option<&str>, jsonc: bool) -> Self {
        Self {
            text: text.unwrap_or("{}\n").into(),
            jsonc,
        }
    }

    /// Mask comments and trailing commas at their original byte offsets. serde_json
    /// validates the result and supplies the exact source spans of the values.
    fn clean(&self) -> Result<String> {
        let mut bytes = self.text.as_bytes().to_vec();
        let mut i = 0;
        if self.jsonc && bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
            bytes[..3].fill(b' ');
        }
        let mut comma = None;
        while self.jsonc && i < bytes.len() {
            match bytes[i] {
                b'/' if bytes.get(i + 1) == Some(&b'/') => {
                    let end = bytes[i..]
                        .iter()
                        .position(|c| matches!(c, b'\n' | b'\r'))
                        .map_or(bytes.len(), |n| i + n);
                    bytes[i..end].fill(b' ');
                    i = end;
                }
                b'/' if bytes.get(i + 1) == Some(&b'*') => {
                    let n = bytes[i + 2..]
                        .windows(2)
                        .position(|w| w == b"*/")
                        .ok_or("unfinished comment")?;
                    let end = i + 4 + n;
                    bytes[i..end].fill(b' ');
                    i = end;
                }
                b'"' => {
                    comma = None;
                    i += 1;
                    while i < bytes.len() {
                        let c = bytes[i];
                        i += 1;
                        if c == b'"' {
                            break;
                        }
                        if c == b'\\' {
                            i += 1;
                        }
                    }
                }
                b',' => {
                    comma = Some(i);
                    i += 1;
                }
                b']' | b'}' => {
                    if let Some(at) = comma.take() {
                        bytes[at] = b' ';
                    }
                    i += 1;
                }
                c => {
                    if !c.is_ascii_whitespace() {
                        comma = None;
                    }
                    i += 1;
                }
            }
        }
        let source = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        let root: &RawValue = decode(&source)?;
        if !root.get().starts_with('{') {
            return Err("settings must be an object".into());
        }
        Ok(source)
    }

    pub fn value(&self) -> Result<Value> {
        decode(&self.clean()?)
    }

    pub fn insert(
        &mut self,
        keys: &[&str],
        value: Value,
        list: bool,
        added: &mut Vec<Addition>,
    ) -> Result<()> {
        let source = self.clean()?;
        let mut raw: &RawValue = decode(&source)?;
        let mut path = Vec::new();
        for (i, key) in keys.iter().enumerate() {
            path.push((*key).to_owned());
            let members: BTreeMap<String, &RawValue> = decode(raw.get())?;
            if let Some(child) = members.get(*key) {
                raw = child;
                continue;
            }
            let last = i + 1 == keys.len();
            let child = if !last {
                serde_json::json!({})
            } else if list {
                serde_json::json!([])
            } else {
                value.clone()
            };
            let at = offset(&source, raw) + 1;
            let separator = if members.is_empty() { "" } else { "," };
            self.text
                .insert_str(at, &format!("{}:{child}{separator}", Value::from(*key)));
            added.push(Addition {
                path,
                item: false,
                value: child,
            });
            return if last && !list {
                Ok(())
            } else {
                self.insert(keys, value, list, added)
            };
        }
        if list {
            let entries: Vec<Value> = decode(raw.get())?;
            if !entries.contains(&value) {
                let separator = if entries.is_empty() { "" } else { "," };
                self.text
                    .insert_str(offset(&source, raw) + 1, &format!("{value}{separator}"));
                added.push(Addition {
                    path,
                    item: true,
                    value,
                });
            }
        } else if decode::<Value>(raw.get())? != value {
            return Err(format!("{} is already configured", keys.join(".")));
        }
        Ok(())
    }

    pub fn replay(&mut self, addition: &Addition) -> Result<()> {
        if addition.path.is_empty() {
            return Err("empty addition path".into());
        }
        let keys: Vec<&str> = addition.path.iter().map(String::as_str).collect();
        let mut recorded = Vec::new();
        self.insert(&keys, addition.value.clone(), addition.item, &mut recorded)?;
        if recorded.len() != 1 {
            return Err("receipt addition did not apply as a single change".into());
        }
        Ok(())
    }

    pub fn remove(&mut self, change: &Addition) -> Result<()> {
        let source = self.clean()?;
        let mut raw: &RawValue = decode(&source)?;
        for (i, key) in change.path.iter().enumerate() {
            let Some(members) = decode::<BTreeMap<String, &RawValue>>(raw.get()).ok() else {
                return Ok(());
            };
            let Some(child) = members.get(key) else {
                return Ok(());
            };
            if !change.item && i + 1 == change.path.len() {
                let start = offset(&source, child);
                let end = start + child.get().len();
                // Preserve comments even in a container whose generated children have all gone.
                if decode::<Value>(child.get())? != change.value
                    || self.text[start..end].contains("//")
                    || self.text[start..end].contains("/*")
                {
                    return Ok(());
                }
                let prefix = source[..start]
                    .trim_end()
                    .strip_suffix(':')
                    .ok_or("expected colon")?
                    .trim_end();
                let quoted = serde_json::to_string(key).unwrap();
                if !prefix.ends_with(&quoted) {
                    return Ok(());
                }
                self.erase(&source, prefix.len() - quoted.len()..end);
                return Ok(());
            }
            raw = child;
        }
        if change.item
            && let Ok(items) = decode::<Vec<&RawValue>>(raw.get())
            && let Some(item) = items
                .into_iter()
                .find(|r| decode::<Value>(r.get()).ok().as_ref() == Some(&change.value))
        {
            let start = offset(&source, item);
            self.erase(&source, start..start + item.get().len());
        }
        Ok(())
    }

    fn erase(&mut self, clean: &str, span: Range<usize>) {
        // Delete the separator separately so a neighbouring comment stays byte-for-byte intact.
        let tail = &clean[span.end..];
        let tail_at = span.end + tail.len() - tail.trim_start().len();
        let before = clean[..span.start].trim_end();
        if clean.as_bytes().get(tail_at) == Some(&b',') {
            self.text.remove(tail_at);
            self.text.replace_range(span, "");
        } else {
            // A trailing JSONC comma was masked. Remove it when this is the only item.
            let trailing = self.text[span.end..tail_at].trim_start();
            if trailing.starts_with(',') {
                let pos = tail_at - trailing.len();
                self.text.remove(pos);
            }
            self.text.replace_range(span, "");
            if before.ends_with(',') {
                self.text.remove(before.len() - 1);
            }
        }
    }
}

fn decode<'a, T: Deserialize<'a>>(s: &'a str) -> Result<T> {
    serde_json::from_str(s).map_err(|e| e.to_string())
}
fn offset(source: &str, raw: &RawValue) -> usize {
    raw.get().as_ptr() as usize - source.as_ptr() as usize
}
