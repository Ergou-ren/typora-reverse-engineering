use super::*;
use std::collections::VecDeque;
use std::io::{self, Read};

/// Pure in-memory blocking byte pipe for deterministic offline JSON-RPC tests.
#[derive(Clone)]
struct MemPipe {
    inner: Arc<(Mutex<MemPipeState>, Condvar)>,
}

struct MemPipeState {
    buf: VecDeque<u8>,
    closed: bool,
}

struct MemReader(MemPipe);
struct MemWriter(MemPipe);

fn mem_pipe() -> (MemWriter, MemReader) {
    let pipe = MemPipe {
        inner: Arc::new((
            Mutex::new(MemPipeState {
                buf: VecDeque::new(),
                closed: false,
            }),
            Condvar::new(),
        )),
    };
    (MemWriter(pipe.clone()), MemReader(pipe))
}

impl Write for MemWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let (lock, cvar) = &*self.0.inner;
        let mut state = lock.lock().unwrap();
        if state.closed {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
        }
        state.buf.extend(data);
        cvar.notify_all();
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for MemWriter {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.0.inner;
        let mut state = lock.lock().unwrap();
        state.closed = true;
        cvar.notify_all();
    }
}

impl Read for MemReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let (lock, cvar) = &*self.0.inner;
        let mut state = lock.lock().unwrap();
        while state.buf.is_empty() && !state.closed {
            state = cvar.wait(state).unwrap();
        }
        let mut n = 0;
        while n < out.len() {
            let Some(b) = state.buf.pop_front() else {
                break;
            };
            out[n] = b;
            n += 1;
        }
        Ok(n)
    }
}

fn tmpdir(tag: &str) -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let dir = std::env::temp_dir().join(format!(
        "pica-codex-test-{}-{tag}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir.canonicalize().unwrap()
}

#[test]
fn jsonrpc_framing_parses_responses_requests_notifications_and_skips_noise() {
    assert_eq!(parse_jsonrpc_line("   \n").unwrap(), None);
    assert_eq!(parse_jsonrpc_line("non-json startup banner").unwrap(), None);

    let req_line = encode_jsonrpc_request(7, "thread/start", json!({"cwd": "/ws"})).unwrap();
    assert!(req_line.ends_with('\n'));
    let parsed = parse_jsonrpc_line(&req_line).unwrap().unwrap();
    assert!(matches!(
        parsed,
        ParsedInbound::ServerRequest { ref method, .. } if method == "thread/start"
    ));

    let resp = parse_jsonrpc_line(r#"{"jsonrpc":"2.0","id":7,"result":{"ok":true}}"#)
        .unwrap()
        .unwrap();
    assert_eq!(
        resp,
        ParsedInbound::Response {
            id: 7,
            result: Ok(json!({"ok": true}))
        }
    );

    let err_resp = parse_jsonrpc_line(
        r#"{"jsonrpc":"2.0","id":8,"error":{"code":-32000,"message":"Not initialized"}}"#,
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        err_resp,
        ParsedInbound::Response {
            id: 8,
            result: Err("Not initialized".into())
        }
    );

    let notif = parse_jsonrpc_line(
        r#"{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"t1","delta":"hello"}}"#,
    )
    .unwrap()
    .unwrap();
    assert!(matches!(
        notif,
        ParsedInbound::Notification { ref method, .. } if method == "item/agentMessage/delta"
    ));
}

#[test]
fn mock_transport_handles_handshake_threads_streaming_approval_and_interrupt() {
    let ws = tmpdir("mock-rpc");
    let doc = ws.join("design.md");
    std::fs::write(&doc, "# Architecture\nline 2\n").unwrap();

    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();

    let server_decisions: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let server_decisions_clone = Arc::clone(&server_decisions);
    let interrupted: Arc<AtomicBool> = Arc::new(AtomicBool::new(false));
    let interrupted_clone = Arc::clone(&interrupted);

    // Simulated codex app-server thread over in-memory stdio pipes.
    let server_handle = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        let mut initialized = false;
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                let id = val.get("id").cloned();
                match method {
                    "initialize" => {
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "serverInfo": { "name": "codex-app-server", "version": "0.180.0-mock" }
                            }
                        });
                        writeln!(s2c_w, "{resp}").unwrap();
                    }
                    "initialized" => {
                        initialized = true;
                    }
                    "thread/list" => {
                        assert!(initialized);
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "data": [{
                                    "id": "thr-1",
                                    "title": "Architecture doc polish",
                                    "createdAt": "2026-12-31T10:00:00Z"
                                }]
                            }
                        });
                        writeln!(s2c_w, "{resp}").unwrap();
                    }
                    "thread/start" => {
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "thread": {
                                    "id": "thr-2",
                                    "title": "Fresh session",
                                    "createdAt": "2026-12-31T10:05:00Z"
                                }
                            }
                        });
                        writeln!(s2c_w, "{resp}").unwrap();
                    }
                    "thread/resume" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":val["params"]["threadId"]}}})
                        )
                        .unwrap();
                    }
                    "turn/start" => {
                        let params = &val["params"];
                        assert_eq!(params["approvalPolicy"], "on-request");
                        let text = params["input"][0]["text"].as_str().unwrap();
                        assert!(text.contains("@design.md (lines 1-2)"));
                        let resp = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "turn": { "id": "turn-42", "status": "in_progress" } }
                        });
                        writeln!(s2c_w, "{resp}").unwrap();

                        // Stream tool activity, assistant delta, file diff, then pause for approval.
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thr-2","turnId":"turn-42"}})
                        )
                        .unwrap();
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thr-2","turnId":"turn-42","item":{"id":"tool-1","type":"fileRead","title":"Read design.md"}}})
                        )
                        .unwrap();
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"thr-2","turnId":"turn-42","itemId":"msg-1","delta":"Updated section 2."}})
                        )
                        .unwrap();
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","method":"turn/diff/updated","params":{"threadId":"thr-2","turnId":"turn-42","diff":"diff --git a/design.md b/design.md\n--- a/design.md\n+++ b/design.md\n@@ -1 +1,2 @@\n # Architecture\n+New diagram\n"}})
                        )
                        .unwrap();
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({
                                "jsonrpc": "2.0",
                                "id": 9001,
                                "method": "item/commandExecution/requestApproval",
                                "params": {
                                    "threadId": "thr-2",
                                    "turnId": "turn-42",
                                    "action": {
                                        "type": "commandExecution",
                                        "command": "npm run lint -- docs/"
                                    }
                                }
                            })
                        )
                        .unwrap();
                    }
                    "turn/interrupt" => {
                        interrupted_clone.store(true, Ordering::SeqCst);
                        let resp = json!({"jsonrpc":"2.0","id": id,"result":{"ok": true}});
                        writeln!(s2c_w, "{resp}").unwrap();
                    }
                    _ => {}
                }
            } else if val.get("id") == Some(&json!(9001)) {
                // Client responded to our server->client approval request!
                server_decisions_clone
                    .lock()
                    .unwrap()
                    .push(val["result"].clone());
                writeln!(
                    s2c_w,
                    "{}",
                    json!({"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thr-2","turnId":"turn-42","status":"completed"}})
                )
                .unwrap();
            }
        }
    });

    let events: Arc<Mutex<Vec<CodexEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let events_clone = Arc::clone(&events);
    let sink: EventSink = Arc::new(move |ev| {
        events_clone.lock().unwrap().push(ev);
    });

    let session = CodexSession::start_with_transport(
        ws.clone(),
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        sink,
    )
    .unwrap();
    assert_eq!(session.server_version.as_deref(), Some("0.180.0-mock"));

    let mgr = CodexManager::new();
    *mgr.session.lock().unwrap() = Some(session);

    let grants = Grants::new();
    grants.grant(&ws);

    let listed = mgr.thread_list(&grants, &ws.to_string_lossy()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "thr-1");

    let started = mgr.thread_start(&grants, &ws.to_string_lossy()).unwrap();
    assert_eq!(started.id, "thr-2");

    let turn = mgr
        .turn_start(
            "thr-2",
            "Polish section 2",
            &[CodexContextFile {
                path: "design.md".into(),
                start_line: Some(1),
                end_line: Some(2),
                excerpt: None,
            }],
            Some("gpt-5-codex"),
            Some("on-request"),
        )
        .unwrap();
    assert_eq!(turn.turn_id, "turn-42");

    // Wait until the approval request arrives.
    let mut approval_req_id = None;
    for _ in 0..100 {
        let guard = events.lock().unwrap();
        for ev in guard.iter() {
            if let CodexEvent::ApprovalRequest {
                request_id,
                command,
                ..
            } = ev
            {
                assert_eq!(command.as_deref(), Some("npm run lint -- docs/"));
                approval_req_id = Some(request_id.clone());
            }
        }
        if approval_req_id.is_some() {
            break;
        }
        drop(guard);
        std::thread::sleep(Duration::from_millis(10));
    }
    let req_id = approval_req_id.expect("expected approval request event");

    // User explicitly approves once -> server receives decision and finishes turn.
    mgr.respond_approval(&req_id, "allow_once").unwrap();

    let mut completed = false;
    for _ in 0..100 {
        let guard = events.lock().unwrap();
        if guard
            .iter()
            .any(|e| matches!(e, CodexEvent::TurnCompleted { status, .. } if status == "completed"))
        {
            completed = true;
            break;
        }
        drop(guard);
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(completed, "expected turn/completed after approval");
    assert_eq!(
        server_decisions.lock().unwrap().as_slice(),
        &[json!({ "decision": "accept" })]
    );

    // Verify FileChanges and AssistantDelta arrived.
    {
        let guard = events.lock().unwrap();
        assert!(guard.iter().any(|e| matches!(
            e,
            CodexEvent::AssistantDelta { delta, .. } if delta == "Updated section 2."
        )));
        assert!(guard.iter().any(|e| matches!(
            e,
            CodexEvent::FileChanges { files, .. }
                if files.len() == 1 && files[0].path == "design.md" && files[0].added == 1
        )));
    }

    // Verify turn/interrupt works cleanly.
    mgr.turn_interrupt("thr-2", Some("turn-42")).unwrap();
    assert!(interrupted.load(Ordering::SeqCst));

    // Clean disconnect shuts down reader thread & server pipe without deadlock.
    mgr.disconnect_all();
    server_handle.join().unwrap();
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn enforces_grant_boundary_context_traversal_and_no_silent_auto_approval() {
    let ws = tmpdir("grant");
    let outside = tmpdir("outside");
    let outside_file = outside.join("secret.md");
    std::fs::write(&outside_file, "secret").unwrap();

    let grants = Grants::new();
    let mgr = CodexManager::new();
    let sink: EventSink = Arc::new(|_| {});

    // Ungranted workspace must be refused before spawning anything.
    let err = mgr
        .connect_spawn(&grants, &ws.to_string_lossy(), sink)
        .unwrap_err();
    assert!(err.contains("access denied"));

    // Policy "never" must be rejected to prevent silent auto-approval.
    assert!(validate_approval_policy(Some("never")).is_err());
    assert_eq!(validate_approval_policy(None).unwrap(), "on-request");
    assert_eq!(
        validate_approval_policy(Some("untrusted")).unwrap(),
        "untrusted"
    );

    // Path traversal & outside absolute context paths must be rejected.
    assert!(sanitize_context_path(&ws, "../outside/secret.md").is_err());
    assert!(sanitize_context_path(&ws, &outside_file.to_string_lossy()).is_err());

    let inside = ws.join("docs").join("guide.md");
    std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
    std::fs::write(&inside, "# Guide").unwrap();
    assert_eq!(
        sanitize_context_path(&ws, &inside.to_string_lossy()).unwrap(),
        "docs/guide.md"
    );
    assert_eq!(
        sanitize_context_path(&ws, "./docs/guide.md").unwrap(),
        "docs/guide.md"
    );

    let _ = std::fs::remove_dir_all(&ws);
    let _ = std::fs::remove_dir_all(&outside);
}

#[test]
#[cfg(unix)]
fn safe_binary_discovery_prefers_newest_nvm_and_skips_non_executable() {
    use std::os::unix::fs::PermissionsExt;

    let fake_home = tmpdir("fake-home");
    let old_bin = fake_home.join(".nvm/versions/node/v20.10.0/bin");
    let new_bin = fake_home.join(".nvm/versions/node/v22.14.0/bin");
    let local_bin = fake_home.join(".local/bin");
    std::fs::create_dir_all(&old_bin).unwrap();
    std::fs::create_dir_all(&new_bin).unwrap();
    std::fs::create_dir_all(&local_bin).unwrap();

    // Non-executable file in local_bin must be skipped.
    let non_exec = local_bin.join("codex");
    std::fs::write(&non_exec, "#!/bin/sh\necho no\n").unwrap();
    std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();

    let old_codex = old_bin.join("codex");
    std::fs::write(&old_codex, "#!/bin/sh\necho old\n").unwrap();
    std::fs::set_permissions(&old_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    let new_codex = new_bin.join("codex");
    std::fs::write(&new_codex, "#!/bin/sh\necho new\n").unwrap();
    std::fs::set_permissions(&new_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    let dirs = collect_search_dirs(None, Some(&fake_home));
    // Filter to fake_home dirs only so host-installed codex doesn't affect the test.
    let isolated_dirs: Vec<PathBuf> = dirs
        .into_iter()
        .filter(|d| d.starts_with(&fake_home))
        .collect();
    let found = find_codex_binary_in_dirs(&isolated_dirs).unwrap();
    assert_eq!(found, new_codex);

    let _ = std::fs::remove_dir_all(&fake_home);
}

#[test]
#[cfg(unix)]
fn disconnect_reaps_real_child_process_leaving_zero_orphans() {
    let ws = tmpdir("reap-child");
    // Spawn a harmless blocking child (`/bin/cat`) attached to pipes; closing stdin + kill/wait
    // must cleanly terminate and reap it.
    let mut child = Command::new("/bin/cat")
        .current_dir(&ws)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let pid = child.id();
    let stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();

    let shared = Arc::new(SessionShared {
        writer: Mutex::new(Some(Box::new(stdin))),
        pending: Mutex::new(HashMap::new()),
        pending_approvals: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        next_approval_seq: AtomicU64::new(1),
        alive: AtomicBool::new(true),
    });
    let reader_shared = Arc::clone(&shared);
    let sink: EventSink = Arc::new(|_| {});
    let reader_sink = Arc::clone(&sink);
    let ws_display = ws.to_string_lossy().into_owned();
    let reader_thread = std::thread::spawn(move || {
        CodexSession::reader_loop(
            Box::new(BufReader::new(stdout)),
            reader_shared,
            reader_sink,
            ws_display,
        );
    });
    let session = Arc::new(CodexSession {
        workspace_root: ws.clone(),
        binary_path: "/bin/cat".into(),
        server_name: None,
        server_version: None,
        shared,
        loaded_threads: Mutex::new(HashSet::new()),
        child: Mutex::new(Some(child)),
        reader_thread: Mutex::new(Some(reader_thread)),
        stderr_thread: Mutex::new(None),
        emit: sink,
    });

    session.shutdown(Some("test cleanup"));
    assert!(!session.is_alive());
    // `kill(pid, 0)` on Unix returns ESRCH once the child has been reaped.
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    assert_ne!(rc, 0, "child process {pid} must be reaped after shutdown");

    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
#[cfg(unix)]
fn enriched_path_prepends_binary_parent_and_resolves_env_shebang_under_minimal_path() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tmpdir("enriched-path");
    let bin_dir = dir.join("custom-node-bin");
    std::fs::create_dir_all(&bin_dir).unwrap();

    // Create a sibling fake interpreter `pica-fake-node` and a `codex` wrapper using
    // `#!/usr/bin/env pica-fake-node` (mirrors real npm/nvm `#!/usr/bin/env node`).
    let fake_interp = bin_dir.join("pica-fake-node");
    std::fs::write(&fake_interp, "#!/bin/sh\necho codex-mock-0.180.0\n").unwrap();
    std::fs::set_permissions(&fake_interp, std::fs::Permissions::from_mode(0o755)).unwrap();

    let fake_codex = bin_dir.join("codex");
    std::fs::write(&fake_codex, "#!/usr/bin/env pica-fake-node\n").unwrap();
    std::fs::set_permissions(&fake_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    // Even when inherited PATH is Finder's minimal `/usr/bin:/bin`, build_enriched_path
    // places `bin_dir` first so `#!/usr/bin/env pica-fake-node` executes cleanly.
    let minimal = std::ffi::OsStr::new("/usr/bin:/bin");
    let enriched = build_enriched_path(&fake_codex, Some(minimal), None).unwrap();
    let parts: Vec<PathBuf> = std::env::split_paths(&enriched).collect();
    assert_eq!(parts[0], bin_dir);

    let out = Command::new(&fake_codex)
        .arg("--version")
        .env("PATH", &enriched)
        .output()
        .unwrap();
    assert!(out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "codex-mock-0.180.0"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[cfg(unix)]
fn replacing_or_dropping_session_reaps_displaced_child_without_orphans() {
    let ws = tmpdir("replace-reap");
    let spawn_cat_session = |root: &Path| -> (u32, Arc<CodexSession>) {
        let mut child = Command::new("/bin/cat")
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let shared = Arc::new(SessionShared {
            writer: Mutex::new(Some(Box::new(stdin))),
            pending: Mutex::new(HashMap::new()),
            pending_approvals: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            next_approval_seq: AtomicU64::new(1),
            alive: AtomicBool::new(true),
        });
        let reader_shared = Arc::clone(&shared);
        let sink: EventSink = Arc::new(|_| {});
        let reader_sink = Arc::clone(&sink);
        let ws_display = root.to_string_lossy().into_owned();
        let reader_thread = std::thread::spawn(move || {
            CodexSession::reader_loop(
                Box::new(BufReader::new(stdout)),
                reader_shared,
                reader_sink,
                ws_display,
            );
        });
        (
            pid,
            Arc::new(CodexSession {
                workspace_root: root.to_path_buf(),
                binary_path: "/bin/cat".into(),
                server_name: None,
                server_version: None,
                shared,
                loaded_threads: Mutex::new(HashSet::new()),
                child: Mutex::new(Some(child)),
                reader_thread: Mutex::new(Some(reader_thread)),
                stderr_thread: Mutex::new(None),
                emit: sink,
            }),
        )
    };

    let mgr = CodexManager::new();
    let (pid1, s1) = spawn_cat_session(&ws);
    mgr.install_session(s1);

    // Installing a second session MUST cleanly shut down & reap the first child.
    let (pid2, s2) = spawn_cat_session(&ws);
    mgr.install_session(s2);
    let rc1 = unsafe { libc::kill(pid1 as libc::pid_t, 0) };
    assert_ne!(rc1, 0, "displaced child {pid1} must be reaped");

    // Dropping the manager (which drops the last Arc<CodexSession>) MUST reap the second child.
    drop(mgr);
    let rc2 = unsafe { libc::kill(pid2 as libc::pid_t, 0) };
    assert_ne!(rc2, 0, "dropped child {pid2} must be reaped via Drop");

    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
#[cfg(unix)]
fn install_allowlist_and_expanded_version_manager_dirs_work_safely() {
    use std::os::unix::fs::PermissionsExt;

    let fake_home = tmpdir("installer-dirs");
    let mise_shims = fake_home.join(".local/share/mise/shims");
    let fnm_bin = fake_home.join(".fnm/aliases/default/bin");
    let pnpm_dir = fake_home.join("Library/pnpm");
    std::fs::create_dir_all(&mise_shims).unwrap();
    std::fs::create_dir_all(&fnm_bin).unwrap();
    std::fs::create_dir_all(&pnpm_dir).unwrap();

    let fake_npm = fnm_bin.join("npm");
    std::fs::write(&fake_npm, "#!/bin/sh\necho npm\n").unwrap();
    std::fs::set_permissions(&fake_npm, std::fs::Permissions::from_mode(0o755)).unwrap();

    let fake_brew = mise_shims.join("brew");
    std::fs::write(&fake_brew, "#!/bin/sh\necho brew\n").unwrap();
    std::fs::set_permissions(&fake_brew, std::fs::Permissions::from_mode(0o755)).unwrap();

    let dirs: Vec<PathBuf> = collect_search_dirs(None, Some(&fake_home))
        .into_iter()
        .filter(|d| d.starts_with(&fake_home))
        .collect();
    assert!(dirs.contains(&pnpm_dir));
    assert!(dirs.contains(&fnm_bin));
    assert!(dirs.contains(&mise_shims));
    assert!(dirs.contains(&fake_home.join(".asdf/shims")));
    assert!(dirs.contains(&fake_home.join(".mise/shims")));
    assert!(dirs.contains(&fake_home.join(".nodenv/shims")));

    assert_eq!(
        detect_available_installers_in_dirs(&dirs),
        vec!["npm".to_string(), "brew".to_string()]
    );

    // Strict allowlist refuses arbitrary methods or shell injection strings.
    assert!(resolve_installer_spec("curl", &dirs).is_err());
    assert!(resolve_installer_spec("npm; rm -rf /", &dirs).is_err());
    let (npm_bin, npm_args, npm_preview) = resolve_installer_spec("npm", &dirs).unwrap();
    assert_eq!(npm_bin, fake_npm);
    assert_eq!(npm_args, &["install", "-g", "@openai/codex"]);
    assert_eq!(npm_preview, "npm install -g @openai/codex");

    let (brew_bin, brew_args, brew_preview) = resolve_installer_spec("brew", &dirs).unwrap();
    assert_eq!(brew_bin, fake_brew);
    assert_eq!(brew_args, &["install", "--cask", "codex"]);
    assert_eq!(brew_preview, "brew install --cask codex");

    let _ = std::fs::remove_dir_all(&fake_home);
}

#[test]
#[cfg(unix)]
fn mock_installer_streams_logs_enforces_single_flight_and_reaps_on_cancel() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tmpdir("mock-install");
    let ok_script = dir.join("fake-npm-ok");
    std::fs::write(
        &ok_script,
        "#!/bin/sh\necho \"installing $1 $2 $3\"\necho \"warn line\" >&2\nexit 0\n",
    )
    .unwrap();
    std::fs::set_permissions(&ok_script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let events: Arc<Mutex<Vec<CodexEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let events_clone = Arc::clone(&events);
    let sink: EventSink = Arc::new(move |ev| {
        events_clone.lock().unwrap().push(ev);
    });

    let mgr = CodexManager::new();
    let started = mgr
        .start_install_with_command(
            "npm",
            &ok_script,
            &["install", "-g", "@openai/codex"],
            "npm install -g @openai/codex",
            Arc::clone(&sink),
        )
        .unwrap();
    assert_eq!(started.method, "npm");

    // Wait for InstallFinished.
    let mut finished = false;
    for _ in 0..100 {
        if events
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, CodexEvent::InstallFinished { success: true, .. }))
        {
            finished = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        finished,
        "expected InstallFinished(success=true), got events: {:?}",
        events.lock().unwrap()
    );
    {
        let guard = events.lock().unwrap();
        assert!(guard.iter().any(|e| matches!(
            e,
            CodexEvent::InstallOutput { stream, line, .. }
                if stream == "stdout" && line.contains("@openai/codex")
        )));
        assert!(guard.iter().any(|e| matches!(
            e,
            CodexEvent::InstallOutput { stream, line, .. }
                if stream == "stderr" && line.contains("warn line")
        )));
    }

    // Now launch a long-running installer and verify single-flight rejection + cancel reaping.
    let slow_script = dir.join("fake-npm-slow");
    std::fs::write(&slow_script, "#!/bin/sh\nexec /bin/sleep 30\n").unwrap();
    std::fs::set_permissions(&slow_script, std::fs::Permissions::from_mode(0o755)).unwrap();

    events.lock().unwrap().clear();
    mgr.start_install_with_command(
        "npm",
        &slow_script,
        &[],
        "npm install -g @openai/codex",
        Arc::clone(&sink),
    )
    .unwrap();

    // Capture child PID while running, and verify a second concurrent install is rejected.
    let child_pid = mgr
        .install_job
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .child
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .id();
    let dup_err = mgr
        .start_install_with_command(
            "npm",
            &ok_script,
            &[],
            "npm install -g @openai/codex",
            Arc::clone(&sink),
        )
        .unwrap_err();
    assert!(dup_err.contains("already in progress"));

    // Cancel must kill + reap the child leaving zero orphans and emit cancelled=true.
    mgr.cancel_install();
    let rc = unsafe { libc::kill(child_pid as libc::pid_t, 0) };
    assert_ne!(rc, 0, "cancelled install child {child_pid} must be reaped");

    let mut saw_cancelled = false;
    for _ in 0..100 {
        if events.lock().unwrap().iter().any(|e| {
            matches!(
                e,
                CodexEvent::InstallFinished {
                    success: false,
                    cancelled: true,
                    ..
                }
            )
        }) {
            saw_cancelled = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(saw_cancelled, "expected InstallFinished(cancelled=true)");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn model_list_parses_data_models_default_hidden_and_degrades_gracefully() {
    // 1. Official `result.data` shape with `model`, `displayName`, `isDefault`, and `hidden`.
    let parsed_data = parse_model_list(&json!({
        "data": [
            {
                "id": "gpt-5.3-codex",
                "model": "gpt-5.3-codex",
                "displayName": "GPT-5.3 Codex",
                "description": "Latest agentic coding model",
                "isDefault": true,
                "hidden": false
            },
            {
                "id": "internal-hidden",
                "model": "internal-hidden",
                "displayName": "Internal Hidden",
                "hidden": true
            },
            {
                "id": "gpt-5.4",
                "displayName": "GPT-5.4",
                "isDefault": false
            },
            {
                "id": "gpt-5.3-codex",
                "displayName": "Duplicate should be ignored"
            }
        ]
    }));
    assert_eq!(parsed_data.len(), 2);
    assert_eq!(parsed_data[0].id, "gpt-5.3-codex");
    assert_eq!(parsed_data[0].display_name, "GPT-5.3 Codex");
    assert_eq!(
        parsed_data[0].description.as_deref(),
        Some("Latest agentic coding model")
    );
    assert!(parsed_data[0].is_default);
    assert_eq!(parsed_data[1].id, "gpt-5.4");
    assert!(!parsed_data[1].is_default);

    // 2. Alternate `result.models` shape with snake_case `is_default` and `name`.
    let parsed_models = parse_model_list(&json!({
        "models": [
            { "id": "o3", "name": "o3 Reasoning", "is_default": true }
        ]
    }));
    assert_eq!(parsed_models.len(), 1);
    assert_eq!(parsed_models[0].id, "o3");
    assert_eq!(parsed_models[0].display_name, "o3 Reasoning");
    assert!(parsed_models[0].is_default);

    // 3. Live mock transport: verifies `model/list` RPC, graceful degradation on unsupported
    // RPC error (-32601), and omitting `model` on `turn/start` when None/empty.
    let ws = tmpdir("codex-models-ws");
    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();
    let fail_models = Arc::new(AtomicBool::new(false));
    let fail_models_srv = Arc::clone(&fail_models);
    let saw_turn_without_model = Arc::new(AtomicBool::new(false));
    let saw_turn_without_model_srv = Arc::clone(&saw_turn_without_model);

    let srv = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        while reader.read_line(&mut line).unwrap_or(0) > 0 {
            let val: Value = serde_json::from_str(&line).unwrap();
            line.clear();
            let id = val.get("id").cloned();
            if let Some(method) = val.get("method").and_then(|v| v.as_str()) {
                match method {
                    "initialize" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.181.0"}}})
                        )
                        .unwrap();
                    }
                    "model/list" => {
                        if fail_models_srv.load(Ordering::SeqCst) {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}})
                            )
                            .unwrap();
                        } else {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({
                                    "jsonrpc":"2.0",
                                    "id":id,
                                    "result": {
                                        "data": [
                                            { "id": "gpt-5.3-codex", "displayName": "GPT-5.3 Codex", "isDefault": true },
                                            { "id": "hidden-m", "displayName": "Hidden", "hidden": true }
                                        ]
                                    }
                                })
                            )
                            .unwrap();
                        }
                    }
                    "thread/resume" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":val["params"]["threadId"]}}})
                        )
                        .unwrap();
                    }
                    "turn/start" => {
                        if val["params"].get("model").is_none() {
                            saw_turn_without_model_srv.store(true, Ordering::SeqCst);
                        }
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-m1","status":"in_progress"}}})
                        )
                        .unwrap();
                    }
                    _ => {}
                }
            }
        }
    });

    let session = CodexSession::start_with_transport(
        ws.clone(),
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        Arc::new(|_| {}),
    )
    .unwrap();
    let mgr = CodexManager::new();
    mgr.install_session(session);

    let models = mgr.model_list().unwrap();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].id, "gpt-5.3-codex");
    assert!(models[0].is_default);

    // When older CLI returns Method Not Found, model_list returns empty Vec without error.
    fail_models.store(true, Ordering::SeqCst);
    let fallback = mgr.model_list().unwrap();
    assert!(fallback.is_empty());

    // When model is empty/None, turn_start omits `model` so ~/.codex/config.toml default applies.
    mgr.turn_start("thr-1", "hi", &[], Some(""), Some("on-request"))
        .unwrap();
    assert!(saw_turn_without_model.load(Ordering::SeqCst));

    mgr.disconnect_all();
    let _ = srv.join();
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn historical_thread_auto_resumes_once_and_caches_subsequent_turns() {
    let ws = tmpdir("codex-resume-once");
    let canon = crate::canonicalize_strict(&ws).unwrap();
    let canon_str = canon.to_string_lossy().into_owned();
    let grants = Grants::default();
    grants.grant(&ws);

    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();
    let recorded_methods: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let recorded_srv = Arc::clone(&recorded_methods);

    let srv = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        let mut loaded = HashSet::new();
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                let id = val.get("id").cloned();
                let params = val.get("params").cloned().unwrap_or(Value::Null);
                recorded_srv
                    .lock()
                    .unwrap()
                    .push((method.to_string(), params.clone()));
                match method {
                    "initialize" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                        )
                        .unwrap();
                    }
                    "thread/list" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"data":[{"id":"thr-hist-1","title":"Old chat"}]}})
                        )
                        .unwrap();
                    }
                    "thread/resume" => {
                        let tid = params["threadId"].as_str().unwrap().to_string();
                        loaded.insert(tid.clone());
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":tid}}})
                        )
                        .unwrap();
                    }
                    "turn/start" => {
                        let tid = params["threadId"].as_str().unwrap();
                        if !loaded.contains(tid) {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":format!("thread not found: {tid}")}})
                            )
                            .unwrap();
                        } else {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-ok","status":"in_progress"}}})
                            )
                            .unwrap();
                        }
                    }
                    _ => {}
                }
            }
        }
    });

    let session = CodexSession::start_with_transport(
        canon.clone(),
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        Arc::new(|_| {}),
    )
    .unwrap();
    let mgr = CodexManager::new();
    mgr.install_session(session);

    let threads = mgr.thread_list(&grants, &canon_str).unwrap();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].id, "thr-hist-1");

    // 1. First turn on historical thread -> calls thread/resume with cwd & policy, then turn/start.
    let r1 = mgr
        .turn_start("thr-hist-1", "First message", &[], None, Some("on-request"))
        .unwrap();
    assert_eq!(r1.turn_id, "turn-ok");

    // 2. Second turn on same thread -> cached in loaded_threads, MUST NOT call thread/resume again.
    let r2 = mgr
        .turn_start(
            "thr-hist-1",
            "Second message",
            &[],
            None,
            Some("on-request"),
        )
        .unwrap();
    assert_eq!(r2.turn_id, "turn-ok");

    let log = recorded_methods.lock().unwrap();
    let relevant: Vec<&str> = log
        .iter()
        .map(|(m, _)| m.as_str())
        .filter(|m| *m == "thread/resume" || *m == "turn/start")
        .collect();
    assert_eq!(relevant, vec!["thread/resume", "turn/start", "turn/start"]);

    let resume_params = &log.iter().find(|(m, _)| m == "thread/resume").unwrap().1;
    assert_eq!(resume_params["threadId"], "thr-hist-1");
    assert_eq!(resume_params["cwd"], canon_str);
    assert_eq!(resume_params["approvalPolicy"], "on-request");

    mgr.disconnect_all();
    let _ = srv.join();
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn turn_start_self_heals_evicted_thread_on_thread_not_found_once() {
    let ws = tmpdir("codex-evicted-retry");
    let canon = crate::canonicalize_strict(&ws).unwrap();
    let canon_str = canon.to_string_lossy().into_owned();
    let grants = Grants::default();
    grants.grant(&ws);

    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();
    let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let methods_srv = Arc::clone(&methods);

    let srv = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        let mut turn_attempts = 0usize;
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                let id = val.get("id").cloned();
                methods_srv.lock().unwrap().push(method.to_string());
                match method {
                    "initialize" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                        )
                        .unwrap();
                    }
                    "thread/start" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":"thr-evicted","title":"Fresh"}}})
                        )
                        .unwrap();
                    }
                    "thread/resume" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"thread":{"id":"thr-evicted"}}})
                        )
                        .unwrap();
                    }
                    "turn/start" => {
                        turn_attempts += 1;
                        if turn_attempts == 1 {
                            // Simulate server having evicted the previously started thread.
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"Thread Not Found: thr-evicted"}})
                            )
                            .unwrap();
                        } else {
                            writeln!(
                                s2c_w,
                                "{}",
                                json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-recovered","status":"in_progress"}}})
                            )
                            .unwrap();
                        }
                    }
                    _ => {}
                }
            }
        }
    });

    let session = CodexSession::start_with_transport(
        canon.clone(),
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        Arc::new(|_| {}),
    )
    .unwrap();
    let mgr = CodexManager::new();
    mgr.install_session(session);

    // Starting the thread populates `loaded_threads` without calling `thread/resume`.
    let started = mgr.thread_start(&grants, &canon_str).unwrap();
    assert_eq!(started.id, "thr-evicted");

    // First `turn/start` fails with `Thread Not Found`, triggers one `thread/resume`, then retries and succeeds.
    let res = mgr
        .turn_start("thr-evicted", "Retry me", &[], None, Some("on-request"))
        .unwrap();
    assert_eq!(res.turn_id, "turn-recovered");

    let log = methods.lock().unwrap();
    let seq: Vec<&str> = log
        .iter()
        .map(|s| s.as_str())
        .filter(|m| matches!(*m, "thread/start" | "thread/resume" | "turn/start"))
        .collect();
    assert_eq!(
        seq,
        vec!["thread/start", "turn/start", "thread/resume", "turn/start"]
    );

    mgr.disconnect_all();
    let _ = srv.join();
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn legacy_server_method_not_found_on_thread_resume_degrades_gracefully() {
    let ws = tmpdir("codex-legacy-resume");
    let canon = crate::canonicalize_strict(&ws).unwrap();

    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();
    let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let methods_srv = Arc::clone(&methods);

    let srv = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                let id = val.get("id").cloned();
                methods_srv.lock().unwrap().push(method.to_string());
                match method {
                    "initialize" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.150.0"}}})
                        )
                        .unwrap();
                    }
                    "thread/resume" => {
                        // Standard JSON-RPC -32601 with custom wording.
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported RPC"}})
                        )
                        .unwrap();
                    }
                    "turn/start" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"turn":{"id":"turn-legacy","status":"in_progress"}}})
                        )
                        .unwrap();
                    }
                    _ => {}
                }
            }
        }
    });

    let session = CodexSession::start_with_transport(
        canon,
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        Arc::new(|_| {}),
    )
    .unwrap();
    let mgr = CodexManager::new();
    mgr.install_session(session);

    let r1 = mgr
        .turn_start("thr-legacy", "Hello legacy", &[], None, Some("on-request"))
        .unwrap();
    assert_eq!(r1.turn_id, "turn-legacy");

    // Subsequent turn does not re-probe `thread/resume`.
    let r2 = mgr
        .turn_start("thr-legacy", "Second legacy", &[], None, Some("on-request"))
        .unwrap();
    assert_eq!(r2.turn_id, "turn-legacy");

    let log = methods.lock().unwrap();
    let seq: Vec<&str> = log
        .iter()
        .map(|s| s.as_str())
        .filter(|m| *m == "thread/resume" || *m == "turn/start")
        .collect();
    assert_eq!(seq, vec!["thread/resume", "turn/start", "turn/start"]);

    mgr.disconnect_all();
    let _ = srv.join();
    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn permanently_deleted_thread_returns_clear_error_without_infinite_retry() {
    let ws = tmpdir("codex-deleted-thread");
    let canon = crate::canonicalize_strict(&ws).unwrap();

    let (c2s_w, c2s_r) = mem_pipe();
    let (mut s2c_w, s2c_r) = mem_pipe();
    let methods: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let methods_srv = Arc::clone(&methods);

    let srv = std::thread::spawn(move || {
        let mut reader = BufReader::new(c2s_r);
        let mut line = String::new();
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(method) = val.get("method").and_then(|m| m.as_str()) {
                let id = val.get("id").cloned();
                methods_srv.lock().unwrap().push(method.to_string());
                match method {
                    "initialize" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"result":{"serverInfo":{"name":"mock","version":"0.182.0"}}})
                        )
                        .unwrap();
                    }
                    "thread/resume" | "turn/start" => {
                        writeln!(
                            s2c_w,
                            "{}",
                            json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"thread not found: thr-gone"}})
                        )
                        .unwrap();
                    }
                    _ => {}
                }
            }
        }
    });

    let session = CodexSession::start_with_transport(
        canon,
        "/mock/codex".into(),
        Box::new(BufReader::new(s2c_r)),
        Box::new(c2s_w),
        None,
        None,
        Arc::new(|_| {}),
    )
    .unwrap();
    let mgr = CodexManager::new();
    mgr.install_session(session);

    let err = mgr
        .turn_start(
            "thr-gone",
            "Ping deleted thread",
            &[],
            None,
            Some("on-request"),
        )
        .unwrap_err();
    assert!(
        err.to_ascii_lowercase().contains("thread not found"),
        "expected clear thread-not-found error, got: {err}"
    );

    let log = methods.lock().unwrap();
    let resume_count = log.iter().filter(|m| m.as_str() == "thread/resume").count();
    let turn_count = log.iter().filter(|m| m.as_str() == "turn/start").count();
    assert_eq!(resume_count, 1, "must not retry thread/resume in a loop");
    assert_eq!(
        turn_count, 0,
        "must not call turn/start after resume already failed"
    );

    mgr.disconnect_all();
    let _ = srv.join();
    let _ = std::fs::remove_dir_all(&ws);
}
