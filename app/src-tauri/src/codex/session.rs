//! Live Codex app-server stdio session, JSON-RPC transport, and thread/resume lifecycle.

use super::protocol::{
    encode_jsonrpc_notification, encode_jsonrpc_request, encode_jsonrpc_response,
    is_method_not_found_error, map_approval_decision, parse_jsonrpc_line, str_field,
    translate_approval_request, translate_notification,
};
use super::types::{
    CodexEvent, EventSink, ParsedInbound, PendingApproval, PendingCall, CHILD_EXIT_GRACE,
    MAX_JSONRPC_LINE_BYTES, RPC_TIMEOUT,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub(super) struct SessionShared {
    pub(super) writer: Mutex<Option<Box<dyn Write + Send>>>,
    pub(super) pending: Mutex<HashMap<u64, PendingCall>>,
    pub(super) pending_approvals: Mutex<HashMap<String, PendingApproval>>,
    pub(super) next_id: AtomicU64,
    pub(super) next_approval_seq: AtomicU64,
    pub(super) alive: AtomicBool,
}

impl SessionShared {
    pub(super) fn write_frame(&self, line: &str) -> Result<(), String> {
        let mut guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ref mut w) = *guard else {
            return Err("codex session is closed".into());
        };
        w.write_all(line.as_bytes())
            .and_then(|()| w.flush())
            .map_err(|e| format!("write to codex app-server failed: {e}"))
    }

    pub(super) fn close_writer(&self) {
        let mut guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }

    pub(super) fn fail_all_pending(&self, reason: &str) {
        self.alive.store(false, Ordering::SeqCst);
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        for (_, call) in pending.drain() {
            let (lock, cvar) = &*call.pair;
            let mut slot = lock.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                *slot = Some(Err(reason.to_string()));
                cvar.notify_all();
            }
        }
        let mut approvals = self
            .pending_approvals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        approvals.clear();
    }
}

pub(super) struct CodexSession {
    pub(super) workspace_root: PathBuf,
    pub(super) binary_path: String,
    pub(super) server_name: Option<String>,
    pub(super) server_version: Option<String>,
    pub(super) shared: Arc<SessionShared>,
    pub(super) loaded_threads: Mutex<HashSet<String>>,
    pub(super) child: Mutex<Option<Child>>,
    pub(super) reader_thread: Mutex<Option<JoinHandle<()>>>,
    pub(super) stderr_thread: Mutex<Option<JoinHandle<()>>>,
    pub(super) emit: EventSink,
}

impl CodexSession {
    /// Starts a session over an arbitrary stdio-compatible reader/writer pair (used by both
    /// real child processes and offline mock transports in `cargo test`).
    pub(super) fn start_with_transport(
        workspace_root: PathBuf,
        binary_path: String,
        reader: Box<dyn BufRead + Send>,
        writer: Box<dyn Write + Send>,
        child: Option<Child>,
        stderr_thread: Option<JoinHandle<()>>,
        emit: EventSink,
    ) -> Result<Arc<Self>, String> {
        let shared = Arc::new(SessionShared {
            writer: Mutex::new(Some(writer)),
            pending: Mutex::new(HashMap::new()),
            pending_approvals: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            next_approval_seq: AtomicU64::new(1),
            alive: AtomicBool::new(true),
        });

        let reader_shared = Arc::clone(&shared);
        let reader_emit = Arc::clone(&emit);
        let ws_display = workspace_root.to_string_lossy().into_owned();
        let reader_handle = std::thread::Builder::new()
            .name("codex-rpc-reader".into())
            .spawn(move || {
                Self::reader_loop(reader, reader_shared, reader_emit, ws_display);
            })
            .map_err(|e| format!("spawn codex reader thread: {e}"))?;

        let session = Arc::new(Self {
            workspace_root,
            binary_path,
            server_name: None,
            server_version: None,
            shared,
            loaded_threads: Mutex::new(HashSet::new()),
            child: Mutex::new(child),
            reader_thread: Mutex::new(Some(reader_handle)),
            stderr_thread: Mutex::new(stderr_thread),
            emit,
        });

        // Perform the official JSON-RPC 2.0 initialize -> initialized handshake.
        let init_result = session.call_method(
            "initialize",
            json!({
                "clientInfo": {
                    "name": "pica",
                    "title": "Pica",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }),
            RPC_TIMEOUT,
        );

        let init_val = match init_result {
            Ok(v) => v,
            Err(err) => {
                session.shutdown(Some("initialize failed"));
                return Err(format!("codex initialize failed: {err}"));
            }
        };

        if let Err(err) = session.send_notification("initialized", json!({})) {
            session.shutdown(Some("initialized notification failed"));
            return Err(err);
        }

        let server_info = init_val.get("serverInfo").unwrap_or(&init_val);
        let server_name = str_field(server_info, &["name"]).map(str::to_string);
        let server_version = str_field(server_info, &["version"]).map(str::to_string);

        let mut finalized = Arc::try_unwrap(session).map_err(|_| "session still referenced")?;
        finalized.server_name = server_name;
        finalized.server_version = server_version.clone();

        (finalized.emit)(CodexEvent::ConnectionState {
            connected: true,
            workspace_root: Some(finalized.workspace_root.to_string_lossy().into_owned()),
            server_version,
            reason: None,
        });

        Ok(Arc::new(finalized))
    }

    pub(super) fn reader_loop(
        mut reader: Box<dyn BufRead + Send>,
        shared: Arc<SessionShared>,
        emit: EventSink,
        ws_display: String,
    ) {
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let read_res = reader.read_until(b'\n', &mut buf);
            match read_res {
                Ok(0) => {
                    // EOF from codex app-server stdout.
                    let was_alive = shared.alive.swap(false, Ordering::SeqCst);
                    shared.fail_all_pending("codex app-server disconnected");
                    if was_alive {
                        emit(CodexEvent::ConnectionState {
                            connected: false,
                            workspace_root: Some(ws_display),
                            server_version: None,
                            reason: Some("disconnected".into()),
                        });
                    }
                    break;
                }
                Ok(_) => {
                    if buf.len() > MAX_JSONRPC_LINE_BYTES {
                        emit(CodexEvent::Error {
                            thread_id: None,
                            turn_id: None,
                            message: "codex app-server emitted an oversized frame".into(),
                        });
                        continue;
                    }
                    let line = String::from_utf8_lossy(&buf);
                    match parse_jsonrpc_line(&line) {
                        Ok(None) => {}
                        Ok(Some(ParsedInbound::Response { id, result })) => {
                            let waiter = shared
                                .pending
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .remove(&id);
                            if let Some(call) = waiter {
                                let (lock, cvar) = &*call.pair;
                                let mut slot = lock.lock().unwrap_or_else(|e| e.into_inner());
                                *slot = Some(result);
                                cvar.notify_all();
                            }
                        }
                        Ok(Some(ParsedInbound::ServerRequest { id, method, params })) => {
                            let seq = shared.next_approval_seq.fetch_add(1, Ordering::Relaxed);
                            let request_id = format!("approval-{seq}");
                            shared
                                .pending_approvals
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .insert(
                                    request_id.clone(),
                                    PendingApproval {
                                        rpc_id: id,
                                        method: method.clone(),
                                    },
                                );
                            emit(translate_approval_request(request_id, &method, &params));
                        }
                        Ok(Some(ParsedInbound::Notification { method, params })) => {
                            for ev in translate_notification(&method, &params) {
                                emit(ev);
                            }
                        }
                        Err(err) => {
                            emit(CodexEvent::Error {
                                thread_id: None,
                                turn_id: None,
                                message: err,
                            });
                        }
                    }
                }
                Err(err) => {
                    let was_alive = shared.alive.swap(false, Ordering::SeqCst);
                    shared.fail_all_pending(&format!("codex stdout read error: {err}"));
                    if was_alive {
                        emit(CodexEvent::ConnectionState {
                            connected: false,
                            workspace_root: Some(ws_display),
                            server_version: None,
                            reason: Some(format!("read error: {err}")),
                        });
                    }
                    break;
                }
            }
        }
    }

    pub(super) fn is_alive(&self) -> bool {
        self.shared.alive.load(Ordering::SeqCst)
    }

    pub(super) fn is_thread_loaded(&self, thread_id: &str) -> bool {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(thread_id)
    }

    pub(super) fn mark_thread_loaded(&self, thread_id: &str) {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(thread_id.to_string());
    }

    pub(super) fn unmark_thread_loaded(&self, thread_id: &str) {
        self.loaded_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(thread_id);
    }

    /// Loads a persisted historical thread into `codex app-server` memory via JSON-RPC
    /// `thread/resume`. Gracefully degrades when older servers return `-32601` /
    /// `method not found`.
    pub(super) fn resume_thread(
        &self,
        thread_id: &str,
        approval_policy: &str,
    ) -> Result<(), String> {
        let params = json!({
            "threadId": thread_id,
            "cwd": self.workspace_root.to_string_lossy(),
            "approvalPolicy": approval_policy,
        });
        match self.call_method("thread/resume", params, RPC_TIMEOUT) {
            Ok(_) => {
                self.mark_thread_loaded(thread_id);
                Ok(())
            }
            Err(err) if is_method_not_found_error(&err) => {
                // Legacy codex app-server does not require/implement `thread/resume`;
                // cache the thread so we do not repeatedly probe on every turn.
                self.mark_thread_loaded(thread_id);
                Ok(())
            }
            Err(err) => Err(err),
        }
    }

    pub(super) fn ensure_thread_loaded(
        &self,
        thread_id: &str,
        approval_policy: &str,
    ) -> Result<(), String> {
        if self.is_thread_loaded(thread_id) {
            return Ok(());
        }
        self.resume_thread(thread_id, approval_policy)
    }

    pub(super) fn call_method(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("codex app-server is not connected".into());
        }
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let pair = Arc::new((Mutex::new(None), Condvar::new()));
        self.shared
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id,
                PendingCall {
                    pair: Arc::clone(&pair),
                },
            );

        let frame = encode_jsonrpc_request(id, method, params)?;
        if let Err(err) = self.shared.write_frame(&frame) {
            self.shared
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return Err(err);
        }

        let (lock, cvar) = &*pair;
        let deadline = Instant::now() + timeout;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        while guard.is_none() {
            let now = Instant::now();
            if now >= deadline {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                return Err(format!("codex RPC '{method}' timed out"));
            }
            let remaining = deadline.saturating_duration_since(now);
            let (next_guard, wait_res) = cvar
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_guard;
            if wait_res.timed_out() && guard.is_none() {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                return Err(format!("codex RPC '{method}' timed out"));
            }
        }
        guard
            .take()
            .unwrap_or_else(|| Err("codex RPC response missing".into()))
    }

    pub(super) fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.is_alive() {
            return Err("codex app-server is not connected".into());
        }
        let frame = encode_jsonrpc_notification(method, params)?;
        self.shared.write_frame(&frame)
    }

    pub(super) fn respond_approval(&self, request_id: &str, decision: &str) -> Result<(), String> {
        let pending = self
            .shared
            .pending_approvals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id)
            .ok_or_else(|| {
                format!("approval request '{request_id}' not found or already resolved")
            })?;

        let result_payload = map_approval_decision(decision, &pending.method)?;
        let frame = encode_jsonrpc_response(&pending.rpc_id, result_payload)?;
        self.shared.write_frame(&frame)?;
        (self.emit)(CodexEvent::ApprovalResolved {
            request_id: request_id.to_string(),
            decision: decision.to_string(),
        });
        Ok(())
    }

    pub(super) fn shutdown(&self, reason: Option<&str>) {
        let was_alive = self.shared.alive.swap(false, Ordering::SeqCst);
        self.shared.close_writer();
        self.shared
            .fail_all_pending(reason.unwrap_or("disconnected"));

        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            // Give the child a brief grace period to exit cleanly on stdin EOF, then kill + wait.
            let deadline = Instant::now() + CHILD_EXIT_GRACE;
            let mut exited = false;
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => {
                        exited = true;
                        break;
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(15)),
                    Err(_) => break,
                }
            }
            if !exited {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        if let Some(handle) = self
            .reader_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }
        if let Some(handle) = self
            .stderr_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }

        if was_alive {
            (self.emit)(CodexEvent::ConnectionState {
                connected: false,
                workspace_root: Some(self.workspace_root.to_string_lossy().into_owned()),
                server_version: None,
                reason: reason.map(str::to_string),
            });
        }
    }
}

impl Drop for CodexSession {
    fn drop(&mut self) {
        self.shutdown(None);
    }
}
