//! Cross-platform 3-layer anti-ghost-process guard and foreground process detection
//! (ADR 0010 §2.3, Issue #161).
//!
//! - Layer 1 (normal close / app exit / Drop): signal the full process group
//!   (`SIGHUP` -> 300ms -> `SIGTERM` -> 200ms -> `SIGKILL` on Unix; `TerminateJobObject`
//!   on Windows) and synchronously reap the child (`wait`) so zero zombie (`Z`) or
//!   orphan processes remain.
//! - Layer 2 (Unix abnormal host crash): ensure `FD_CLOEXEC` on PTY master fd so
//!   kernel delivers `SIGHUP` when master closes; on Linux additionally set
//!   `prctl(PR_SET_PDEATHSIG, SIGTERM)` in `pre_exec` with a parent-death race guard.
//! - Layer 3 (Windows abnormal host crash): bind the ConPTY child process into a
//!   Win32 Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.

use portable_pty::{Child, CommandBuilder, MasterPty, PtyPair};
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::io::RawFd;

/// Specification used to construct either a `portable_pty::CommandBuilder` or a
/// Linux `std::process::Command` with `PR_SET_PDEATHSIG`.
#[derive(Debug, Clone)]
pub struct ShellCommandSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
}

impl ShellCommandSpec {
    pub fn to_command_builder(&self) -> CommandBuilder {
        let mut cmd = CommandBuilder::new(&self.program);
        for arg in &self.args {
            cmd.arg(arg);
        }
        cmd.cwd(&self.cwd);
        for (k, v) in &self.env {
            cmd.env(k, v);
        }
        cmd
    }
}

/// Foreground child process status for close-confirmation prompts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForegroundProcessStatus {
    pub has_foreground_process: bool,
    pub process_name: Option<String>,
}

/// Platform-specific guard held for the lifetime of a terminal session.
pub struct ProcessGuard {
    #[cfg(windows)]
    job: Option<WindowsJobGuard>,
    #[cfg(not(windows))]
    _unix_marker: (),
}

impl ProcessGuard {
    /// Enforces master-fd protections (`FD_CLOEXEC` on Unix) BEFORE spawning
    /// the child process so the master descriptor can never leak across `exec`.
    #[cfg(unix)]
    pub fn prepare_master(master: &dyn MasterPty) -> Result<(), String> {
        if let Some(fd) = master.as_raw_fd() {
            ensure_cloexec(fd)?;
        }
        Ok(())
    }

    #[cfg(windows)]
    pub fn prepare_master(_master: &dyn MasterPty) -> Result<(), String> {
        Ok(())
    }

    /// Flushes kernel PTY queues and switches the shared open file description
    /// to `O_NONBLOCK` before closing descriptors during `terminate()`, so
    /// `portable-pty`'s `UnixMasterWriter::drop` (which writes `\n + VEOF`)
    /// and any trailing `reader.read()` can never block in the kernel on a full
    /// PTY buffer.
    #[cfg(unix)]
    pub fn prepare_master_for_close(master: Option<&dyn MasterPty>) {
        if let Some(fd) = master.and_then(|m| m.as_raw_fd()) {
            unsafe {
                let _ = libc::tcflush(fd, libc::TCIOFLUSH);
                let flags = libc::fcntl(fd, libc::F_GETFL);
                if flags != -1 {
                    let _ = libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
                }
            }
        }
    }

    #[cfg(windows)]
    pub fn prepare_master_for_close(_master: Option<&dyn MasterPty>) {}

    /// Creates the OS-level crash-cleanup guard and binds the newly spawned child.
    #[cfg(unix)]
    pub fn attach_child(master: &dyn MasterPty, _child: &dyn Child) -> Result<Self, String> {
        if let Some(fd) = master.as_raw_fd() {
            ensure_cloexec(fd)?;
        }
        Ok(Self { _unix_marker: () })
    }

    /// Creates a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and
    /// assigns the spawned ConPTY child process to it (Layer 3).
    #[cfg(windows)]
    pub fn attach_child(_master: &dyn MasterPty, child: &dyn Child) -> Result<Self, String> {
        let job = WindowsJobGuard::create_and_assign(child)?;
        Ok(Self { job: Some(job) })
    }

    /// Terminates the session's entire process tree and synchronously reaps `child`.
    #[cfg(unix)]
    pub fn terminate_and_reap(
        &mut self,
        child: &mut Box<dyn Child + Send + Sync>,
        shell_pid: Option<u32>,
        master: Option<&dyn MasterPty>,
    ) -> Option<i32> {
        let fg_pgid = master.and_then(|m| m.process_group_leader());
        let master_fd = master.and_then(|m| m.as_raw_fd());
        terminate_unix_process_tree(child, shell_pid, fg_pgid, master_fd)
    }

    /// Terminates the Windows Job Object (killing the whole process tree) and reaps `child`.
    #[cfg(windows)]
    pub fn terminate_and_reap(
        &mut self,
        child: &mut Box<dyn Child + Send + Sync>,
        _shell_pid: Option<u32>,
        _master: Option<&dyn MasterPty>,
    ) -> Option<i32> {
        if let Ok(Some(status)) = child.try_wait() {
            self.job.take();
            return Some(status.exit_code() as i32);
        }

        if let Some(job) = self.job.as_ref() {
            job.terminate_job();
        }
        let _ = child.kill();

        let deadline = Instant::now() + Duration::from_millis(500);
        let code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status.exit_code() as i32),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break child.wait().ok().map(|s| s.exit_code() as i32);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break None,
            }
        };
        // Drop Job handle after reaping to release kernel object.
        self.job.take();
        code
    }

    /// Detects whether a foreground child process is currently running inside the shell.
    #[cfg(unix)]
    pub fn has_foreground_process(
        &self,
        master: &dyn MasterPty,
        shell_pid: Option<u32>,
    ) -> ForegroundProcessStatus {
        let Some(shell_pid) = shell_pid else {
            return ForegroundProcessStatus {
                has_foreground_process: false,
                process_name: None,
            };
        };
        let Some(fg_pgid) = master.process_group_leader() else {
            return ForegroundProcessStatus {
                has_foreground_process: false,
                process_name: None,
            };
        };
        if fg_pgid > 0 && fg_pgid as u32 != shell_pid {
            ForegroundProcessStatus {
                has_foreground_process: true,
                process_name: lookup_unix_process_name(fg_pgid),
            }
        } else {
            ForegroundProcessStatus {
                has_foreground_process: false,
                process_name: None,
            }
        }
    }

    /// Detects whether a child process is running inside the Windows Job Object.
    #[cfg(windows)]
    pub fn has_foreground_process(
        &self,
        _master: &dyn MasterPty,
        _shell_pid: Option<u32>,
    ) -> ForegroundProcessStatus {
        let active = self
            .job
            .as_ref()
            .and_then(|job| job.active_process_count())
            .unwrap_or(0);
        ForegroundProcessStatus {
            has_foreground_process: active > 1,
            process_name: None,
        }
    }
}

/// Spawns `spec` inside `pair`, injecting Linux `PR_SET_PDEATHSIG(SIGTERM)` on Linux
/// (Layer 2) while delegating to `portable-pty` on macOS and Windows.
pub fn spawn_pty_command(
    pair: &PtyPair,
    spec: &ShellCommandSpec,
) -> Result<Box<dyn Child + Send + Sync>, String> {
    #[cfg(target_os = "linux")]
    {
        if let Some(tty_path) = pair.master.tty_name() {
            return spawn_linux_with_pdeathsig(&tty_path, spec);
        }
    }

    let cmd = spec.to_command_builder();
    pair.slave
        .spawn_command(cmd)
        .map_err(|e| format!("failed to spawn shell `{}`: {e}", spec.program))
}

#[cfg(target_os = "linux")]
struct LinuxSpawnRequest {
    tty_path: PathBuf,
    spec: ShellCommandSpec,
    reply: std::sync::mpsc::SyncSender<Result<Box<dyn Child + Send + Sync>, String>>,
}

/// Returns the channel to a dedicated host-lifetime spawner thread on Linux.
///
/// Linux `PR_SET_PDEATHSIG` monitors the calling *thread* (`task_struct`), not
/// the process TGID. Spawning directly from a short-lived Tokio `spawn_blocking`
/// worker thread would send `SIGTERM` to the user's shell once that idle worker
/// thread exits (~10s). Routing spawns through a single persistent thread ensures
/// `PR_SET_PDEATHSIG(SIGTERM)` fires only when the host process itself exits or
/// crashes.
#[cfg(target_os = "linux")]
fn linux_spawner_tx() -> &'static std::sync::mpsc::Sender<LinuxSpawnRequest> {
    use std::sync::{mpsc, OnceLock};

    static SPAWNER: OnceLock<mpsc::Sender<LinuxSpawnRequest>> = OnceLock::new();
    SPAWNER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<LinuxSpawnRequest>();
        std::thread::Builder::new()
            .name("pty-spawner-linux".to_string())
            .spawn(move || {
                while let Ok(req) = rx.recv() {
                    let res = spawn_linux_with_pdeathsig_direct(&req.tty_path, &req.spec);
                    let _ = req.reply.send(res);
                }
            })
            .expect("failed to start persistent linux PTY spawner thread");
        tx
    })
}

#[cfg(target_os = "linux")]
fn spawn_linux_with_pdeathsig(
    tty_path: &std::path::Path,
    spec: &ShellCommandSpec,
) -> Result<Box<dyn Child + Send + Sync>, String> {
    let (reply_tx, reply_rx) = std::sync::mpsc::sync_channel(1);
    linux_spawner_tx()
        .send(LinuxSpawnRequest {
            tty_path: tty_path.to_path_buf(),
            spec: spec.clone(),
            reply: reply_tx,
        })
        .map_err(|_| "linux PTY spawner thread is unavailable".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "linux PTY spawner thread closed before replying".to_string())?
}

#[cfg(target_os = "linux")]
fn spawn_linux_with_pdeathsig_direct(
    tty_path: &std::path::Path,
    spec: &ShellCommandSpec,
) -> Result<Box<dyn Child + Send + Sync>, String> {
    use std::fs::OpenOptions;
    use std::io;
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let slave = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOCTTY | libc::O_CLOEXEC)
        .open(tty_path)
        .map_err(|e| format!("failed to open PTY slave `{}`: {e}", tty_path.display()))?;

    let stdin_fd = slave
        .try_clone()
        .map_err(|e| format!("failed to clone PTY slave stdin: {e}"))?;
    let stdout_fd = slave
        .try_clone()
        .map_err(|e| format!("failed to clone PTY slave stdout: {e}"))?;
    let stderr_fd = slave;

    let parent_pid = unsafe { libc::getpid() };

    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(Stdio::from(stdin_fd))
        .stdout(Stdio::from(stdout_fd))
        .stderr(Stdio::from(stderr_fd));
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }

    // SAFETY: Runs in the forked child right before `exec`. Only strictly
    // async-signal-safe raw `libc` syscalls are invoked (zero heap allocations,
    // zero directory walks, and Rust's internal O_CLOEXEC error pipe stays intact).
    unsafe {
        cmd.pre_exec(move || {
            for signo in [
                libc::SIGCHLD,
                libc::SIGHUP,
                libc::SIGINT,
                libc::SIGQUIT,
                libc::SIGTERM,
                libc::SIGALRM,
            ] {
                libc::signal(signo, libc::SIG_DFL);
            }

            let empty_set: libc::sigset_t = std::mem::zeroed();
            libc::sigprocmask(libc::SIG_SETMASK, &empty_set, std::ptr::null_mut());

            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }

            #[allow(clippy::cast_lossless)]
            if libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
                return Err(io::Error::last_os_error());
            }

            // Layer 2 (Linux): request SIGTERM if the host process crashes (e.g. SIGKILL).
            if libc::prctl(
                libc::PR_SET_PDEATHSIG,
                libc::SIGTERM as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            ) == -1
            {
                return Err(io::Error::last_os_error());
            }

            // Close the race window where parent died between fork() and prctl().
            if libc::getppid() != parent_pid {
                libc::_exit(1);
            }

            Ok(())
        });
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn shell `{}`: {e}", spec.program))?;
    child.stdin.take();
    child.stdout.take();
    child.stderr.take();
    Ok(Box::new(child))
}

#[cfg(unix)]
pub fn ensure_cloexec(fd: RawFd) -> Result<(), String> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags == -1 {
        return Err(format!(
            "fcntl(F_GETFD) failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    if (flags & libc::FD_CLOEXEC) == 0 {
        let rc = unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) };
        if rc == -1 {
            return Err(format!(
                "fcntl(F_SETFD, FD_CLOEXEC) failed: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

#[cfg(all(unix, test))]
pub fn has_cloexec(fd: RawFd) -> bool {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    flags != -1 && (flags & libc::FD_CLOEXEC) != 0
}

#[cfg(unix)]
fn signal_group(pgid: libc::pid_t, sig: libc::c_int) {
    if pgid > 1 {
        unsafe {
            // `kill(-pgid, sig)` delivers to the entire process group.
            let _ = libc::kill(-pgid, sig);
        }
    }
}

#[cfg(unix)]
fn flush_pty(master_fd: Option<RawFd>) {
    if let Some(fd) = master_fd {
        unsafe {
            let _ = libc::tcflush(fd, libc::TCIOFLUSH);
        }
    }
}

#[cfg(unix)]
fn wait_until_exited(
    child: &mut Box<dyn Child + Send + Sync>,
    master_fd: Option<RawFd>,
    timeout: Duration,
) -> Option<i32> {
    let deadline = Instant::now() + timeout;
    loop {
        flush_pty(master_fd);
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.exit_code() as i32),
            Ok(None) => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return None,
        }
    }
}

#[cfg(unix)]
fn terminate_unix_process_tree(
    child: &mut Box<dyn Child + Send + Sync>,
    shell_pid: Option<u32>,
    fg_pgid: Option<libc::pid_t>,
    master_fd: Option<RawFd>,
) -> Option<i32> {
    if let Ok(Some(status)) = child.try_wait() {
        return Some(status.exit_code() as i32);
    }

    let shell_pgid = shell_pid.map(|p| p as libc::pid_t);
    let extra_fg = fg_pgid.filter(|&fg| fg > 1 && Some(fg) != shell_pgid);

    // Step 1: graceful SIGHUP to shell process group (and distinct foreground group if any).
    if let Some(fg) = extra_fg {
        signal_group(fg, libc::SIGHUP);
    }
    if let Some(pgid) = shell_pgid {
        signal_group(pgid, libc::SIGHUP);
    }
    if let Some(code) = wait_until_exited(child, master_fd, Duration::from_millis(300)) {
        if let Some(fg) = extra_fg {
            signal_group(fg, libc::SIGTERM);
        }
        return Some(code);
    }

    // Step 2: escalate to SIGTERM.
    if let Some(fg) = extra_fg {
        signal_group(fg, libc::SIGTERM);
    }
    if let Some(pgid) = shell_pgid {
        signal_group(pgid, libc::SIGTERM);
    }
    if let Some(code) = wait_until_exited(child, master_fd, Duration::from_millis(200)) {
        if let Some(fg) = extra_fg {
            signal_group(fg, libc::SIGKILL);
        }
        return Some(code);
    }

    // Step 3: force SIGKILL directly to the process group and child PID, flush
    // the PTY queue repeatedly while reaping so macOS XNU `pts_close()`/`ttywait()`
    // cannot stall on unread output, and fall back to synchronous `wait()` for
    // zero zombies.
    if let Some(fg) = extra_fg {
        signal_group(fg, libc::SIGKILL);
    }
    if let Some(pgid) = shell_pgid {
        signal_group(pgid, libc::SIGKILL);
        unsafe {
            let _ = libc::kill(pgid, libc::SIGKILL);
        }
    }
    if let Some(code) = wait_until_exited(child, master_fd, Duration::from_millis(200)) {
        return Some(code);
    }

    flush_pty(master_fd);
    let _ = child.kill();
    flush_pty(master_fd);
    child.wait().ok().map(|s| s.exit_code() as i32)
}

#[cfg(target_os = "macos")]
fn lookup_unix_process_name(pid: libc::pid_t) -> Option<String> {
    let mut buf = [0u8; 256];
    let len =
        unsafe { libc::proc_name(pid, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    let nul = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let name = String::from_utf8_lossy(&slice[..nul]).trim().to_string();
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

#[cfg(target_os = "linux")]
fn lookup_unix_process_name(pid: libc::pid_t) -> Option<String> {
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    let trimmed = comm.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
fn lookup_unix_process_name(_pid: libc::pid_t) -> Option<String> {
    None
}

// ---- Layer 3: Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) ----

#[cfg(windows)]
pub struct WindowsJobGuard {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for WindowsJobGuard {}
#[cfg(windows)]
unsafe impl Sync for WindowsJobGuard {}

#[cfg(windows)]
impl WindowsJobGuard {
    pub fn create_and_assign(child: &dyn Child) -> Result<Self, String> {
        use std::mem::{size_of, zeroed};
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };

        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() || job == INVALID_HANDLE_VALUE {
            return Err(format!(
                "CreateJobObjectW failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let guard = Self { handle: job };

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let ok = unsafe {
            SetInformationJobObject(
                guard.handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(format!(
                "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let mut owned_proc: HANDLE = null_mut();
        let proc_handle: HANDLE = if let Some(raw) = child.as_raw_handle() {
            raw as HANDLE
        } else if let Some(pid) = child.process_id() {
            let h = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                return Err(format!(
                    "OpenProcess({pid}) failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            owned_proc = h;
            h
        } else {
            return Err("cannot assign child without handle or PID to Job Object".to_string());
        };

        let assign_ok = unsafe { AssignProcessToJobObject(guard.handle, proc_handle) };
        if !owned_proc.is_null() {
            unsafe {
                CloseHandle(owned_proc);
            }
        }
        if assign_ok == 0 {
            return Err(format!(
                "AssignProcessToJobObject failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        Ok(guard)
    }

    pub fn terminate_job(&self) {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        if !self.handle.is_null() {
            unsafe {
                let _ = TerminateJobObject(self.handle, 1);
            }
        }
    }

    pub fn active_process_count(&self) -> Option<u32> {
        use std::mem::{size_of, zeroed};
        use std::ptr::null_mut;
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        };

        if self.handle.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
        let ok = unsafe {
            QueryInformationJobObject(
                self.handle,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut _,
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            )
        };
        if ok == 0 {
            None
        } else {
            Some(info.ActiveProcesses)
        }
    }
}

#[cfg(windows)]
impl Drop for WindowsJobGuard {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        if !self.handle.is_null() {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
            self.handle = std::ptr::null_mut();
        }
    }
}
