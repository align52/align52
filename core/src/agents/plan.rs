//! Translate “How agents use the surface” at the tool boundary. Read write destinations
//! from editor arguments, patch headers and literal shell operands.
mod shell;

use serde_json::Value;

fn patch_paths(patch: &str) -> Vec<String> {
    patch
        .lines()
        .filter_map(|line| {
            [
                "*** Add File: ",
                "*** Delete File: ",
                "*** Update File: ",
                "*** Move to: ",
            ]
            .iter()
            .find_map(|prefix| line.strip_prefix(prefix))
        })
        .map(|path| path.trim_end().to_owned())
        .collect()
}

pub(super) fn paths(tool: &str, input: &Value) -> Vec<String> {
    match tool.to_ascii_lowercase().as_str() {
        "apply_patch" | "applypatch" => {
            let patch = input
                .as_str()
                .or_else(|| input["command"].as_str())
                .or_else(|| input["patchText"].as_str())
                .or_else(|| input["patch"].as_str())
                .or_else(|| input["input"].as_str())
                .unwrap_or("");
            patch_paths(patch)
        }
        "run_command" | "bash" | "exec_command" | "shell" | "run_shell_command" => {
            let command = input["command"]
                .as_str()
                .or_else(|| input["cmd"].as_str())
                .or_else(|| input["CommandLine"].as_str())
                .unwrap_or("");
            shell::paths(command)
        }
        "write"
        | "edit"
        | "multiedit"
        | "notebookedit"
        | "write_file"
        | "create"
        | "replace"
        | "edit_file"
        | "create_file"
        | "str_replace_editor"
        | "strreplace"
        | "delete"
        | "write_to_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "notebook_edit"
        | "delete_file"
        | "edit_notebook" => [
            "TargetFile",
            "AbsolutePath",
            "Path",
            "file_path",
            "filePath",
            "path",
            "target_file",
            "notebook_path",
            "target_notebook",
        ]
        .iter()
        .filter_map(|key| input[key].as_str().map(str::to_owned))
        .collect(),
        _ => vec![],
    }
}
