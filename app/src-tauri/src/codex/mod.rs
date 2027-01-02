// Codex app-server bidirectional stdio JSON-RPC 2.0 integration (ADR 0024, Issue #324).
//
// Security & reliability invariants:
// - Zero new Cargo crates: pure std::process + threads + serde_json + Tauri events.
// - Zero API key / token storage: delegates auth to the user's `codex login` & `~/.codex`.
// - Strict workspace grant boundary: every workspace-scoped call checks `check_grant`
//   and locks `codex app-server` cwd to the canonical granted workspace root.
// - Safe binary discovery: enumerates executable files directly across PATH and standard
//   directories; never passes strings through a shell.
// - Zero silent auto-approval: server->client approval requests are surfaced to the user
//   and answered only via explicit `codex_respond_approval`; `"never"` policy is rejected.
// - Zero orphan processes: child stdin close + kill + wait on disconnect, workspace switch,
//   `RunEvent::Exit`, and `Drop`.

mod commands;
mod manager;
mod probe;
mod protocol;
mod session;
mod types;

pub use commands::*;
pub use manager::CodexManager;

#[cfg(test)]
use crate::Grants;
#[cfg(test)]
use probe::*;
#[cfg(test)]
use protocol::*;
#[cfg(test)]
use serde_json::{json, Value};
#[cfg(test)]
use session::*;
#[cfg(test)]
use std::collections::{HashMap, HashSet};
#[cfg(test)]
use std::io::{BufRead, BufReader, Write};
#[cfg(test)]
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::process::{Command, Stdio};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(test)]
use std::sync::{Arc, Condvar, Mutex};
#[cfg(test)]
use std::time::Duration;
#[cfg(test)]
use types::{CodexContextFile, CodexEvent, EventSink, ParsedInbound};

#[cfg(test)]
mod tests;
