//! Pure JSON-RPC 2.0 framing, event translation, approval validation, and prompt formatting.

use super::types::{
    CodexChangedFile, CodexContextFile, CodexEvent, CodexModelInfo, CodexThreadSummary,
    ParsedInbound, MAX_JSONRPC_LINE_BYTES,
};
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};

/// Pure JSON-RPC 2.0 line parser. Returns `Ok(None)` for empty/non-JSON noise lines.
pub(super) fn parse_jsonrpc_line(line: &str) -> Result<Option<ParsedInbound>, String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_JSONRPC_LINE_BYTES {
        return Err(format!(
            "codex app-server frame exceeded {} bytes",
            MAX_JSONRPC_LINE_BYTES
        ));
    }
    let val: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    let Some(obj) = val.as_object() else {
        return Ok(None);
    };

    let method = obj
        .get("method")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let id_val = obj.get("id").cloned();

    match (method, id_val) {
        (Some(method), Some(id)) => {
            let params = obj.get("params").cloned().unwrap_or(Value::Null);
            Ok(Some(ParsedInbound::ServerRequest { id, method, params }))
        }
        (Some(method), None) => {
            let params = obj.get("params").cloned().unwrap_or(Value::Null);
            Ok(Some(ParsedInbound::Notification { method, params }))
        }
        (None, Some(id)) => {
            let numeric_id = id
                .as_u64()
                .or_else(|| id.as_str().and_then(|s| s.parse::<u64>().ok()))
                .ok_or_else(|| format!("unexpected non-numeric JSON-RPC response id: {id}"))?;
            if let Some(err) = obj.get("error") {
                let code = err.get("code").and_then(|c| c.as_i64());
                let raw_msg = err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| err.to_string());
                let msg = if code == Some(-32601)
                    && !raw_msg.contains("-32601")
                    && !raw_msg.to_ascii_lowercase().contains("method not found")
                {
                    format!("{raw_msg} (code -32601)")
                } else {
                    raw_msg
                };
                Ok(Some(ParsedInbound::Response {
                    id: numeric_id,
                    result: Err(msg),
                }))
            } else {
                let result = obj.get("result").cloned().unwrap_or(Value::Null);
                Ok(Some(ParsedInbound::Response {
                    id: numeric_id,
                    result: Ok(result),
                }))
            }
        }
        (None, None) => Ok(None),
    }
}

pub(super) fn encode_jsonrpc_request(
    id: u64,
    method: &str,
    params: Value,
) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

pub(super) fn encode_jsonrpc_notification(method: &str, params: Value) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

pub(super) fn encode_jsonrpc_response(id: &Value, result: Value) -> Result<String, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    });
    let mut line = serde_json::to_string(&payload).map_err(|e| format!("encode rpc: {e}"))?;
    line.push('\n');
    Ok(line)
}

/// Validates and maps Pica approval decision strings to official codex app-server decisions.
pub(super) fn map_approval_decision(decision: &str, method: &str) -> Result<Value, String> {
    match decision {
        "allow_once" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "approved" }))
            } else {
                Ok(json!({ "decision": "accept" }))
            }
        }
        "allow_session" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "approved_for_session" }))
            } else {
                Ok(json!({ "decision": "acceptForSession" }))
            }
        }
        "decline" => {
            if method.contains("execCommand") || method.contains("applyPatch") {
                Ok(json!({ "decision": "denied" }))
            } else {
                Ok(json!({ "decision": "decline" }))
            }
        }
        other => Err(format!(
            "unsupported approval decision '{other}' (expected allow_once, allow_session, or decline)"
        )),
    }
}

/// Validates approval policy so Pica never silently auto-approves (`"never"` is refused).
pub(super) fn validate_approval_policy(policy: Option<&str>) -> Result<&'static str, String> {
    match policy.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("on-request") => Ok("on-request"),
        Some("untrusted") => Ok("untrusted"),
        Some("on-failure") => Ok("on-failure"),
        Some(other) => Err(format!(
            "unsupported approval policy '{other}': Pica requires interactive approval (on-request, untrusted, or on-failure)"
        )),
    }
}

/// Validates a context file path against the canonical workspace root and returns
/// a clean forward-slash relative path for display/prompt inclusion.
pub(super) fn sanitize_context_path(workspace_root: &Path, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("invalid empty context file path".into());
    }
    let p = Path::new(trimmed);
    let rel = if p.is_absolute() {
        let canon = crate::canonicalize_strict(p)
            .ok_or_else(|| format!("context path cannot be resolved: {trimmed}"))?;
        canon
            .strip_prefix(workspace_root)
            .map_err(|_| format!("context path is outside the granted workspace: {trimmed}"))?
            .to_path_buf()
    } else {
        let mut clean = PathBuf::new();
        for comp in p.components() {
            match comp {
                Component::Normal(part) => clean.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(format!("context path traversal is not allowed: {trimmed}"));
                }
            }
        }
        if clean.as_os_str().is_empty() {
            return Err("invalid empty relative context path".into());
        }
        clean
    };

    let joined = workspace_root.join(&rel);
    let canon = crate::canonicalize_strict(&joined)
        .ok_or_else(|| format!("context path cannot be resolved: {trimmed}"))?;
    if !crate::workspace::contained_in(workspace_root, &canon) {
        return Err(format!(
            "context path escapes the granted workspace: {trimmed}"
        ));
    }

    Ok(rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/"))
}

pub(super) fn format_turn_prompt(
    workspace_root: &Path,
    input: &str,
    context_files: &[CodexContextFile],
) -> Result<String, String> {
    let body = input.trim();
    if body.is_empty() {
        return Err("prompt cannot be empty".into());
    }
    if context_files.is_empty() {
        return Ok(body.to_string());
    }

    let mut out = String::new();
    out.push_str("Referenced workspace context:\n");
    for file in context_files {
        let rel = sanitize_context_path(workspace_root, &file.path)?;
        match (file.start_line, file.end_line) {
            (Some(s), Some(e)) if s > 0 && e >= s => {
                out.push_str(&format!("- @{rel} (lines {s}-{e})\n"));
            }
            (Some(s), _) if s > 0 => {
                out.push_str(&format!("- @{rel} (line {s})\n"));
            }
            _ => {
                out.push_str(&format!("- @{rel}\n"));
            }
        }
        if let Some(excerpt) = file.excerpt.as_deref().map(str::trim) {
            if !excerpt.is_empty() {
                let capped: String = excerpt.chars().take(4000).collect();
                out.push_str("```\n");
                out.push_str(&capped);
                if !capped.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str("```\n");
            }
        }
    }
    out.push('\n');
    out.push_str(body);
    Ok(out)
}

pub(super) fn str_field<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(|v| v.as_str()) {
            return Some(s);
        }
    }
    None
}

pub(super) fn parse_thread_summary(val: &Value) -> Option<CodexThreadSummary> {
    let obj = val.get("thread").unwrap_or(val);
    let id = str_field(obj, &["id", "threadId"])?.to_string();
    let title = str_field(obj, &["title", "name", "preview", "summary"])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect::<String>())
        .unwrap_or_else(|| "New thread".to_string());
    let created_at = str_field(obj, &["createdAt", "created_at"]).map(str::to_string);
    let updated_at = str_field(obj, &["updatedAt", "updated_at"]).map(str::to_string);
    let cwd = str_field(obj, &["cwd", "workspacePath", "workspace_path"]).map(str::to_string);
    Some(CodexThreadSummary {
        id,
        title,
        created_at,
        updated_at,
        cwd,
    })
}

pub(super) fn parse_changed_files(val: &Value) -> Vec<CodexChangedFile> {
    let arr = val
        .get("files")
        .or_else(|| val.get("changes"))
        .or_else(|| val.get("diffs"))
        .and_then(|v| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let Some(path) = str_field(item, &["path", "file", "filePath", "relativePath"]) else {
            continue;
        };
        let added = item
            .get("added")
            .or_else(|| item.get("additions"))
            .or_else(|| item.get("linesAdded"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let deleted = item
            .get("deleted")
            .or_else(|| item.get("deletions"))
            .or_else(|| item.get("linesDeleted"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let kind = str_field(item, &["kind", "status", "changeType"]).map(str::to_string);
        out.push(CodexChangedFile {
            path: path.to_string(),
            added,
            deleted,
            kind,
        });
    }
    out
}

pub(super) fn parse_unified_diff_stats(diff_text: &str) -> Vec<CodexChangedFile> {
    let mut out: Vec<CodexChangedFile> = Vec::new();
    let mut current: Option<CodexChangedFile> = None;

    for line in diff_text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(prev) = current.take() {
                out.push(prev);
            }
            let path = rest
                .split_whitespace()
                .nth(1)
                .map(|s| s.trim_start_matches("b/"))
                .unwrap_or("")
                .to_string();
            if !path.is_empty() {
                current = Some(CodexChangedFile {
                    path,
                    added: 0,
                    deleted: 0,
                    kind: Some("modified".into()),
                });
            }
        } else if let Some(ref mut cur) = current {
            if line.starts_with("new file mode") {
                cur.kind = Some("added".into());
            } else if line.starts_with("deleted file mode") {
                cur.kind = Some("deleted".into());
            } else if line.starts_with('+') && !line.starts_with("+++") {
                cur.added = cur.added.saturating_add(1);
            } else if line.starts_with('-') && !line.starts_with("---") {
                cur.deleted = cur.deleted.saturating_add(1);
            }
        }
    }
    if let Some(prev) = current.take() {
        out.push(prev);
    }
    out
}

/// Translates a server notification into zero or more structured frontend `CodexEvent`s.
pub(super) fn translate_notification(method: &str, params: &Value) -> Vec<CodexEvent> {
    let thread_id = str_field(params, &["threadId", "thread_id"]).map(str::to_string);
    let turn_id = str_field(params, &["turnId", "turn_id"]).map(str::to_string);

    match method {
        "turn/started" => {
            let tid = thread_id.unwrap_or_default();
            let turn = turn_id
                .or_else(|| {
                    params
                        .get("turn")
                        .and_then(|t| str_field(t, &["id"]))
                        .map(str::to_string)
                })
                .unwrap_or_default();
            vec![CodexEvent::TurnStarted {
                thread_id: tid,
                turn_id: turn,
            }]
        }
        "item/agentMessage/delta" | "agentMessage/delta" | "turn/delta" => {
            let delta = str_field(params, &["delta", "text"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"]).map(str::to_string);
            vec![CodexEvent::AssistantDelta {
                thread_id,
                turn_id,
                item_id,
                delta,
            }]
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            let delta = str_field(params, &["delta", "text"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"])
                .unwrap_or("reasoning")
                .to_string();
            vec![CodexEvent::ToolActivity {
                thread_id,
                turn_id,
                item_id,
                kind: "reasoning".into(),
                title: "Reasoning".into(),
                detail: Some(delta),
                status: "running".into(),
            }]
        }
        "item/commandExecution/outputDelta" => {
            let delta = str_field(params, &["delta", "output"])
                .unwrap_or("")
                .to_string();
            if delta.is_empty() {
                return Vec::new();
            }
            let item_id = str_field(params, &["itemId", "item_id"])
                .unwrap_or("command")
                .to_string();
            vec![CodexEvent::ToolActivity {
                thread_id,
                turn_id,
                item_id,
                kind: "command".into(),
                title: "Command output".into(),
                detail: Some(delta),
                status: "running".into(),
            }]
        }
        "item/started" | "item/completed" => {
            let status = if method == "item/completed" {
                "completed"
            } else {
                "running"
            };
            let item = params.get("item").unwrap_or(params);
            let item_type = str_field(item, &["type", "kind"]).unwrap_or("tool");
            let item_id = str_field(item, &["id", "itemId"])
                .unwrap_or("item")
                .to_string();
            let mut events = Vec::new();

            if item_type == "agentMessage" {
                if status == "completed" {
                    if let Some(text) = str_field(item, &["text", "content"]) {
                        if !text.is_empty() {
                            events.push(CodexEvent::AssistantDelta {
                                thread_id: thread_id.clone(),
                                turn_id: turn_id.clone(),
                                item_id: Some(item_id),
                                delta: String::new(),
                            });
                        }
                    }
                }
                return events;
            }

            let title = str_field(item, &["title", "command", "name", "summary"])
                .map(str::to_string)
                .or_else(|| {
                    item.get("command")
                        .and_then(|c| c.as_array())
                        .map(|parts| {
                            parts
                                .iter()
                                .filter_map(|p| p.as_str())
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_else(|| item_type.to_string());
            let detail = str_field(item, &["detail", "output", "path", "aggregatedOutput"])
                .map(|s| s.chars().take(2000).collect::<String>());

            events.push(CodexEvent::ToolActivity {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                item_id,
                kind: item_type.to_string(),
                title,
                detail,
                status: status.to_string(),
            });

            let mut changed = parse_changed_files(item);
            if changed.is_empty() {
                if let Some(diff_text) = str_field(item, &["diff", "unifiedDiff", "patch"]) {
                    changed = parse_unified_diff_stats(diff_text);
                }
            }
            if !changed.is_empty() {
                events.push(CodexEvent::FileChanges {
                    thread_id,
                    turn_id,
                    files: changed,
                });
            }
            events
        }
        "turn/diff/updated" => {
            let mut files = parse_changed_files(params);
            if files.is_empty() {
                if let Some(diff_text) = str_field(params, &["diff", "unifiedDiff"]) {
                    files = parse_unified_diff_stats(diff_text);
                }
            }
            if files.is_empty() {
                Vec::new()
            } else {
                vec![CodexEvent::FileChanges {
                    thread_id,
                    turn_id,
                    files,
                }]
            }
        }
        "turn/completed" => {
            let turn_obj = params.get("turn").unwrap_or(params);
            let status = str_field(turn_obj, &["status"])
                .unwrap_or("completed")
                .to_string();
            let final_text = str_field(turn_obj, &["finalText", "text"]).map(str::to_string);
            let resolved_turn_id =
                turn_id.or_else(|| str_field(turn_obj, &["id"]).map(str::to_string));
            vec![CodexEvent::TurnCompleted {
                thread_id,
                turn_id: resolved_turn_id,
                status,
                final_text,
            }]
        }
        "thread/started" | "thread/name/updated" => parse_thread_summary(params)
            .map(|thread| vec![CodexEvent::ThreadUpdated { thread }])
            .unwrap_or_default(),
        "error" | "turn/error" => {
            let msg = str_field(params, &["message", "error"])
                .map(str::to_string)
                .unwrap_or_else(|| params.to_string());
            vec![CodexEvent::Error {
                thread_id,
                turn_id,
                message: msg,
            }]
        }
        _ => Vec::new(),
    }
}

pub(super) fn translate_approval_request(
    request_id: String,
    method: &str,
    params: &Value,
) -> CodexEvent {
    let thread_id = str_field(params, &["threadId", "thread_id"]).map(str::to_string);
    let turn_id = str_field(params, &["turnId", "turn_id"]).map(str::to_string);
    let action = params.get("action").unwrap_or(params);

    let kind = if method.contains("fileChange")
        || method.contains("applyPatch")
        || str_field(action, &["type"]) == Some("fileChange")
    {
        "fileChange".to_string()
    } else {
        "commandExecution".to_string()
    };

    let command = str_field(action, &["command", "parsedCmd", "cmd"])
        .map(str::to_string)
        .or_else(|| {
            action
                .get("command")
                .and_then(|c| c.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .filter(|s| !s.is_empty())
        })
        .or_else(|| str_field(params, &["command"]).map(str::to_string));

    let patch = str_field(action, &["patch", "diff", "unifiedDiff"])
        .or_else(|| str_field(params, &["patch", "diff"]))
        .map(|s| s.chars().take(8000).collect::<String>());

    let mut paths: Vec<String> = Vec::new();
    if let Some(arr) = action
        .get("paths")
        .or_else(|| params.get("paths"))
        .and_then(|v| v.as_array())
    {
        for p in arr {
            if let Some(s) = p.as_str() {
                paths.push(s.to_string());
            }
        }
    }
    if let Some(single) = str_field(action, &["path", "filePath"]) {
        if !paths.iter().any(|p| p == single) {
            paths.push(single.to_string());
        }
    }

    let title = str_field(params, &["reason", "title"])
        .map(str::to_string)
        .unwrap_or_else(|| {
            if kind == "fileChange" {
                "Apply file changes".to_string()
            } else {
                "Run command".to_string()
            }
        });

    CodexEvent::ApprovalRequest {
        request_id,
        thread_id,
        turn_id,
        kind,
        title,
        command,
        patch,
        paths,
    }
}

pub(super) fn is_method_not_found_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("-32601")
        || lower.contains("method not found")
        || lower.contains("unknown method")
}

pub(super) fn is_thread_not_found_error(err: &str) -> bool {
    err.to_ascii_lowercase().contains("thread not found")
}

/// Parses `model/list` JSON-RPC results across codex app-server versions:
/// accepts `result.data`, `result.models`, or a top-level array; filters out
/// `hidden: true` entries; preserves order and deduplicates by model identifier.
pub(super) fn parse_model_list(val: &Value) -> Vec<CodexModelInfo> {
    let arr = val
        .get("data")
        .or_else(|| val.get("models"))
        .or_else(|| val.as_array().map(|_| val))
        .and_then(|v| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in items {
        if let Some(raw_id) = item.as_str() {
            let trimmed = raw_id.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                out.push(CodexModelInfo {
                    id: trimmed.to_string(),
                    display_name: trimmed.to_string(),
                    description: None,
                    is_default: false,
                });
            }
            continue;
        }
        if item.get("hidden").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let Some(id) = str_field(item, &["model", "id"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if !seen.insert(id.to_string()) {
            continue;
        }
        let display_name = str_field(item, &["displayName", "display_name", "name"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_string();
        let description = str_field(item, &["description"])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let is_default = item
            .get("isDefault")
            .or_else(|| item.get("is_default"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        out.push(CodexModelInfo {
            id: id.to_string(),
            display_name,
            description,
            is_default,
        });
    }
    out
}
