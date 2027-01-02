//! Global CodexManager coordinating app-server sessions and CLI installer jobs.

use super::probe::{
    collect_search_dirs, enriched_path_for_binary, find_codex_binary, resolve_installer_spec,
    user_home_dir,
};
use super::protocol::{
    format_turn_prompt, is_thread_not_found_error, parse_model_list, parse_thread_summary,
    str_field, validate_approval_policy,
};
use super::session::CodexSession;
use super::types::{
    CodexConnectionInfo, CodexContextFile, CodexEvent, CodexInstallStarted, CodexModelInfo,
    CodexThreadSummary, CodexTurnStartResult, EventSink, RPC_TIMEOUT,
};
use crate::{check_grant, Grants};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Active single-flight installer child process managed by `CodexManager`.
pub(super) struct InstallJob {
    pub(super) child: Mutex<Option<Child>>,
    pub(super) cancelled: AtomicBool,
    pub(super) finished: AtomicBool,
}

impl InstallJob {
    pub(super) fn cancel_and_reap(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut child) = *guard {
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = None;
    }
}

impl Drop for InstallJob {
    fn drop(&mut self) {
        self.cancel_and_reap();
    }
}

/// Global Tauri-managed Codex app-server lifecycle manager.
pub struct CodexManager {
    pub(super) session: Mutex<Option<Arc<CodexSession>>>,
    pub(super) connect_lock: Mutex<()>,
    pub(super) install_job: Mutex<Option<Arc<InstallJob>>>,
}

impl Default for CodexManager {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexManager {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
            connect_lock: Mutex::new(()),
            install_job: Mutex::new(None),
        }
    }

    pub fn disconnect_all(&self) {
        self.cancel_install();
        let prev = self
            .session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(session) = prev {
            session.shutdown(Some("disconnected"));
        }
    }

    pub fn cancel_install(&self) {
        let prev = self
            .install_job
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(job) = prev {
            job.cancel_and_reap();
        }
    }

    pub(super) fn start_install(
        &self,
        method: &str,
        emit: EventSink,
    ) -> Result<CodexInstallStarted, String> {
        let path_env = std::env::var_os("PATH");
        let home = user_home_dir();
        let dirs = collect_search_dirs(path_env.as_deref(), home.as_deref());
        let (binary, args, preview) = resolve_installer_spec(method, &dirs)?;
        self.start_install_with_command(method, &binary, args, preview, emit)
    }

    pub(super) fn start_install_with_command(
        &self,
        method: &str,
        binary: &Path,
        args: &[&str],
        command_preview: &str,
        emit: EventSink,
    ) -> Result<CodexInstallStarted, String> {
        {
            let mut guard = self.install_job.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref existing) = *guard {
                if !existing.finished.load(Ordering::SeqCst) {
                    return Err("a Codex CLI installation is already in progress".into());
                }
            }
            *guard = None;
        }

        let mut cmd = Command::new(binary);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(enriched_path) = enriched_path_for_binary(binary) {
            cmd.env("PATH", enriched_path);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to start {method} installer: {e}"))?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let job = Arc::new(InstallJob {
            child: Mutex::new(Some(child)),
            cancelled: AtomicBool::new(false),
            finished: AtomicBool::new(false),
        });
        {
            let mut guard = self.install_job.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(Arc::clone(&job));
        }

        let spawn_pipe_reader = |pipe: Box<dyn std::io::Read + Send>,
                                 stream: &'static str,
                                 method_name: String,
                                 sink: EventSink|
         -> Arc<AtomicBool> {
            let done = Arc::new(AtomicBool::new(false));
            let done_clone = Arc::clone(&done);
            let spawned = std::thread::Builder::new()
                .name(format!("codex-install-{stream}"))
                .spawn(move || {
                    let mut reader = BufReader::new(pipe);
                    let mut buf = Vec::new();
                    loop {
                        buf.clear();
                        match reader.read_until(b'\n', &mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let raw = String::from_utf8_lossy(&buf);
                                let line = raw
                                    .trim_end_matches(['\r', '\n'])
                                    .chars()
                                    .take(512)
                                    .collect::<String>();
                                if !line.is_empty() {
                                    sink(CodexEvent::InstallOutput {
                                        method: method_name.clone(),
                                        line,
                                        stream: stream.to_string(),
                                    });
                                }
                            }
                        }
                    }
                    done_clone.store(true, Ordering::SeqCst);
                });
            if spawned.is_err() {
                done.store(true, Ordering::SeqCst);
            }
            done
        };

        let out_done = stdout.map(|p| {
            spawn_pipe_reader(Box::new(p), "stdout", method.to_string(), Arc::clone(&emit))
        });
        let err_done = stderr.map(|p| {
            spawn_pipe_reader(Box::new(p), "stderr", method.to_string(), Arc::clone(&emit))
        });

        let wait_job = Arc::clone(&job);
        let wait_method = method.to_string();
        let wait_emit = Arc::clone(&emit);
        let _ = std::thread::Builder::new()
            .name("codex-install-wait".into())
            .spawn(move || {
                let mut exit_code: Option<i32> = None;
                let mut success = false;
                let mut error: Option<String> = None;

                loop {
                    if wait_job.cancelled.load(Ordering::SeqCst) {
                        wait_job.cancel_and_reap();
                        break;
                    }
                    let poll_res = {
                        let mut guard = wait_job.child.lock().unwrap_or_else(|e| e.into_inner());
                        match guard.as_mut() {
                            Some(child) => match child.try_wait() {
                                Ok(Some(status)) => {
                                    *guard = None;
                                    Some(Ok(status))
                                }
                                Ok(None) => None,
                                Err(err) => {
                                    *guard = None;
                                    Some(Err(err.to_string()))
                                }
                            },
                            None => Some(Err("installer process already reaped".into())),
                        }
                    };
                    match poll_res {
                        Some(Ok(status)) => {
                            exit_code = status.code();
                            success = status.success();
                            if !success && !wait_job.cancelled.load(Ordering::SeqCst) {
                                error = Some(format!(
                                    "installer exited with status {}",
                                    exit_code
                                        .map(|c| c.to_string())
                                        .unwrap_or_else(|| "signal".into())
                                ));
                            }
                            break;
                        }
                        Some(Err(msg)) => {
                            if !wait_job.cancelled.load(Ordering::SeqCst) {
                                error = Some(msg);
                            }
                            break;
                        }
                        None => std::thread::sleep(Duration::from_millis(30)),
                    }
                }

                // Drain remaining buffered stdout/stderr lines with a bounded grace window
                // so a background grandchild (e.g. brew/npm helper) inheriting pipe FDs can
                // never block InstallFinished or leave single-flight locked.
                let drain_deadline = std::time::Instant::now() + Duration::from_millis(250);
                while std::time::Instant::now() < drain_deadline {
                    let out_ok = out_done
                        .as_ref()
                        .map(|d| d.load(Ordering::SeqCst))
                        .unwrap_or(true);
                    let err_ok = err_done
                        .as_ref()
                        .map(|d| d.load(Ordering::SeqCst))
                        .unwrap_or(true);
                    if out_ok && err_ok {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                wait_job.finished.store(true, Ordering::SeqCst);
                let cancelled = wait_job.cancelled.load(Ordering::SeqCst);
                wait_emit(CodexEvent::InstallFinished {
                    method: wait_method,
                    success: success && !cancelled,
                    exit_code,
                    cancelled,
                    error: if cancelled { None } else { error },
                });
            });

        Ok(CodexInstallStarted {
            method: method.to_string(),
            command_preview: command_preview.to_string(),
        })
    }

    pub(super) fn install_session(&self, next: Arc<CodexSession>) {
        let displaced = {
            let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            guard.replace(next)
        };
        if let Some(old) = displaced {
            old.shutdown(Some("replaced"));
        }
    }

    pub(super) fn current_session(&self) -> Result<Arc<CodexSession>, String> {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref session) = *guard else {
            return Err("codex app-server is not connected".into());
        };
        if !session.is_alive() {
            return Err("codex app-server connection is closed".into());
        }
        Ok(Arc::clone(session))
    }

    pub(super) fn connect_spawn(
        &self,
        grants: &Grants,
        workspace_root: &str,
        emit: EventSink,
    ) -> Result<CodexConnectionInfo, String> {
        let _connect_guard = self.connect_lock.lock().unwrap_or_else(|e| e.into_inner());
        let granted = check_grant(grants, workspace_root)?;
        let canon_root = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        if !canon_root.is_dir() {
            return Err(format!(
                "codex workspace root is not a directory: {workspace_root}"
            ));
        }

        // Reuse existing healthy session for the same workspace root.
        {
            let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ref existing) = *guard {
                if existing.is_alive() && existing.workspace_root == canon_root {
                    return Ok(CodexConnectionInfo {
                        connected: true,
                        workspace_root: canon_root.to_string_lossy().into_owned(),
                        binary_path: existing.binary_path.clone(),
                        server_name: existing.server_name.clone(),
                        server_version: existing.server_version.clone(),
                    });
                }
            }
        }

        // Always tear down any previous workspace session before spawning a new one.
        self.disconnect_all();

        let binary = find_codex_binary().ok_or_else(|| {
            "codex CLI not found in PATH or standard install directories".to_string()
        })?;
        let binary_str = binary.to_string_lossy().into_owned();

        let mut cmd = Command::new(&binary);
        cmd.arg("app-server")
            .current_dir(&canon_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(enriched_path) = enriched_path_for_binary(&binary) {
            cmd.env("PATH", enriched_path);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn codex app-server: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "codex app-server stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "codex app-server stdout unavailable".to_string())?;
        let stderr = child.stderr.take();

        // Drain stderr quietly in a background thread so the OS pipe never stalls
        // and no potential auth tokens or debug noise are logged.
        let stderr_thread = stderr.and_then(|err_pipe| {
            std::thread::Builder::new()
                .name("codex-stderr-drain".into())
                .spawn(move || {
                    let mut reader = BufReader::new(err_pipe);
                    let mut sink = Vec::new();
                    loop {
                        sink.clear();
                        match reader.read_until(b'\n', &mut sink) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                    }
                })
                .ok()
        });

        let session = CodexSession::start_with_transport(
            canon_root.clone(),
            binary_str.clone(),
            Box::new(BufReader::new(stdout)),
            Box::new(stdin),
            Some(child),
            stderr_thread,
            emit,
        )?;

        let info = CodexConnectionInfo {
            connected: true,
            workspace_root: canon_root.to_string_lossy().into_owned(),
            binary_path: binary_str,
            server_name: session.server_name.clone(),
            server_version: session.server_version.clone(),
        };

        self.install_session(session);
        Ok(info)
    }

    pub(super) fn model_list(&self) -> Result<Vec<CodexModelInfo>, String> {
        let session = self.current_session()?;
        match session.call_method("model/list", json!({ "includeHidden": false }), RPC_TIMEOUT) {
            Ok(val) => Ok(parse_model_list(&val)),
            // Older codex versions may not expose `model/list`; degrade gracefully to empty list
            // so the UI falls back to Codex's own ~/.codex/config.toml default model.
            Err(_) => Ok(Vec::new()),
        }
    }

    pub(super) fn thread_list(
        &self,
        grants: &Grants,
        workspace_root: &str,
    ) -> Result<Vec<CodexThreadSummary>, String> {
        let granted = check_grant(grants, workspace_root)?;
        let canon = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        let session = self.current_session()?;
        if session.workspace_root != canon {
            return Err("codex is connected to a different workspace".into());
        }
        let val = session.call_method(
            "thread/list",
            json!({
                "cwd": canon.to_string_lossy(),
                "limit": 30,
            }),
            RPC_TIMEOUT,
        )?;
        let arr = val
            .get("data")
            .or_else(|| val.get("threads"))
            .or_else(|| val.as_array().map(|_| &val))
            .and_then(|v| v.as_array());
        let mut threads = Vec::new();
        if let Some(items) = arr {
            for item in items {
                if let Some(summary) = parse_thread_summary(item) {
                    threads.push(summary);
                }
            }
        }
        Ok(threads)
    }

    pub(super) fn thread_start(
        &self,
        grants: &Grants,
        workspace_root: &str,
    ) -> Result<CodexThreadSummary, String> {
        let granted = check_grant(grants, workspace_root)?;
        let canon = crate::canonicalize_strict(&granted)
            .ok_or_else(|| format!("workspace path could not be resolved: {workspace_root}"))?;
        let session = self.current_session()?;
        if session.workspace_root != canon {
            return Err("codex is connected to a different workspace".into());
        }
        let val = session.call_method(
            "thread/start",
            json!({
                "cwd": canon.to_string_lossy(),
                "workspacePath": canon.to_string_lossy(),
                "approvalPolicy": "on-request",
            }),
            RPC_TIMEOUT,
        )?;
        let summary = parse_thread_summary(&val)
            .ok_or_else(|| "codex thread/start returned no thread id".to_string())?;
        session.mark_thread_loaded(&summary.id);
        Ok(summary)
    }

    pub(super) fn turn_start(
        &self,
        thread_id: &str,
        input: &str,
        context_files: &[CodexContextFile],
        model: Option<&str>,
        approval_policy: Option<&str>,
    ) -> Result<CodexTurnStartResult, String> {
        if thread_id.trim().is_empty() {
            return Err("thread_id cannot be empty".into());
        }
        let session = self.current_session()?;
        let policy = validate_approval_policy(approval_policy)?;
        let prompt = format_turn_prompt(&session.workspace_root, input, context_files)?;

        // Ensure historical threads returned by `thread/list` are loaded in server memory
        // before issuing `turn/start` (Issue #350).
        session.ensure_thread_loaded(thread_id, policy)?;

        let mut params = json!({
            "threadId": thread_id,
            "input": [{ "type": "text", "text": prompt }],
            "approvalPolicy": policy,
        });
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            params["model"] = Value::String(m.to_string());
        }

        let val = match session.call_method("turn/start", params.clone(), RPC_TIMEOUT) {
            Ok(v) => v,
            Err(err) if is_thread_not_found_error(&err) => {
                // Single self-healing retry: evict cache, call `thread/resume` once, then
                // retry `turn/start` once. Never loop.
                session.unmark_thread_loaded(thread_id);
                if let Err(resume_err) = session.resume_thread(thread_id, policy) {
                    if is_thread_not_found_error(&resume_err) {
                        return Err(resume_err);
                    }
                    return Err(format!(
                        "thread not found: {thread_id} (resume failed: {resume_err})"
                    ));
                }
                match session.call_method("turn/start", params, RPC_TIMEOUT) {
                    Ok(v) => v,
                    Err(retry_err) => {
                        session.unmark_thread_loaded(thread_id);
                        return Err(retry_err);
                    }
                }
            }
            Err(err) => return Err(err),
        };
        let turn_obj = val.get("turn").unwrap_or(&val);
        let turn_id = str_field(turn_obj, &["id", "turnId"])
            .unwrap_or("turn-active")
            .to_string();
        let status = str_field(turn_obj, &["status"])
            .unwrap_or("in_progress")
            .to_string();

        Ok(CodexTurnStartResult {
            thread_id: thread_id.to_string(),
            turn_id,
            status,
        })
    }

    pub(super) fn turn_interrupt(
        &self,
        thread_id: &str,
        turn_id: Option<&str>,
    ) -> Result<(), String> {
        if thread_id.trim().is_empty() {
            return Err("thread_id cannot be empty".into());
        }
        let session = self.current_session()?;
        let mut params = json!({ "threadId": thread_id });
        if let Some(tid) = turn_id.map(str::trim).filter(|s| !s.is_empty()) {
            params["turnId"] = Value::String(tid.to_string());
        }
        let _ = session.call_method("turn/interrupt", params, RPC_TIMEOUT)?;
        Ok(())
    }

    pub(super) fn respond_approval(&self, request_id: &str, decision: &str) -> Result<(), String> {
        let session = self.current_session()?;
        session.respond_approval(request_id, decision)
    }
}

impl Drop for CodexManager {
    fn drop(&mut self) {
        self.disconnect_all();
    }
}
