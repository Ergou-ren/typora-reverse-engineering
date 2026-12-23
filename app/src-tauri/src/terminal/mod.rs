//! Local PTY terminal session service (ADR 0010, Issue #161).
//!
//! Responsibilities:
//! - Cross-platform PTY management via `portable-pty` (macOS/Linux POSIX PTY,
//!   Windows ConPTY) with default login shell & UTF-8 locale configuration.
//! - Per-session 1 MiB circular replay buffer (`ByteRingBuffer`) for lossless
//!   `terminal_attach` on card remount / split layout changes.
//! - ~16ms coalesced output batching (64 KiB cap) over a bounded `sync_channel`
//!   for kernel-level backpressure during high-throughput output storms.
//! - 3-layer anti-ghost-process guarantee (`ProcessGuard`) + foreground process
//!   detection (`tcgetpgrp` on Unix, Job Object active process count on Windows).

mod process_guard;
pub mod ring_buffer;
pub mod ssh_config;
pub mod ssh_hosts;

use crate::terminal::process_guard::{spawn_pty_command, ProcessGuard, ShellCommandSpec};
use crate::terminal::ring_buffer::ByteRingBuffer;
use crate::terminal::ssh_config::{
    validate_display_label, validate_ssh_alias, validate_ssh_host, validate_ssh_port,
    validate_ssh_user,
};
use portable_pty::{native_pty_system, Child, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::State;

pub const DEFAULT_COLS: u16 = 80;
pub const DEFAULT_ROWS: u16 = 24;
pub const MIN_COLS: u16 = 2;
pub const MAX_COLS: u16 = 500;
pub const MIN_ROWS: u16 = 1;
pub const MAX_ROWS: u16 = 200;

/// Single-write payload cap (1 MiB) to guard IPC & memory against pathological writes.
pub const MAX_WRITE_BYTES: usize = 1024 * 1024;

const READ_CHUNK_BYTES: usize = 4096;
const MAX_BATCH_BYTES: usize = 64 * 1024;
const BATCH_WINDOW: Duration = Duration::from_millis(16);
const BACKPRESSURE_QUEUE_CAPACITY: usize = 32;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSpawnOptions {
    pub cwd: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    /// Active UI polarity (`"light"` or `"dark"`); whitelisted into `COLORFGBG`
    /// (`0;15` / `15;0`) so CLI tools (p10k, vim, bat, delta, fzf) match Pica's theme.
    pub color_scheme: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TerminalSessionKind {
    Local,
    Ssh,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SshTargetInput {
    #[serde(rename_all = "camelCase")]
    Alias { alias: String },
    #[serde(rename_all = "camelCase")]
    Direct {
        host: String,
        #[serde(default)]
        user: Option<String>,
        #[serde(default)]
        port: Option<u32>,
        #[serde(default)]
        label: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshSpawnOptions {
    pub target: SshTargetInput,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    #[serde(default)]
    pub color_scheme: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionInfo {
    pub session_id: String,
    pub session_kind: TerminalSessionKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssh_target: Option<String>,
    pub title: String,
    pub cwd: String,
    pub shell: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalOutputEvent {
    #[serde(rename_all = "camelCase")]
    Data { data_base64: String },
    #[serde(rename_all = "camelCase")]
    Exit { exit_code: Option<i32> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachResult {
    pub session_id: String,
    pub snapshot_base64: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalForegroundInfo {
    pub has_foreground_process: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_name: Option<String>,
}

#[derive(Clone)]
pub(crate) enum OutputSink {
    Tauri(Channel<TerminalOutputEvent>),
    #[cfg(test)]
    Callback(Arc<dyn Fn(TerminalOutputEvent) + Send + Sync>),
}

impl OutputSink {
    fn send(&self, event: TerminalOutputEvent) {
        match self {
            OutputSink::Tauri(ch) => {
                let _ = ch.send(event);
            }
            #[cfg(test)]
            OutputSink::Callback(cb) => cb(event),
        }
    }
}

struct SessionMeta {
    running: bool,
    exit_code: Option<i32>,
    cols: u16,
    rows: u16,
}

struct OutputState {
    ring: ByteRingBuffer,
    sink: Option<OutputSink>,
}

struct TerminalSession {
    id: String,
    session_kind: TerminalSessionKind,
    ssh_target: Option<String>,
    title: String,
    cwd: String,
    shell: String,
    shell_pid: Option<u32>,
    killing: AtomicBool,
    meta: Mutex<SessionMeta>,
    output: Mutex<OutputState>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    child: Mutex<Option<Box<dyn Child + Send + Sync>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    guard: Mutex<ProcessGuard>,
}

impl TerminalSession {
    fn info(&self) -> TerminalSessionInfo {
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        TerminalSessionInfo {
            session_id: self.id.clone(),
            session_kind: self.session_kind,
            ssh_target: self.ssh_target.clone(),
            title: self.title.clone(),
            cwd: self.cwd.clone(),
            shell: self.shell.clone(),
            running: meta.running,
            exit_code: meta.exit_code,
            cols: meta.cols,
            rows: meta.rows,
        }
    }

    fn write(&self, data: &[u8]) -> Result<(), String> {
        if data.len() > MAX_WRITE_BYTES {
            return Err(format!(
                "terminal write exceeds {} byte limit (got {} bytes)",
                MAX_WRITE_BYTES,
                data.len()
            ));
        }
        if data.is_empty() {
            return Ok(());
        }
        let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let Some(writer) = writer_guard.as_mut() else {
            return Err(format!("terminal session `{}` is not writable", self.id));
        };
        writer
            .write_all(data)
            .map_err(|e| format!("terminal write failed: {e}"))?;
        writer
            .flush()
            .map_err(|e| format!("terminal flush failed: {e}"))?;
        Ok(())
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let (cols, rows) = clamp_pty_size(cols, rows);
        {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let Some(master) = master_guard.as_ref() else {
                return Err(format!("terminal session `{}` is closed", self.id));
            };
            master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| format!("terminal resize failed: {e}"))?;
        }
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.cols = cols;
        meta.rows = rows;
        Ok(())
    }

    fn attach(&self, sink: OutputSink) -> TerminalAttachResult {
        // Hold `output` while snapshotting the ring buffer and installing the new
        // sink so live batches cannot slip between snapshot and stream handover.
        let snapshot = {
            let mut out = self.output.lock().unwrap_or_else(|e| e.into_inner());
            let snap = out.ring.utf8_safe_snapshot();
            out.sink = Some(sink);
            snap
        };
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        TerminalAttachResult {
            session_id: self.id.clone(),
            snapshot_base64: encode_base64(&snapshot),
            running: meta.running,
            exit_code: meta.exit_code,
            cols: meta.cols,
            rows: meta.rows,
        }
    }

    fn has_foreground_process(&self) -> TerminalForegroundInfo {
        let running = self.meta.lock().unwrap_or_else(|e| e.into_inner()).running;
        if !running {
            return TerminalForegroundInfo {
                has_foreground_process: false,
                process_name: None,
            };
        }
        // For SSH sessions the direct child process IS `ssh` itself (ADR 0018 §2.1):
        // closing an active SSH session always requires confirmation, while an
        // already-disconnected session (`running == false`) closes silently.
        if self.session_kind == TerminalSessionKind::Ssh {
            return TerminalForegroundInfo {
                has_foreground_process: true,
                process_name: Some("ssh".to_string()),
            };
        }
        let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
        let Some(master) = master_guard.as_deref() else {
            return TerminalForegroundInfo {
                has_foreground_process: false,
                process_name: None,
            };
        };
        let guard = self.guard.lock().unwrap_or_else(|e| e.into_inner());
        let status = guard.has_foreground_process(master, self.shell_pid);
        TerminalForegroundInfo {
            has_foreground_process: status.has_foreground_process,
            process_name: status.process_name,
        }
    }

    fn push_and_emit_batch(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let sink = {
            let mut out = self.output.lock().unwrap_or_else(|e| e.into_inner());
            out.ring.push(bytes);
            out.sink.clone()
        };
        if let Some(sink) = sink {
            sink.send(TerminalOutputEvent::Data {
                data_base64: encode_base64(bytes),
            });
        }
    }

    /// Called by the output pump when the PTY reader hits EOF (e.g. user ran `exit`).
    ///
    /// Never holds `self.child` across a blocking `wait()`: polls `try_wait()`
    /// under brief lock intervals while re-checking `self.killing` so `terminate()`
    /// can never deadlock waiting for `self.child`.
    fn on_reader_eof(&self) {
        if self.killing.load(Ordering::SeqCst) {
            return;
        }

        let mut exit_code: Option<i32> = None;
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if self.killing.load(Ordering::SeqCst) {
                return;
            }
            let done = {
                let mut child_guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
                if self.killing.load(Ordering::SeqCst) {
                    return;
                }
                match child_guard.as_mut() {
                    Some(child) => match child.try_wait() {
                        Ok(Some(status)) => {
                            exit_code = Some(status.exit_code() as i32);
                            child_guard.take();
                            true
                        }
                        Ok(None) => false,
                        Err(_) => {
                            child_guard.take();
                            true
                        }
                    },
                    None => true,
                }
            };
            if done || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        if self.killing.load(Ordering::SeqCst) {
            return;
        }

        // Close writer so future writes immediately fail cleanly.
        {
            let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            writer_guard.take();
        }

        let final_code = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.running = false;
            if exit_code.is_some() {
                meta.exit_code = exit_code;
            }
            meta.exit_code
        };

        if !self.killing.load(Ordering::SeqCst) {
            let sink = self
                .output
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .sink
                .clone();
            if let Some(sink) = sink {
                sink.send(TerminalOutputEvent::Exit {
                    exit_code: final_code,
                });
            }
        }
    }

    /// Layer 1 termination: kills the entire process tree, synchronously reaps
    /// the child (zero zombies), and closes PTY descriptors.
    fn terminate(&self) {
        self.killing.store(true, Ordering::SeqCst);

        // Detach sink first so the batcher thread stops IPC sends and drains fast.
        {
            let mut out = self.output.lock().unwrap_or_else(|e| e.into_inner());
            out.sink = None;
        }

        // Lock order: child -> master -> guard -> writer -> meta.
        // IMPORTANT: Terminate & reap the child BEFORE dropping `writer`!
        // `portable-pty`'s `UnixMasterWriter::drop` writes `\n + VEOF` to the
        // master fd; if the child is still alive and flooding output while
        // `pty-read` stopped on `killing == true`, PTY ECHO can block that
        // drop write forever. Killing the child first closes the slave end so
        // `writer` drops instantaneously.
        let exit_code = {
            let mut child_guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
            let mut master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let mut guard = self.guard.lock().unwrap_or_else(|e| e.into_inner());

            let master_ref = master_guard.as_ref().map(|m| m.as_ref() as &dyn MasterPty);
            // Flush kernel PTY queues & set O_NONBLOCK BEFORE signaling/reaping
            // so a flooding child cannot stall in kernel `ttywait()` during exit
            // and `UnixMasterWriter::drop` cannot block on PTY ECHO.
            ProcessGuard::prepare_master_for_close(master_ref);

            let code = if let Some(mut child) = child_guard.take() {
                guard.terminate_and_reap(&mut child, self.shell_pid, master_ref)
            } else {
                None
            };
            // Drop PTY master fd to wake any blocked reader thread with EOF.
            master_guard.take();
            code
        };

        // Now that the child is dead and the shared PTY fd is flushed + non-blocking,
        // dropping `writer` completes instantaneously.
        {
            let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            writer_guard.take();
        }

        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        meta.running = false;
        if exit_code.is_some() {
            meta.exit_code = exit_code;
        }
    }
}

struct TerminalManagerInner {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<String, Arc<TerminalSession>>>,
}

impl TerminalManagerInner {
    fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn next_session_id(&self) -> String {
        let n = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("term-{n}")
    }

    fn get(&self, session_id: &str) -> Result<Arc<TerminalSession>, String> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get(session_id)
            .cloned()
            .ok_or_else(|| format!("terminal session not found: {session_id}"))
    }

    fn spawn_with_spec(
        &self,
        spec: ShellCommandSpec,
        cols: u16,
        rows: u16,
        sink: OutputSink,
    ) -> Result<TerminalSessionInfo, String> {
        self.spawn_with_spec_metadata(
            spec,
            cols,
            rows,
            sink,
            TerminalSessionKind::Local,
            None,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_with_spec_metadata(
        &self,
        spec: ShellCommandSpec,
        cols: u16,
        rows: u16,
        sink: OutputSink,
        session_kind: TerminalSessionKind,
        title_override: Option<String>,
        ssh_target: Option<String>,
    ) -> Result<TerminalSessionInfo, String> {
        let (cols, rows) = clamp_pty_size(cols, rows);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("failed to open PTY: {e}"))?;

        // Ensure master fd carries FD_CLOEXEC BEFORE spawning the child (Layer 2).
        ProcessGuard::prepare_master(pair.master.as_ref())?;

        let child = spawn_pty_command(&pair, &spec)?;
        let shell_pid = child.process_id();
        let guard = ProcessGuard::attach_child(pair.master.as_ref(), child.as_ref())?;

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("failed to take PTY writer: {e}"))?;

        let session_id = self.next_session_id();
        let title = title_override.unwrap_or_else(|| derive_session_title(&spec.program));
        let cwd_str = spec.cwd.to_string_lossy().into_owned();
        let shell_str = spec.program.clone();

        let session = Arc::new(TerminalSession {
            id: session_id.clone(),
            session_kind,
            ssh_target,
            title,
            cwd: cwd_str,
            shell: shell_str,
            shell_pid,
            killing: AtomicBool::new(false),
            meta: Mutex::new(SessionMeta {
                running: true,
                exit_code: None,
                cols,
                rows,
            }),
            output: Mutex::new(OutputState {
                ring: ByteRingBuffer::with_default_capacity(),
                sink: Some(sink),
            }),
            writer: Mutex::new(Some(writer)),
            child: Mutex::new(Some(child)),
            master: Mutex::new(Some(pair.master)),
            guard: Mutex::new(guard),
        });

        let info = session.info();
        {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(session_id.clone(), Arc::clone(&session));
        }

        // Drop `pair.slave` explicitly now that the child owns its slave descriptors.
        drop(pair.slave);

        start_output_pipeline(Arc::clone(&session), reader);
        Ok(info)
    }

    pub(crate) fn spawn(
        &self,
        opts: TerminalSpawnOptions,
        sink: OutputSink,
    ) -> Result<TerminalSessionInfo, String> {
        let cols = opts.cols.unwrap_or(DEFAULT_COLS);
        let rows = opts.rows.unwrap_or(DEFAULT_ROWS);
        let cwd = resolve_cwd(opts.cwd.as_deref());
        let (program, args) = resolve_default_shell();
        let env = build_shell_env(opts.color_scheme.as_deref());
        let spec = ShellCommandSpec {
            program,
            args,
            cwd,
            env,
        };
        self.spawn_with_spec(spec, cols, rows, sink)
    }

    pub(crate) fn spawn_ssh(
        &self,
        opts: SshSpawnOptions,
        sink: OutputSink,
    ) -> Result<TerminalSessionInfo, String> {
        let (args, title, ssh_target) = build_ssh_args(&opts.target)?;
        let program = resolve_ssh_binary()?;
        let cols = opts.cols.unwrap_or(DEFAULT_COLS);
        let rows = opts.rows.unwrap_or(DEFAULT_ROWS);
        let cwd = resolve_cwd(None);
        let env = build_shell_env(opts.color_scheme.as_deref());
        let spec = ShellCommandSpec {
            program,
            args,
            cwd,
            env,
        };
        self.spawn_with_spec_metadata(
            spec,
            cols,
            rows,
            sink,
            TerminalSessionKind::Ssh,
            Some(title),
            Some(ssh_target),
        )
    }

    pub(crate) fn attach(
        &self,
        session_id: &str,
        sink: OutputSink,
    ) -> Result<TerminalAttachResult, String> {
        let session = self.get(session_id)?;
        Ok(session.attach(sink))
    }

    pub(crate) fn write(&self, session_id: &str, data: &str) -> Result<(), String> {
        let session = self.get(session_id)?;
        session.write(data.as_bytes())
    }

    pub(crate) fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let session = self.get(session_id)?;
        session.resize(cols, rows)
    }

    pub(crate) fn has_foreground_process(
        &self,
        session_id: &str,
    ) -> Result<TerminalForegroundInfo, String> {
        let session = self.get(session_id)?;
        Ok(session.has_foreground_process())
    }

    pub(crate) fn kill(&self, session_id: &str) -> Result<(), String> {
        let removed = {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(session_id)
        };
        if let Some(session) = removed {
            session.terminate();
        }
        Ok(())
    }

    pub(crate) fn list(&self) -> Vec<TerminalSessionInfo> {
        let sessions: Vec<Arc<TerminalSession>> = {
            let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.values().cloned().collect()
        };
        let mut out: Vec<TerminalSessionInfo> = sessions.iter().map(|s| s.info()).collect();
        out.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        out
    }

    pub(crate) fn kill_all(&self) {
        let sessions: Vec<Arc<TerminalSession>> = {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, s)| s).collect()
        };
        for session in sessions {
            session.terminate();
        }
    }
}

/// Tauri managed state holding all local PTY terminal sessions.
///
/// Implements `Drop` as the final Layer 1 backstop so every session is
/// terminated and reaped even if `RunEvent::Exit` is skipped.
pub struct TerminalManager {
    inner: Arc<TerminalManagerInner>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(TerminalManagerInner::new()),
        }
    }

    /// Terminates and reaps all active sessions synchronously.
    pub fn kill_all(&self) {
        self.inner.kill_all();
    }
}

impl Drop for TerminalManager {
    fn drop(&mut self) {
        self.inner.kill_all();
    }
}

/// One-shot Windows ConPTY startup handshake filter.
///
/// `portable-pty 0.9.0` creates ConPTY with `PSUEDOCONSOLE_INHERIT_CURSOR`, so
/// ConPTY immediately emits a single `ESC [ 6 n` (Device Status Report) and
/// blocks all subsequent output until the host responds with `ESC [ 1 ; 1 R`.
/// Stripping that initial query before it enters the 1 MiB ring buffer both
/// unblocks headless/non-xterm consumers and prevents `terminal_attach` replays
/// from re-triggering spurious `\x1b[1;1R` replies in xterm.js.
#[cfg(any(windows, test))]
struct ConPtyStartupHandshake {
    pending: bool,
    carry: Vec<u8>,
    scanned: usize,
}

#[cfg(any(windows, test))]
impl ConPtyStartupHandshake {
    const DSR_QUERY: &'static [u8] = b"\x1b[6n";
    #[cfg(windows)]
    const CPR_REPLY: &'static [u8] = b"\x1b[1;1R";
    const MAX_SCAN_BYTES: usize = 4096;

    fn new() -> Self {
        Self {
            pending: true,
            carry: Vec::new(),
            scanned: 0,
        }
    }

    fn process(&mut self, chunk: &[u8]) -> (Vec<u8>, bool) {
        if !self.pending {
            return (chunk.to_vec(), false);
        }

        let mut buf = Vec::with_capacity(self.carry.len() + chunk.len());
        buf.extend_from_slice(&self.carry);
        buf.extend_from_slice(chunk);
        self.carry.clear();

        if let Some(pos) = buf
            .windows(Self::DSR_QUERY.len())
            .position(|w| w == Self::DSR_QUERY)
        {
            self.pending = false;
            let mut stripped = Vec::with_capacity(buf.len() - Self::DSR_QUERY.len());
            stripped.extend_from_slice(&buf[..pos]);
            stripped.extend_from_slice(&buf[pos + Self::DSR_QUERY.len()..]);
            return (stripped, true);
        }

        self.scanned = self.scanned.saturating_add(chunk.len());
        if self.scanned >= Self::MAX_SCAN_BYTES {
            self.pending = false;
            return (buf, false);
        }

        // Hold back a trailing partial prefix of `\x1b[6n` (1..=3 bytes) across reads.
        for prefix_len in (1..Self::DSR_QUERY.len()).rev() {
            if buf.len() >= prefix_len && buf.ends_with(&Self::DSR_QUERY[..prefix_len]) {
                let split = buf.len() - prefix_len;
                self.carry.extend_from_slice(&buf[split..]);
                buf.truncate(split);
                break;
            }
        }

        (buf, false)
    }
}

/// Spawns the reader + ~16ms coalescing batcher pipeline connected by a bounded
/// `sync_channel` so high-volume output applies kernel-level backpressure.
fn start_output_pipeline(session: Arc<TerminalSession>, mut reader: Box<dyn Read + Send>) {
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(BACKPRESSURE_QUEUE_CAPACITY);

    let reader_session = Arc::clone(&session);
    let _ = std::thread::Builder::new()
        .name(format!("pty-read-{}", session.id))
        .spawn(move || {
            let mut buf = [0u8; READ_CHUNK_BYTES];
            #[cfg(windows)]
            let mut conpty_handshake = ConPtyStartupHandshake::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if reader_session.killing.load(Ordering::Relaxed) {
                            break;
                        }
                        #[cfg(windows)]
                        let payload = {
                            let (filtered, reply_cpr) = conpty_handshake.process(&buf[..n]);
                            if reply_cpr {
                                let _ = reader_session.write(ConPtyStartupHandshake::CPR_REPLY);
                            }
                            if filtered.is_empty() {
                                continue;
                            }
                            filtered
                        };
                        #[cfg(not(windows))]
                        let payload = buf[..n].to_vec();

                        if tx.send(payload).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });

    let batch_session = Arc::clone(&session);
    let _ = std::thread::Builder::new()
        .name(format!("pty-batch-{}", session.id))
        .spawn(move || {
            let mut batch: Vec<u8> = Vec::with_capacity(MAX_BATCH_BYTES);
            let mut last_flush = Instant::now() - BATCH_WINDOW;

            while let Ok(chunk) = rx.recv() {
                if batch_session.killing.load(Ordering::Relaxed) {
                    // Drain fast without sleeping so the reader exits immediately.
                    continue;
                }

                batch.extend_from_slice(&chunk);

                // Drain immediately available chunks up to `MAX_BATCH_BYTES`.
                while batch.len() < MAX_BATCH_BYTES {
                    match rx.try_recv() {
                        Ok(more) => batch.extend_from_slice(&more),
                        Err(_) => break,
                    }
                }

                // Coalesce burst output into ~16ms frames while keeping interactive
                // echo after idle latency-free (`last_flush.elapsed() >= BATCH_WINDOW`).
                while batch.len() < MAX_BATCH_BYTES
                    && !batch_session.killing.load(Ordering::Relaxed)
                {
                    let elapsed = last_flush.elapsed();
                    if elapsed >= BATCH_WINDOW {
                        break;
                    }
                    let wait = BATCH_WINDOW - elapsed;
                    match rx.recv_timeout(wait) {
                        Ok(more) => batch.extend_from_slice(&more),
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }

                // Split oversized batches so every single IPC frame stays <= 64 KiB.
                let mut offset = 0usize;
                while offset < batch.len() {
                    let end = (offset + MAX_BATCH_BYTES).min(batch.len());
                    batch_session.push_and_emit_batch(&batch[offset..end]);
                    offset = end;
                }
                batch.clear();
                last_flush = Instant::now();
            }

            if !batch_session.killing.load(Ordering::SeqCst) {
                batch_session.on_reader_eof();
            }
        });

    // Windows ConPTY does not close the output pipe (delivering EOF to `pty-read`)
    // when the child process exits naturally until `MasterPty` (`HPCON`) is dropped
    // and `ClosePseudoConsole` runs. Poll `child.try_wait()` without holding any
    // lock across sleep so natural exits (e.g. `exit` or SSH disconnect) flush
    // remaining output, release `HPCON`, and trigger `on_reader_eof()` cleanly.
    #[cfg(windows)]
    {
        let exit_session = Arc::clone(&session);
        let _ = std::thread::Builder::new()
            .name(format!("pty-exit-{}", session.id))
            .spawn(move || loop {
                if exit_session.killing.load(Ordering::SeqCst) {
                    return;
                }
                let exited: Option<Option<i32>> = {
                    let mut child_guard =
                        exit_session.child.lock().unwrap_or_else(|e| e.into_inner());
                    if exit_session.killing.load(Ordering::SeqCst) {
                        return;
                    }
                    match child_guard.as_mut() {
                        Some(child) => match child.try_wait() {
                            Ok(Some(status)) => {
                                child_guard.take();
                                Some(Some(status.exit_code() as i32))
                            }
                            Ok(None) => None,
                            Err(_) => {
                                child_guard.take();
                                Some(None)
                            }
                        },
                        None => return,
                    }
                };
                if let Some(code) = exited {
                    if exit_session.killing.load(Ordering::SeqCst) {
                        return;
                    }
                    if let Some(c) = code {
                        let mut meta = exit_session.meta.lock().unwrap_or_else(|e| e.into_inner());
                        meta.exit_code = Some(c);
                    }
                    // Take handles under short locks and drop them OUTSIDE locks so
                    // `ClosePseudoConsole` can flush output to `pty-read` without
                    // ever blocking `terminate()` or `resize()`.
                    let master = {
                        let mut master_guard = exit_session
                            .master
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        master_guard.take()
                    };
                    let writer = {
                        let mut writer_guard = exit_session
                            .writer
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        writer_guard.take()
                    };
                    drop(writer);
                    drop(master);
                    return;
                }
                std::thread::sleep(Duration::from_millis(30));
            });
    }
}

pub fn clamp_pty_size(cols: u16, rows: u16) -> (u16, u16) {
    (
        cols.clamp(MIN_COLS, MAX_COLS),
        rows.clamp(MIN_ROWS, MAX_ROWS),
    )
}

fn derive_session_title(shell: &str) -> String {
    Path::new(shell)
        .file_stem()
        .or_else(|| Path::new(shell).file_name())
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("shell")
        .to_string()
}

pub fn resolve_cwd(requested: Option<&str>) -> PathBuf {
    resolve_cwd_with_home(requested, home_dir_from_env())
}

fn resolve_cwd_with_home(requested: Option<&str>, home: Option<PathBuf>) -> PathBuf {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return p;
            }
        }
    }

    if let Some(home) = home {
        if home.is_dir() {
            return home;
        }
    }

    if let Ok(cur) = std::env::current_dir() {
        if cur.is_dir() {
            return cur;
        }
    }

    #[cfg(unix)]
    {
        PathBuf::from("/")
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(".")
    }
}

pub(crate) fn home_dir_from_env() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file() && (meta.permissions().mode() & 0o111) != 0,
        Err(_) => false,
    }
}

#[cfg(unix)]
fn resolve_unix_shell(env_shell: Option<&str>) -> (String, Vec<String>) {
    if let Some(candidate) = env_shell.map(str::trim).filter(|s| !s.is_empty()) {
        let path = Path::new(candidate);
        if path.is_absolute() && is_executable_file(path) {
            return (candidate.to_string(), vec!["-l".to_string()]);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if is_executable_file(Path::new("/bin/zsh")) {
            return ("/bin/zsh".to_string(), vec!["-l".to_string()]);
        }
    }

    ("/bin/sh".to_string(), vec!["-l".to_string()])
}

#[cfg(windows)]
fn find_in_path(exe: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    for dir in std::env::split_paths(path_var) {
        let candidate = dir.join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(windows)]
fn resolve_windows_shell(
    path_var: Option<&std::ffi::OsStr>,
    comspec: Option<&str>,
) -> (String, Vec<String>) {
    if let Some(pwsh) = find_in_path("pwsh.exe", path_var) {
        return (
            pwsh.to_string_lossy().into_owned(),
            vec!["-NoLogo".to_string()],
        );
    }
    if let Some(ps) = find_in_path("powershell.exe", path_var) {
        return (
            ps.to_string_lossy().into_owned(),
            vec!["-NoLogo".to_string()],
        );
    }
    if let Some(spec) = comspec.map(str::trim).filter(|s| !s.is_empty()) {
        if Path::new(spec).is_file() {
            return (spec.to_string(), Vec::new());
        }
    }
    ("cmd.exe".to_string(), Vec::new())
}

pub fn resolve_default_shell() -> (String, Vec<String>) {
    #[cfg(unix)]
    {
        let env_shell = std::env::var("SHELL").ok();
        resolve_unix_shell(env_shell.as_deref())
    }
    #[cfg(windows)]
    {
        let path_var = std::env::var_os("PATH");
        let comspec = std::env::var("COMSPEC").ok();
        resolve_windows_shell(path_var.as_deref(), comspec.as_deref())
    }
}

#[cfg(unix)]
fn has_utf8_locale(val: Option<&str>) -> bool {
    val.is_some_and(|s| {
        let lower = s.to_ascii_lowercase();
        lower.contains("utf-8") || lower.contains("utf8")
    })
}

fn resolve_colorfgbg(color_scheme: Option<&str>) -> Option<&'static str> {
    match color_scheme {
        Some("light") => Some("0;15"),
        Some("dark") => Some("15;0"),
        _ => None,
    }
}

fn build_shell_env_from(
    lang: Option<&str>,
    lc_all: Option<&str>,
    lc_ctype: Option<&str>,
    color_scheme: Option<&str>,
) -> Vec<(String, String)> {
    let mut env = vec![
        ("TERM".to_string(), "xterm-256color".to_string()),
        ("COLORTERM".to_string(), "truecolor".to_string()),
    ];

    if let Some(colorfgbg) = resolve_colorfgbg(color_scheme) {
        env.push(("COLORFGBG".to_string(), colorfgbg.to_string()));
    }

    #[cfg(unix)]
    {
        let already_utf8 =
            has_utf8_locale(lc_all) || has_utf8_locale(lc_ctype) || has_utf8_locale(lang);
        if !already_utf8 {
            #[cfg(target_os = "macos")]
            let fallback = "en_US.UTF-8";
            #[cfg(not(target_os = "macos"))]
            let fallback = "C.UTF-8";
            env.push(("LANG".to_string(), fallback.to_string()));
        }
    }

    #[cfg(not(unix))]
    {
        let _ = (lang, lc_all, lc_ctype);
    }

    env
}

fn build_shell_env(color_scheme: Option<&str>) -> Vec<(String, String)> {
    let lang = std::env::var("LANG").ok();
    let lc_all = std::env::var("LC_ALL").ok();
    let lc_ctype = std::env::var("LC_CTYPE").ok();
    build_shell_env_from(
        lang.as_deref(),
        lc_all.as_deref(),
        lc_ctype.as_deref(),
        color_scheme,
    )
}

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard RFC 4648 base64 encoder (zero external crate overhead).
pub fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(BASE64_TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(BASE64_TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64_TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Builds validated, option-injection-safe OpenSSH argv array (ADR 0018 §2.1).
/// Returns `(args, display_title, ssh_target_label)`.
pub fn build_ssh_args(target: &SshTargetInput) -> Result<(Vec<String>, String, String), String> {
    match target {
        SshTargetInput::Alias { alias } => {
            let clean_alias = validate_ssh_alias(alias)?;
            Ok((
                vec!["--".to_string(), clean_alias.clone()],
                clean_alias.clone(),
                clean_alias,
            ))
        }
        SshTargetInput::Direct {
            host,
            user,
            port,
            label,
        } => {
            let clean_host = validate_ssh_host(host)?;
            let clean_user = match user.as_deref().filter(|s| !s.is_empty()) {
                Some(u) => Some(validate_ssh_user(u)?),
                None => None,
            };
            let clean_port = match port {
                Some(p) => Some(validate_ssh_port(*p)?),
                None => None,
            };

            let mut args = Vec::with_capacity(4);
            if let Some(p) = clean_port {
                args.push("-p".to_string());
                args.push(p.to_string());
            }
            args.push("--".to_string());
            let dest = match clean_user {
                Some(u) => format!("{u}@{clean_host}"),
                None => clean_host,
            };
            args.push(dest.clone());

            let target_label = match clean_port {
                Some(p) => format!("{dest}:{p}"),
                None => dest,
            };
            let title = match label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(l) => validate_display_label(l, "SSH session label")?,
                None => target_label.clone(),
            };
            Ok((args, title, target_label))
        }
    }
}

#[cfg(unix)]
fn find_executable_in_path(exe: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    for dir in std::env::split_paths(path_var) {
        let candidate = dir.join(exe);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Resolves the system OpenSSH client binary without invoking any shell.
pub fn resolve_ssh_binary() -> Result<String, String> {
    resolve_ssh_binary_with(std::env::var_os("PATH").as_deref())
}

fn resolve_ssh_binary_with(path_var: Option<&std::ffi::OsStr>) -> Result<String, String> {
    #[cfg(unix)]
    {
        if let Some(found) = find_executable_in_path("ssh", path_var) {
            return Ok(found.to_string_lossy().into_owned());
        }
        let fallback = Path::new("/usr/bin/ssh");
        if is_executable_file(fallback) {
            return Ok(fallback.to_string_lossy().into_owned());
        }
    }
    #[cfg(windows)]
    {
        if let Some(found) = find_in_path("ssh.exe", path_var) {
            return Ok(found.to_string_lossy().into_owned());
        }
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let fallback = PathBuf::from(sys_root)
            .join("System32")
            .join("OpenSSH")
            .join("ssh.exe");
        if fallback.is_file() {
            return Ok(fallback.to_string_lossy().into_owned());
        }
    }
    Err(
        "OpenSSH client (ssh) was not found on this system. Please install OpenSSH and ensure `ssh` is available in PATH."
            .to_string(),
    )
}

// ---- Tauri IPC Commands ----

#[tauri::command]
pub async fn terminal_spawn(
    manager: State<'_, TerminalManager>,
    opts: TerminalSpawnOptions,
    on_output: Channel<TerminalOutputEvent>,
) -> Result<TerminalSessionInfo, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.spawn(opts, OutputSink::Tauri(on_output)))
        .await
        .map_err(|e| format!("terminal spawn task failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_spawn_ssh(
    manager: State<'_, TerminalManager>,
    opts: SshSpawnOptions,
    on_output: Channel<TerminalOutputEvent>,
) -> Result<TerminalSessionInfo, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || {
        inner.spawn_ssh(opts, OutputSink::Tauri(on_output))
    })
    .await
    .map_err(|e| format!("terminal ssh spawn task failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_attach(
    manager: State<'_, TerminalManager>,
    session_id: String,
    on_output: Channel<TerminalOutputEvent>,
) -> Result<TerminalAttachResult, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || {
        inner.attach(&session_id, OutputSink::Tauri(on_output))
    })
    .await
    .map_err(|e| format!("terminal attach task failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_write(
    manager: State<'_, TerminalManager>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.write(&session_id, &data))
        .await
        .map_err(|e| format!("terminal write task failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_resize(
    manager: State<'_, TerminalManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.resize(&session_id, cols, rows))
        .await
        .map_err(|e| format!("terminal resize task failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_has_foreground_process(
    manager: State<'_, TerminalManager>,
    session_id: String,
) -> Result<TerminalForegroundInfo, String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.has_foreground_process(&session_id))
        .await
        .map_err(|e| format!("terminal foreground check failed: {e}"))?
}

#[tauri::command]
pub async fn terminal_kill(
    manager: State<'_, TerminalManager>,
    session_id: String,
) -> Result<(), String> {
    let inner = Arc::clone(&manager.inner);
    tauri::async_runtime::spawn_blocking(move || inner.kill(&session_id))
        .await
        .map_err(|e| format!("terminal kill task failed: {e}"))?
}

#[tauri::command]
pub fn terminal_list(manager: State<'_, TerminalManager>) -> Vec<TerminalSessionInfo> {
    manager.inner.list()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Condvar;

    fn decode_base64(input: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len() * 3 / 4);
        let bytes: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
        for chunk in bytes.chunks(4) {
            let val = |b: u8| -> u8 {
                match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => 0,
                }
            };
            let v0 = val(chunk[0]) as u32;
            let v1 = val(chunk[1]) as u32;
            let v2 = if chunk.len() > 2 && chunk[2] != b'=' {
                val(chunk[2]) as u32
            } else {
                0
            };
            let v3 = if chunk.len() > 3 && chunk[3] != b'=' {
                val(chunk[3]) as u32
            } else {
                0
            };
            let triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
            out.push(((triple >> 16) & 0xFF) as u8);
            if chunk.len() > 2 && chunk[2] != b'=' {
                out.push(((triple >> 8) & 0xFF) as u8);
            }
            if chunk.len() > 3 && chunk[3] != b'=' {
                out.push((triple & 0xFF) as u8);
            }
        }
        out
    }

    struct OutputCollector {
        state: Mutex<(Vec<u8>, Option<Option<i32>>)>,
        cvar: Condvar,
    }

    impl OutputCollector {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                state: Mutex::new((Vec::new(), None)),
                cvar: Condvar::new(),
            })
        }

        fn sink(self: &Arc<Self>) -> OutputSink {
            let this = Arc::clone(self);
            OutputSink::Callback(Arc::new(move |ev| {
                let mut guard = this.state.lock().unwrap();
                match ev {
                    TerminalOutputEvent::Data { data_base64 } => {
                        guard.0.extend_from_slice(&decode_base64(&data_base64));
                    }
                    TerminalOutputEvent::Exit { exit_code } => {
                        guard.1 = Some(exit_code);
                    }
                }
                this.cvar.notify_all();
            }))
        }

        fn wait_for_contains(&self, needle: &str, timeout: Duration) -> bool {
            let deadline = Instant::now() + timeout;
            let mut guard = self.state.lock().unwrap();
            loop {
                if String::from_utf8_lossy(&guard.0).contains(needle) {
                    return true;
                }
                let now = Instant::now();
                if now >= deadline {
                    return false;
                }
                let (next, _) = self.cvar.wait_timeout(guard, deadline - now).unwrap();
                guard = next;
            }
        }

        fn wait_for_exit(&self, timeout: Duration) -> bool {
            let deadline = Instant::now() + timeout;
            let mut guard = self.state.lock().unwrap();
            loop {
                if guard.1.is_some() {
                    return true;
                }
                let now = Instant::now();
                if now >= deadline {
                    return false;
                }
                let (next, _) = self.cvar.wait_timeout(guard, deadline - now).unwrap();
                guard = next;
            }
        }

        fn text(&self) -> String {
            let guard = self.state.lock().unwrap();
            String::from_utf8_lossy(&guard.0).into_owned()
        }
    }

    #[cfg(unix)]
    fn is_pid_alive_or_zombie(pid: u32) -> (bool, bool) {
        // `kill(pid, 0) == 0` is true for both live and zombie processes.
        let exists = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0;
        if !exists {
            return (false, false);
        }
        // Check `ps -o stat= -p <pid>` to distinguish zombie (`Z`) from live.
        let out = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output();
        if let Ok(out) = out {
            let stat = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if stat.is_empty() {
                return (false, false);
            }
            return (true, stat.starts_with('Z'));
        }
        (true, false)
    }

    #[test]
    fn conpty_startup_handshake_strips_initial_dsr_once_including_split_reads() {
        // Exact single-chunk DSR.
        let mut h1 = ConPtyStartupHandshake::new();
        assert_eq!(h1.process(b"\x1b[6n"), (Vec::new(), true));
        // One-shot: subsequent app-emitted DSR must pass through untouched.
        assert_eq!(h1.process(b"\x1b[6n"), (b"\x1b[6n".to_vec(), false));

        // Split across two reads with surrounding text.
        let mut h2 = ConPtyStartupHandshake::new();
        assert_eq!(h2.process(b"pre\x1b["), (b"pre".to_vec(), false));
        assert_eq!(h2.process(b"6npost"), (b"post".to_vec(), true));
        assert_eq!(h2.process(b"\x1b[6n"), (b"\x1b[6n".to_vec(), false));

        // Non-DSR stream eventually disables handshake and flushes held bytes.
        let mut h3 = ConPtyStartupHandshake::new();
        let plain = vec![b'x'; ConPtyStartupHandshake::MAX_SCAN_BYTES];
        assert_eq!(h3.process(&plain), (plain.clone(), false));
        assert_eq!(h3.process(b"\x1b[6n"), (b"\x1b[6n".to_vec(), false));
    }

    #[test]
    fn base64_roundtrips_standard_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        let utf8 = "你好 Pica 🚀\x1b[32mOK\x1b[0m".as_bytes();
        assert_eq!(decode_base64(&encode_base64(utf8)), utf8);
    }

    #[test]
    fn clamps_pty_dimensions_to_safe_bounds() {
        assert_eq!(clamp_pty_size(0, 0), (MIN_COLS, MIN_ROWS));
        assert_eq!(clamp_pty_size(1, 0), (MIN_COLS, MIN_ROWS));
        assert_eq!(clamp_pty_size(9999, 9999), (MAX_COLS, MAX_ROWS));
        assert_eq!(clamp_pty_size(120, 40), (120, 40));
    }

    #[test]
    fn resolves_cwd_with_safe_fallback_to_home() {
        let tmp = std::env::temp_dir();
        let existing = resolve_cwd_with_home(tmp.to_str(), Some(PathBuf::from("/nonexistent")));
        assert_eq!(existing, tmp);

        let missing = resolve_cwd_with_home(
            Some("/definitely-does-not-exist-pica-161"),
            Some(tmp.clone()),
        );
        assert_eq!(missing, tmp);

        let blank = resolve_cwd_with_home(Some("   "), Some(tmp.clone()));
        assert_eq!(blank, tmp);
    }

    #[test]
    fn builds_shell_env_with_term_colorterm_and_utf8_locale_fallback() {
        let env_missing = build_shell_env_from(None, None, None, None);
        assert!(env_missing.contains(&("TERM".to_string(), "xterm-256color".to_string())));
        assert!(env_missing.contains(&("COLORTERM".to_string(), "truecolor".to_string())));
        assert!(!env_missing.iter().any(|(k, _)| k == "COLORFGBG"));
        #[cfg(unix)]
        assert!(env_missing
            .iter()
            .any(|(k, v)| k == "LANG" && v.contains("UTF-8")));

        let env_preserved = build_shell_env_from(Some("zh_CN.UTF-8"), None, None, None);
        assert!(!env_preserved.iter().any(|(k, _)| k == "LANG"));
    }

    #[test]
    fn builds_shell_env_with_colorfgbg_whitelist() {
        let light = build_shell_env_from(Some("en_US.UTF-8"), None, None, Some("light"));
        assert!(light.contains(&("COLORFGBG".to_string(), "0;15".to_string())));

        let dark = build_shell_env_from(Some("en_US.UTF-8"), None, None, Some("dark"));
        assert!(dark.contains(&("COLORFGBG".to_string(), "15;0".to_string())));

        for invalid in [None, Some(""), Some("auto"), Some("LIGHT"), Some("0;15")] {
            let env = build_shell_env_from(Some("en_US.UTF-8"), None, None, invalid);
            assert!(
                !env.iter().any(|(k, _)| k == "COLORFGBG"),
                "unexpected COLORFGBG for {invalid:?}: {env:?}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn resolves_unix_shell_rejecting_relative_or_nonexistent_values() {
        let (fallback, args) = resolve_unix_shell(Some("relative/zsh"));
        assert!(Path::new(&fallback).is_absolute());
        assert_eq!(args, vec!["-l"]);

        let (fallback2, _) = resolve_unix_shell(Some("/no/such/shell/pica"));
        assert!(Path::new(&fallback2).is_absolute());

        let (sh, args) = resolve_unix_shell(Some("/bin/sh"));
        assert_eq!(sh, "/bin/sh");
        assert_eq!(args, vec!["-l"]);
    }

    #[cfg(windows)]
    #[test]
    fn resolves_windows_shell_with_fallback_order() {
        let (shell, _args) = resolve_windows_shell(None, None);
        assert_eq!(shell, "cmd.exe");
    }

    #[test]
    fn rejects_oversized_write_and_unknown_session() {
        let mgr = TerminalManager::new();
        assert!(mgr.inner.write("missing", "hi").is_err());
        assert!(mgr.inner.resize("missing", 80, 24).is_err());
        assert!(mgr.inner.has_foreground_process("missing").is_err());
        // `kill` is idempotent for unknown ids.
        assert!(mgr.inner.kill("missing").is_ok());

        let collector = OutputCollector::new();
        let info = mgr
            .inner
            .spawn(
                TerminalSpawnOptions {
                    cwd: None,
                    cols: Some(80),
                    rows: Some(24),
                    color_scheme: None,
                },
                collector.sink(),
            )
            .expect("spawn default shell");
        let huge = "a".repeat(MAX_WRITE_BYTES + 1);
        let err = mgr.inner.write(&info.session_id, &huge).unwrap_err();
        assert!(err.contains("limit"));
        mgr.inner.kill(&info.session_id).expect("kill");
    }

    #[test]
    fn real_pty_spawn_echo_attach_resize_kill_leaves_zero_zombies() {
        let mgr = TerminalManager::new();
        let collector1 = OutputCollector::new();

        let info = mgr
            .inner
            .spawn(
                TerminalSpawnOptions {
                    cwd: std::env::temp_dir().to_str().map(String::from),
                    cols: Some(80),
                    rows: Some(24),
                    color_scheme: None,
                },
                collector1.sink(),
            )
            .expect("spawn shell");

        assert!(info.running);
        assert_eq!(info.cols, 80);
        assert_eq!(info.rows, 24);
        assert_eq!(mgr.inner.list().len(), 1);

        let session = mgr.inner.get(&info.session_id).unwrap();
        let shell_pid = session.shell_pid;

        #[cfg(unix)]
        {
            let master_guard = session.master.lock().unwrap();
            let fd = master_guard
                .as_ref()
                .and_then(|m| m.as_raw_fd())
                .expect("unix master raw fd");
            assert!(
                process_guard::has_cloexec(fd),
                "PTY master fd must have FD_CLOEXEC set (Layer 2)"
            );
        }

        // Write echo command and verify live output arrives through the channel.
        let token = "PICA_PTY_SMOKE_161_OK";
        #[cfg(windows)]
        let echo_cmd = format!("echo {token}\r\n");
        #[cfg(not(windows))]
        let echo_cmd = format!("echo {token}\n");

        mgr.inner
            .write(&info.session_id, &echo_cmd)
            .expect("write echo");
        assert!(
            collector1.wait_for_contains(token, Duration::from_secs(10)),
            "expected `{token}` in PTY output, got: {:?}",
            collector1.text()
        );

        // Attach a new subscriber: ring buffer snapshot must replay the previous token.
        let collector2 = OutputCollector::new();
        let attached = mgr
            .inner
            .attach(&info.session_id, collector2.sink())
            .expect("attach");
        assert!(attached.running);
        let snap_text =
            String::from_utf8_lossy(&decode_base64(&attached.snapshot_base64)).into_owned();
        assert!(
            snap_text.contains(token),
            "attach snapshot must contain previous token `{token}`, got: {snap_text:?}"
        );

        // Verify resize updates kernel PTY and metadata.
        mgr.inner.resize(&info.session_id, 132, 43).expect("resize");
        let list = mgr.inner.list();
        assert_eq!(list[0].cols, 132);
        assert_eq!(list[0].rows, 43);

        // New output after attach must stream to collector2.
        let token2 = "PICA_ATTACH_LIVE_161";
        #[cfg(windows)]
        let echo_cmd2 = format!("echo {token2}\r\n");
        #[cfg(not(windows))]
        let echo_cmd2 = format!("echo {token2}\n");

        mgr.inner
            .write(&info.session_id, &echo_cmd2)
            .expect("write echo2");
        assert!(
            collector2.wait_for_contains(token2, Duration::from_secs(10)),
            "expected `{token2}` on re-attached sink, got: {:?}",
            collector2.text()
        );

        // Kill session and verify child exited & was reaped (zero zombie).
        mgr.inner.kill(&info.session_id).expect("kill");
        assert!(mgr.inner.list().is_empty());

        #[cfg(unix)]
        if let Some(pid) = shell_pid {
            let (alive, zombie) = is_pid_alive_or_zombie(pid);
            assert!(
                !alive && !zombie,
                "shell pid {pid} must be fully exited and reaped (alive={alive}, zombie={zombie})"
            );
        }
        #[cfg(not(unix))]
        let _ = shell_pid;
    }

    #[test]
    fn detects_foreground_child_process_and_clears_after_exit() {
        let mgr = TerminalManager::new();
        let collector = OutputCollector::new();

        // Use an interactive shell with job control so `tcgetpgrp` / Job Object
        // reliably reflects the foreground child across platforms.
        #[cfg(unix)]
        let spec = {
            let (prog, _) = resolve_default_shell();
            ShellCommandSpec {
                program: prog,
                args: vec!["-i".to_string()],
                cwd: resolve_cwd(None),
                env: build_shell_env(None),
            }
        };
        #[cfg(windows)]
        let spec = ShellCommandSpec {
            program: "cmd.exe".to_string(),
            args: Vec::new(),
            cwd: resolve_cwd(None),
            env: build_shell_env(None),
        };

        let info = mgr
            .inner
            .spawn_with_spec(spec, 80, 24, collector.sink())
            .expect("spawn interactive shell");

        // Wait for shell to actually execute a command (split the token so TTY
        // command-line echo cannot prematurely match `wait_for_contains`).
        #[cfg(windows)]
        let ready_cmd = "echo PICA_FG_^READY\r\n";
        #[cfg(not(windows))]
        let ready_cmd = "printf '%s%s\\n' PICA_FG_ READY\n";
        mgr.inner.write(&info.session_id, ready_cmd).unwrap();
        assert!(collector.wait_for_contains("PICA_FG_READY", Duration::from_secs(10)));

        // Idle shell should report no foreground child process.
        std::thread::sleep(Duration::from_millis(100));
        let idle = mgr
            .inner
            .has_foreground_process(&info.session_id)
            .expect("idle check");
        assert!(
            !idle.has_foreground_process,
            "idle shell should not report foreground process: {idle:?}"
        );

        // Launch a short foreground child process (~2s); split the completion
        // token so TTY command-line echo cannot match before the child exits.
        #[cfg(windows)]
        let fg_cmd = "ping -n 3 127.0.0.1 > nul && echo PICA_FG_^DONE\r\n";
        #[cfg(not(windows))]
        let fg_cmd = "sleep 2 && printf '%s%s\\n' PICA_FG_ DONE\n";
        mgr.inner.write(&info.session_id, fg_cmd).unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut saw_fg = false;
        while Instant::now() < deadline {
            let status = mgr
                .inner
                .has_foreground_process(&info.session_id)
                .expect("busy check");
            if status.has_foreground_process {
                saw_fg = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        assert!(saw_fg, "expected foreground child process to be detected");

        // Once the child finishes, foreground status must return to false.
        assert!(
            collector.wait_for_contains("PICA_FG_DONE", Duration::from_secs(10)),
            "foreground child did not finish in time"
        );
        let clear_deadline = Instant::now() + Duration::from_secs(3);
        let mut cleared = false;
        while Instant::now() < clear_deadline {
            let status = mgr
                .inner
                .has_foreground_process(&info.session_id)
                .expect("post check");
            if !status.has_foreground_process {
                cleared = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        assert!(cleared, "foreground status should clear after child exits");

        mgr.inner.kill(&info.session_id).expect("kill");
    }

    #[cfg(unix)]
    #[test]
    fn abnormal_master_drop_delivers_sighup_and_exits_child() {
        // Simulate abnormal host death where the PTY master fd closes WITHOUT
        // calling `terminal_kill`: the Unix kernel must deliver SIGHUP to the
        // controlling terminal's foreground process group so the shell exits.
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");

        let spec = ShellCommandSpec {
            program: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), "echo READY_HUP; sleep 60".to_string()],
            cwd: std::env::temp_dir(),
            env: build_shell_env(None),
        };

        let mut child = spawn_pty_command(&pair, &spec).expect("spawn");
        let _guard =
            ProcessGuard::attach_child(pair.master.as_ref(), child.as_ref()).expect("attach guard");
        let mut reader = pair.master.try_clone_reader().expect("reader");
        drop(pair.slave);

        // Wait until child has started and echoed READY_HUP.
        let mut acc = Vec::new();
        let mut buf = [0u8; 256];
        let ready_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < ready_deadline {
            let n = reader.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            acc.extend_from_slice(&buf[..n]);
            if String::from_utf8_lossy(&acc).contains("READY_HUP") {
                break;
            }
        }
        assert!(
            String::from_utf8_lossy(&acc).contains("READY_HUP"),
            "child did not reach READY_HUP"
        );

        // Abnormally close ALL master fd copies without calling `child.kill()`.
        drop(reader);
        drop(pair.master);

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exited = false;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                exited = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }

        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }
        assert!(
            exited,
            "child process must exit via kernel SIGHUP when PTY master fd closes abnormally"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_object_close_terminates_child_tree_in_kernel() {
        // Simulate abnormal host death by dropping ONLY the WindowsJobGuard
        // (closing the Job handle with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
        // without calling `child.kill()`.
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");

        let spec = ShellCommandSpec {
            program: "cmd.exe".to_string(),
            args: vec!["/C".to_string(), "ping -n 30 127.0.0.1 > nul".to_string()],
            cwd: std::env::temp_dir(),
            env: build_shell_env(None),
        };

        let mut child = spawn_pty_command(&pair, &spec).expect("spawn");
        let guard = ProcessGuard::attach_child(pair.master.as_ref(), child.as_ref())
            .expect("attach windows job");
        drop(pair.slave);

        std::thread::sleep(Duration::from_millis(200));
        // Drop Job guard without calling terminate_and_reap / child.kill:
        // Windows kernel must kill the entire Job process tree automatically.
        drop(guard);

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exited = false;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                exited = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }

        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }
        drop(pair.master);
        assert!(
            exited,
            "Windows Job Object KILL_ON_JOB_CLOSE must terminate child tree when handle closes"
        );
    }

    #[test]
    fn dropping_terminal_manager_kills_and_reaps_active_sessions() {
        let shell_pid = {
            let mgr = TerminalManager::new();
            let collector = OutputCollector::new();
            let info = mgr
                .inner
                .spawn(
                    TerminalSpawnOptions {
                        cwd: None,
                        cols: Some(80),
                        rows: Some(24),
                        color_scheme: None,
                    },
                    collector.sink(),
                )
                .expect("spawn shell");
            let session = mgr.inner.get(&info.session_id).unwrap();
            session.shell_pid
        };
        // `mgr` dropped here -> Drop calls `kill_all()` and synchronously reaps.
        #[cfg(unix)]
        if let Some(pid) = shell_pid {
            let (alive, zombie) = is_pid_alive_or_zombie(pid);
            assert!(
                !alive && !zombie,
                "shell pid {pid} must not survive TerminalManager::drop (alive={alive}, zombie={zombie})"
            );
        }
        #[cfg(not(unix))]
        let _ = shell_pid;
    }

    #[test]
    fn high_volume_output_respects_1_mib_cap_and_remains_responsive() {
        let mgr = TerminalManager::new();
        let collector = OutputCollector::new();

        // Emit >1.2 MiB of output quickly and verify ring buffer stays <= 1 MiB
        // and `list()`/`kill()` remain responsive under backpressure.
        #[cfg(unix)]
        let spec = ShellCommandSpec {
            program: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "awk 'BEGIN { s = sprintf(\"%01023d\", 0); for (i = 0; i < 1300; i++) print s }'; echo PICA_FLOOD_DONE; sleep 10".to_string(),
            ],
            cwd: std::env::temp_dir(),
            env: build_shell_env(None),
        };
        #[cfg(windows)]
        let spec = ShellCommandSpec {
            program: "powershell.exe".to_string(),
            args: vec![
                "-NoLogo".to_string(),
                "-NoProfile".to_string(),
                "-Command".to_string(),
                "$line = 'A' * 1024; 1..1300 | ForEach-Object { [Console]::WriteLine($line) }; Write-Output 'PICA_FLOOD_DONE'; Start-Sleep -Seconds 10".to_string(),
            ],
            cwd: std::env::temp_dir(),
            env: build_shell_env(None),
        };

        let info = mgr
            .inner
            .spawn_with_spec(spec, 80, 24, collector.sink())
            .expect("spawn flood process");

        assert!(
            collector.wait_for_contains("PICA_FLOOD_DONE", Duration::from_secs(20)),
            "high-volume flood did not complete"
        );

        // Manager queries remain fast and unblocked.
        assert_eq!(mgr.inner.list().len(), 1);

        let attached = mgr
            .inner
            .attach(&info.session_id, OutputCollector::new().sink())
            .expect("attach after flood");
        let snapshot = decode_base64(&attached.snapshot_base64);
        assert!(
            snapshot.len() <= crate::terminal::ring_buffer::DEFAULT_RING_BUFFER_CAPACITY,
            "snapshot must stay capped at 1 MiB, got {} bytes",
            snapshot.len()
        );
        assert!(
            String::from_utf8_lossy(&snapshot).contains("PICA_FLOOD_DONE"),
            "snapshot must retain most recent output after wrap"
        );

        mgr.inner.kill(&info.session_id).expect("kill flood");
    }

    #[test]
    fn rapid_kill_during_active_output_never_deadlocks() {
        // Regression test for PR #167 Blocker 2: killing a session while its
        // reader/batcher pipeline is actively producing output must never
        // deadlock between `terminate()` and `on_reader_eof()`.
        let mgr = TerminalManager::new();
        for _ in 0..5 {
            let collector = OutputCollector::new();
            #[cfg(unix)]
            let spec = ShellCommandSpec {
                program: "/bin/sh".to_string(),
                args: vec![
                    "-c".to_string(),
                    "while true; do echo PICA_KILL_RACE; done".to_string(),
                ],
                cwd: std::env::temp_dir(),
                env: build_shell_env(None),
            };
            #[cfg(windows)]
            let spec = ShellCommandSpec {
                program: "cmd.exe".to_string(),
                args: vec![
                    "/C".to_string(),
                    "for /L %i in (1,1,10000) do @echo PICA_KILL_RACE".to_string(),
                ],
                cwd: std::env::temp_dir(),
                env: build_shell_env(None),
            };
            let info = mgr
                .inner
                .spawn_with_spec(spec, 80, 24, collector.sink())
                .expect("spawn race shell");
            assert!(collector.wait_for_contains("PICA_KILL_RACE", Duration::from_secs(5)));
            mgr.inner.kill(&info.session_id).expect("kill race shell");
        }
        assert!(mgr.inner.list().is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_child_survives_after_short_lived_caller_thread_exits() {
        // Regression test for PR #167 Blocker 4: spawning from a short-lived
        // thread (such as a Tokio `spawn_blocking` worker) must route through
        // the persistent `pty-spawner-linux` thread so `PR_SET_PDEATHSIG` does
        // not terminate the shell when the caller thread exits.
        let mgr = TerminalManager::new();
        let inner = Arc::clone(&mgr.inner);
        let collector = OutputCollector::new();
        let sink = collector.sink();

        let info = std::thread::spawn(move || {
            inner.spawn(
                TerminalSpawnOptions {
                    cwd: std::env::temp_dir().to_str().map(String::from),
                    cols: Some(80),
                    rows: Some(24),
                    color_scheme: None,
                },
                sink,
            )
        })
        .join()
        .expect("caller thread panicked")
        .expect("spawn from short-lived thread");

        // Caller thread has now exited; give the kernel time to deliver any
        // erroneous PDEATHSIG before testing that the shell is still alive.
        std::thread::sleep(Duration::from_millis(200));

        let token = "PICA_LINUX_PDEATHSIG_SURVIVED";
        mgr.inner
            .write(&info.session_id, &format!("echo {token}\n"))
            .expect("write after caller thread exit");
        assert!(
            collector.wait_for_contains(token, Duration::from_secs(10)),
            "shell must remain alive after short-lived caller thread exits; got: {:?}",
            collector.text()
        );

        let listed = mgr.inner.list();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].running);

        mgr.inner.kill(&info.session_id).expect("kill");
    }

    #[test]
    fn ssh_args_build_alias_and_direct_and_reject_option_injection() {
        let (args, title, target) = build_ssh_args(&SshTargetInput::Alias {
            alias: "prod".into(),
        })
        .expect("valid alias");
        assert_eq!(args, vec!["--", "prod"]);
        assert_eq!(title, "prod");
        assert_eq!(target, "prod");

        let (args, title, target) = build_ssh_args(&SshTargetInput::Direct {
            host: "10.0.0.5".into(),
            user: Some("alice".into()),
            port: Some(2222),
            label: Some("Prod Box".into()),
        })
        .expect("valid direct with port and user");
        assert_eq!(args, vec!["-p", "2222", "--", "alice@10.0.0.5"]);
        assert_eq!(title, "Prod Box");
        assert_eq!(target, "alice@10.0.0.5:2222");

        let (args, title, target) = build_ssh_args(&SshTargetInput::Direct {
            host: "example.com".into(),
            user: None,
            port: None,
            label: None,
        })
        .expect("valid direct host only");
        assert_eq!(args, vec!["--", "example.com"]);
        assert_eq!(title, "example.com");
        assert_eq!(target, "example.com");

        // Reject option injection & malformed tokens.
        for bad in [
            "-oProxyCommand=id",
            "--help",
            "-F/tmp/evil",
            "prod web",
            "prod\nweb",
            "prod\0web",
            "prod;id",
        ] {
            assert!(build_ssh_args(&SshTargetInput::Alias { alias: bad.into() }).is_err());
            assert!(build_ssh_args(&SshTargetInput::Direct {
                host: bad.into(),
                user: None,
                port: None,
                label: None,
            })
            .is_err());
            assert!(build_ssh_args(&SshTargetInput::Direct {
                host: "example.com".into(),
                user: Some(bad.into()),
                port: None,
                label: None,
            })
            .is_err());
        }

        // Reject port 0 and port > 65535.
        assert!(build_ssh_args(&SshTargetInput::Direct {
            host: "example.com".into(),
            user: None,
            port: Some(0),
            label: None,
        })
        .is_err());
        assert!(build_ssh_args(&SshTargetInput::Direct {
            host: "example.com".into(),
            user: None,
            port: Some(70000),
            label: None,
        })
        .is_err());

        // Reject unknown fields (e.g. arbitrary ssh flags or password) via serde.
        let bad_json = r#"{"target":{"kind":"alias","alias":"prod","extraArgs":["-o"]}}"#;
        assert!(serde_json::from_str::<SshSpawnOptions>(bad_json).is_err());
    }

    #[test]
    fn ssh_session_reports_foreground_true_while_running_and_false_after_exit() {
        let mgr = TerminalManager::new();
        let collector = OutputCollector::new();
        let cwd = std::env::temp_dir();

        // Spawn an interactive shell tagged as `TerminalSessionKind::Ssh` so we
        // deterministically assert running == true before triggering a clean exit
        // across Unix PTY and Windows ConPTY without relying on sleep/ping timing.
        #[cfg(unix)]
        let spec = ShellCommandSpec {
            program: "/bin/sh".to_string(),
            args: Vec::new(),
            cwd,
            env: build_shell_env(None),
        };
        #[cfg(windows)]
        let spec = ShellCommandSpec {
            program: "cmd.exe".to_string(),
            args: Vec::new(),
            cwd,
            env: build_shell_env(None),
        };

        let info = mgr
            .inner
            .spawn_with_spec_metadata(
                spec,
                80,
                24,
                collector.sink(),
                TerminalSessionKind::Ssh,
                Some("prod".into()),
                Some("prod".into()),
            )
            .expect("spawn simulated ssh session");

        assert_eq!(info.session_kind, TerminalSessionKind::Ssh);
        assert_eq!(info.ssh_target.as_deref(), Some("prod"));
        assert_eq!(info.title, "prod");

        // While running, SSH sessions MUST always report foreground process active.
        let fg_running = mgr
            .inner
            .has_foreground_process(&info.session_id)
            .expect("fg running");
        assert_eq!(
            fg_running,
            TerminalForegroundInfo {
                has_foreground_process: true,
                process_name: Some("ssh".into()),
            }
        );

        // Confirm the shell is ready on ConPTY/PTY, then send `exit` for clean EOF.
        let ready_token = "PICA_SSH_FG_READY";
        #[cfg(windows)]
        let (ready_cmd, exit_cmd) = (format!("echo {ready_token}\r\n"), "exit\r\n");
        #[cfg(not(windows))]
        let (ready_cmd, exit_cmd) = (format!("echo {ready_token}\n"), "exit\n");

        mgr.inner
            .write(&info.session_id, &ready_cmd)
            .expect("write ready echo");
        assert!(
            collector.wait_for_contains(ready_token, Duration::from_secs(10)),
            "simulated ssh shell did not echo ready token; got: {:?}",
            collector.text()
        );

        mgr.inner
            .write(&info.session_id, exit_cmd)
            .expect("write exit");
        assert!(
            collector.wait_for_exit(Duration::from_secs(10)),
            "simulated ssh session should exit cleanly"
        );
        let fg_exited = mgr
            .inner
            .has_foreground_process(&info.session_id)
            .expect("fg exited");
        assert_eq!(
            fg_exited,
            TerminalForegroundInfo {
                has_foreground_process: false,
                process_name: None,
            }
        );

        mgr.inner.kill(&info.session_id).expect("kill");
    }
}
