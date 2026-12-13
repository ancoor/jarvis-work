//! Guided Docker Desktop set-up for an installed copy: detect it, download the official
//! installer (resumable), run it elevated, survive the restart it may ask for, and start Docker.
//! Decisions are pure functions (table-tested); `InstallSteps` is the seam the real machine
//! sits behind, so the install state machine runs in tests against a fake.
//! The UI never parses `detail`; it picks words from `failKind`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::first_run;

const WIN_URL: &str = "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe";
const MAC_X64_URL: &str = "https://desktop.docker.com/mac/main/amd64/Docker.dmg";
const MAC_ARM_URL: &str = "https://desktop.docker.com/mac/main/arm64/Docker.dmg";
const DOWNLOAD_PAGE: &str = "https://www.docker.com/products/docker-desktop/";
const START_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Windows,
    Macos,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Arch {
    X64,
    Arm64,
}

pub fn platform() -> Platform {
    if cfg!(windows) {
        Platform::Windows
    } else if cfg!(target_os = "macos") {
        Platform::Macos
    } else {
        Platform::Other
    }
}

pub fn arch() -> Arch {
    if cfg!(target_arch = "aarch64") { Arch::Arm64 } else { Arch::X64 }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DockerState {
    Missing,
    InstalledNotRunning,
    Running,
    NeedsRestart,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DockerStatus {
    pub state: DockerState,
    pub platform: Platform,
    pub arch: Arch,
}

/// Running wins (an answering Docker needs nothing). Then a pending restart (a half-installed Docker
/// cannot answer yet), then "on disk but not answering", else missing.
pub fn classify_state(info_ok: bool, installed: bool, restart_pending: bool) -> DockerState {
    if info_ok {
        DockerState::Running
    } else if restart_pending {
        DockerState::NeedsRestart
    } else if installed {
        DockerState::InstalledNotRunning
    } else {
        DockerState::Missing
    }
}

/// Where Docker Desktop lives, most likely first.
pub fn desktop_candidates(platform: Platform, program_files: Option<&str>, local_app_data: Option<&str>) -> Vec<PathBuf> {
    match platform {
        Platform::Windows => {
            let mut v = vec![];
            if let Some(p) = program_files {
                v.push(PathBuf::from(p).join("Docker").join("Docker").join("Docker Desktop.exe"));
            }
            if let Some(l) = local_app_data {
                v.push(PathBuf::from(l).join("Programs").join("Docker").join("Docker").join("Docker Desktop.exe"));
            }
            v
        }
        Platform::Macos => vec![PathBuf::from("/Applications/Docker.app")],
        Platform::Other => vec![],
    }
}

pub fn find_desktop_exe() -> Option<PathBuf> {
    let pf = std::env::var("ProgramFiles").ok();
    let la = std::env::var("LOCALAPPDATA").ok();
    desktop_candidates(platform(), pf.as_deref(), la.as_deref()).into_iter().find(|p| p.exists())
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let _ = cmd;
}

/// `docker info`, abandoned after `limit` (it can hang while Docker is starting).
pub fn docker_info_ok(limit: Duration) -> bool {
    let mut cmd = Command::new("docker");
    cmd.arg("info").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    hide_window(&mut cmd);
    let Ok(mut child) = cmd.spawn() else { return false };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return s.success(),
            Ok(None) if start.elapsed() >= limit => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(150)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Seconds since the machine booted (Windows only; elsewhere unknown).
pub fn uptime_secs() -> Option<u64> {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetTickCount64() -> u64;
        }
        // SAFETY: takes no arguments and only reads the system tick counter.
        Some(unsafe { GetTickCount64() } / 1000)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

// ---------------------------------------------------------------- failure classification

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallFail {
    DownloadFailed,
    DiskFull,
    AdminDeclined,
    VirtualizationOff,
    WindowsTooOld,
    InstallerFailed,
    UnsupportedMac,
    RestartDeclined,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallOutcome {
    Success,
    RestartNeeded,
    Failed(InstallFail),
}

/// Maps the installer's exit code and its (or PowerShell's / osascript's) output to an outcome.
pub fn classify_install(exit: Option<i32>, output: &str) -> InstallOutcome {
    let o = output.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| o.contains(n));
    if matches!(exit, Some(3010) | Some(1641)) {
        return InstallOutcome::RestartNeeded;
    }
    if exit == Some(0) {
        return if has(&["restart is required", "restart required", "reboot is required", "restart your computer", "restart the computer"]) {
            InstallOutcome::RestartNeeded
        } else {
            InstallOutcome::Success
        };
    }
    let kind = if exit == Some(1223) || has(&["canceled by the user", "cancelled by the user", "user canceled", "user cancelled", "(-128)"]) {
        InstallFail::AdminDeclined
    } else if exit == Some(112) || has(&["not enough space", "no space left", "disk is full", "insufficient disk", "not enough disk"]) {
        InstallFail::DiskFull
    } else if has(&["virtualization"]) {
        InstallFail::VirtualizationOff
    } else if has(&["requires windows", "windows version", "unsupported os", "unsupported windows", "windows 10 version", "build 19045"]) {
        InstallFail::WindowsTooOld
    } else {
        InstallFail::InstallerFailed
    };
    InstallOutcome::Failed(kind)
}

/// curl exit codes: 23 is a write error (disk full or blocked); everything else is a failed download.
pub fn classify_download_exit(code: Option<i32>) -> InstallFail {
    match code {
        Some(23) => InstallFail::DiskFull,
        _ => InstallFail::DownloadFailed,
    }
}

pub fn download_url(platform: Platform, arch: Arch) -> Option<&'static str> {
    match (platform, arch) {
        (Platform::Windows, _) => Some(WIN_URL),
        (Platform::Macos, Arch::X64) => Some(MAC_X64_URL),
        (Platform::Macos, Arch::Arm64) => Some(MAC_ARM_URL),
        (Platform::Other, _) => None,
    }
}

pub fn installer_file_name(platform: Platform) -> &'static str {
    if platform == Platform::Macos { "Docker.dmg" } else { "Docker Desktop Installer.exe" }
}

/// The last `Content-Length` in a `curl -sIL` header dump (the one after redirects).
pub fn parse_content_length(headers: &str) -> Option<u64> {
    headers
        .lines()
        .filter_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("content-length") { v.trim().parse::<u64>().ok() } else { None }
        })
        .next_back()
}

/// Seconds left, from the bytes moved since this run began. None until there is a believable rate.
pub fn eta_secs(received: u64, baseline: u64, total: Option<u64>, elapsed_ms: u64) -> Option<u64> {
    let total = total?;
    let moved = received.checked_sub(baseline)?;
    if elapsed_ms < 2000 || moved == 0 || received >= total {
        return None;
    }
    let rate = moved as f64 / (elapsed_ms as f64 / 1000.0);
    Some(((total - received) as f64 / rate).ceil() as u64)
}

/// The PowerShell that runs the installer elevated and reports its exit code (1223 = UAC declined).
pub fn windows_install_script(installer: &Path) -> String {
    let path = installer.display().to_string().replace('\'', "''");
    format!(
        "try {{ $p = Start-Process -FilePath '{path}' -ArgumentList 'install','--quiet','--accept-license','--backend=wsl-2' -Verb RunAs -Wait -PassThru; exit $p.ExitCode }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 1223 }}"
    )
}

// ---------------------------------------------------------------- install state

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Idle,
    Downloading,
    Installing,
    RestartNeeded,
    Waiting,
    Done,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    pub phase: Phase,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub eta_s: Option<u64>,
    pub fail_kind: Option<InstallFail>,
    pub detail: Option<String>,
}

impl InstallStatus {
    fn idle() -> Self {
        InstallStatus { phase: Phase::Idle, received_bytes: 0, total_bytes: None, eta_s: None, fail_kind: None, detail: None }
    }
}

pub struct InstallState {
    status: Mutex<InstallStatus>,
    cancel: AtomicBool,
    running: AtomicBool,
    children: ChildTracker,
}

impl Default for InstallState {
    fn default() -> Self {
        InstallState { status: Mutex::new(InstallStatus::idle()), cancel: AtomicBool::new(false), running: AtomicBool::new(false), children: ChildTracker::default() }
    }
}

impl InstallState {
    pub fn snapshot(&self) -> InstallStatus {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    fn update(&self, f: impl FnOnce(&mut InstallStatus)) {
        f(&mut self.status.lock().unwrap_or_else(|e| e.into_inner()));
    }
    fn set_phase(&self, phase: Phase) {
        self.update(|s| {
            s.phase = phase;
            s.fail_kind = None;
            s.detail = None;
            if phase != Phase::Downloading {
                s.eta_s = None;
            }
        });
    }
    fn fail(&self, kind: InstallFail, detail: String) {
        self.update(|s| {
            s.phase = Phase::Failed;
            s.fail_kind = Some(kind);
            s.detail = Some(detail);
            s.eta_s = None;
        });
    }
    /// Claims the single worker slot (download/install or start-Docker). False when one is running.
    fn try_claim(&self) -> bool {
        self.running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
    fn release(&self) {
        self.running.store(false, Ordering::SeqCst);
    }
}

/// Pids of children this module spawned (curl, the installer's PowerShell), so quitting can kill them.
/// Once closed, nothing new registers: a worker that races the quit kills its own child.
#[derive(Default)]
pub struct ChildTracker {
    pids: Mutex<std::collections::HashSet<u32>>,
    closed: AtomicBool,
}

impl ChildTracker {
    /// False when the tracker is closed: the caller must kill the child itself.
    pub fn register(&self, pid: u32) -> bool {
        let mut p = self.pids.lock().unwrap_or_else(|e| e.into_inner());
        if self.closed.load(Ordering::SeqCst) {
            return false;
        }
        p.insert(pid);
        true
    }
    pub fn unregister(&self, pid: u32) {
        self.pids.lock().unwrap_or_else(|e| e.into_inner()).remove(&pid);
    }
    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.pids.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
    /// Closes the tracker and kills every registered child with `killer`, then forgets them.
    pub fn kill_all(&self, killer: &dyn Fn(u32)) {
        let mut p = self.pids.lock().unwrap_or_else(|e| e.into_inner());
        self.closed.store(true, Ordering::SeqCst);
        for pid in p.drain() {
            killer(pid);
        }
    }
}

fn kill_pid(pid: u32) {
    let mut c = if cfg!(windows) {
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]);
        c
    } else {
        let mut c = Command::new("kill");
        c.args(["-9", &pid.to_string()]);
        c
    };
    hide_window(&mut c);
    let _ = c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Called when the app quits: stops any download or installer child and tells the workers to stop.
pub fn shutdown(app: &AppHandle) {
    let state = app.state::<InstallState>();
    state.cancel.store(true, Ordering::SeqCst);
    state.children.kill_all(&kill_pid);
}

pub enum DownloadError {
    Cancelled,
    Failed(InstallFail, String),
}

pub struct InstallerRun {
    pub exit: Option<i32>,
    pub output: String,
}

/// Everything the install flow does to the machine.
pub trait InstallSteps {
    /// Cheap checks before downloading anything (unsupported platform or macOS).
    fn preflight(&self) -> Result<(), (InstallFail, String)>;
    /// Downloads (resuming) and returns the installer path. `progress(received, total)`.
    fn download(&self, progress: &mut dyn FnMut(u64, Option<u64>), cancel: &AtomicBool) -> Result<PathBuf, DownloadError>;
    fn run_installer(&self, installer: &Path) -> InstallerRun;
    /// After a clean install with no restart pending (macOS opens Docker here).
    fn after_success(&self, installer: &Path);
    fn mark_restart_pending(&self);
}

/// preflight -> download -> install -> done | restartNeeded, with every failure classified.
pub fn run_install_flow(steps: &dyn InstallSteps, state: &InstallState) {
    state.cancel.store(false, Ordering::SeqCst);
    if let Err((kind, detail)) = steps.preflight() {
        state.fail(kind, detail);
        return;
    }
    state.update(|s| *s = InstallStatus { phase: Phase::Downloading, ..InstallStatus::idle() });
    let started = Instant::now();
    let mut baseline: Option<u64> = None;
    let downloaded = steps.download(
        &mut |received, total| {
            let base = *baseline.get_or_insert(received);
            let eta = eta_secs(received, base, total, started.elapsed().as_millis() as u64);
            state.update(|s| {
                s.received_bytes = received;
                s.total_bytes = total;
                s.eta_s = eta;
            });
        },
        &state.cancel,
    );
    let path = match downloaded {
        Ok(p) => p,
        Err(DownloadError::Cancelled) => {
            state.update(|s| *s = InstallStatus::idle());
            return;
        }
        Err(DownloadError::Failed(kind, detail)) => {
            state.fail(kind, detail);
            return;
        }
    };
    state.set_phase(Phase::Installing);
    let run = steps.run_installer(&path);
    match classify_install(run.exit, &run.output) {
        InstallOutcome::Success => {
            steps.after_success(&path);
            state.set_phase(Phase::Done);
        }
        InstallOutcome::RestartNeeded => {
            steps.mark_restart_pending();
            state.set_phase(Phase::RestartNeeded);
        }
        InstallOutcome::Failed(kind) => {
            let chars: Vec<char> = run.output.chars().collect();
            let tail: String = chars[chars.len().saturating_sub(600)..].iter().collect();
            state.fail(kind, format!("exit {:?}: {}", run.exit, tail.trim()));
        }
    }
}

// ---------------------------------------------------------------- the real machine

struct RealSteps<'a> {
    tracker: &'a ChildTracker,
    dir: PathBuf,
    data_dir: PathBuf,
    platform: Platform,
    arch: Arch,
}

fn curl() -> Command {
    let mut c = Command::new("curl");
    c.stdin(Stdio::null());
    hide_window(&mut c);
    c
}

/// Runs a command to completion and captures its output. The child is tracked while it runs and
/// always waited for (or killed, if the app is quitting).
fn run_capture(cmd: &mut Command, tracker: &ChildTracker) -> InstallerRun {
    hide_window(cmd);
    let child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => return InstallerRun { exit: None, output: format!("couldn't run it: {e}") },
    };
    let pid = child.id();
    if !tracker.register(pid) {
        let _ = child.kill();
        let _ = child.wait();
        return InstallerRun { exit: None, output: "JARVIS is quitting".into() };
    }
    let out = child.wait_with_output();
    tracker.unregister(pid);
    match out {
        Ok(o) => InstallerRun { exit: o.status.code(), output: format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)) },
        Err(e) => InstallerRun { exit: None, output: format!("couldn't read its output: {e}") },
    }
}

fn file_len(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

impl InstallSteps for RealSteps<'_> {
    fn preflight(&self) -> Result<(), (InstallFail, String)> {
        match self.platform {
            Platform::Other => Err((InstallFail::InstallerFailed, "Automatic Docker set-up is not available on this system.".into())),
            Platform::Macos => {
                let major = Command::new("sw_vers").arg("-productVersion").output().ok().and_then(|o| crate::syscheck::parse_macos_major(&String::from_utf8_lossy(&o.stdout)));
                match major {
                    Some(m) if m < crate::syscheck::MIN_MACOS_MAJOR => Err((InstallFail::UnsupportedMac, format!("macOS {m} is too old for Docker Desktop."))),
                    _ => Ok(()),
                }
            }
            Platform::Windows => Ok(()),
        }
    }

    fn download(&self, progress: &mut dyn FnMut(u64, Option<u64>), cancel: &AtomicBool) -> Result<PathBuf, DownloadError> {
        let fail = |k: InstallFail, d: String| DownloadError::Failed(k, d);
        let url = download_url(self.platform, self.arch).ok_or_else(|| fail(InstallFail::DownloadFailed, "no download for this system".into()))?;
        std::fs::create_dir_all(&self.dir).map_err(|e| fail(InstallFail::DiskFull, format!("couldn't create {}: {e}", self.dir.display())))?;
        let name = installer_file_name(self.platform);
        let fin = self.dir.join(name);
        let part = self.dir.join(format!("{name}.part"));
        let total = parse_content_length(&run_capture(curl().args(["-sIL", "--max-time", "30", url]), self.tracker).output);
        if fin.is_file() {
            if total == Some(file_len(&fin)) {
                progress(file_len(&fin), total);
                return Ok(fin);
            }
            let _ = std::fs::remove_file(&fin);
        }
        if total.is_some_and(|t| file_len(&part) > t) {
            let _ = std::fs::remove_file(&part);
        }
        if total != Some(file_len(&part)) {
            let mut child = curl()
                .args(["-L", "--fail", "-sS", "-C", "-", "-o"])
                .arg(&part)
                .arg(url)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| fail(InstallFail::DownloadFailed, format!("couldn't run curl: {e}")))?;
            let pid = child.id();
            if !self.tracker.register(pid) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(DownloadError::Cancelled);
            }
            let code = loop {
                if cancel.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    self.tracker.unregister(pid);
                    return Err(DownloadError::Cancelled);
                }
                match child.try_wait() {
                    Ok(Some(s)) => break s.code(),
                    Ok(None) => {
                        progress(file_len(&part), total);
                        std::thread::sleep(Duration::from_millis(400));
                    }
                    Err(e) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        self.tracker.unregister(pid);
                        return Err(fail(InstallFail::DownloadFailed, format!("curl: {e}")));
                    }
                }
            };
            self.tracker.unregister(pid);
            if code != Some(0) {
                if code == Some(33) {
                    let _ = std::fs::remove_file(&part); // server refused the resume point: start over next time
                }
                return Err(fail(classify_download_exit(code), format!("curl exit {code:?}")));
            }
        }
        let got = file_len(&part);
        let complete = match total {
            Some(t) => got == t,
            None => got > 1_000_000,
        };
        if !complete {
            let _ = std::fs::remove_file(&part);
            return Err(fail(InstallFail::DownloadFailed, format!("downloaded {got} bytes, expected {total:?}")));
        }
        std::fs::rename(&part, &fin).map_err(|e| fail(InstallFail::DiskFull, format!("couldn't finish the download: {e}")))?;
        progress(got, total);
        Ok(fin)
    }

    fn run_installer(&self, installer: &Path) -> InstallerRun {
        match self.platform {
            Platform::Windows => run_capture(Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &windows_install_script(installer)]), self.tracker),
            Platform::Macos => {
                // UNPROVEN on a real Mac.
                let attach = run_capture(Command::new("hdiutil").args(["attach", "-nobrowse", "-quiet"]).arg(installer), self.tracker);
                if attach.exit != Some(0) {
                    return attach;
                }
                let script = "do shell script \"/Volumes/Docker/Docker.app/Contents/MacOS/install --accept-license\" with administrator privileges";
                let run = run_capture(Command::new("osascript").args(["-e", script]), self.tracker);
                run_capture(Command::new("hdiutil").args(["detach", "/Volumes/Docker", "-quiet"]), self.tracker);
                run
            }
            Platform::Other => InstallerRun { exit: None, output: "unsupported".into() },
        }
    }

    fn after_success(&self, installer: &Path) {
        let _ = std::fs::remove_file(installer);
        if self.platform == Platform::Macos {
            let _ = Command::new("open").args(["-a", "Docker"]).status();
        }
    }

    fn mark_restart_pending(&self) {
        let _ = first_run::set_docker(&self.data_dir, "restartNeeded", true, first_run::now_secs());
    }
}

/// Starts Docker Desktop (if not answering) and waits for `docker info`.
fn start_docker_blocking(state: &InstallState, data_dir: &Path) {
    state.set_phase(Phase::Waiting);
    if !docker_info_ok(Duration::from_secs(8)) {
        let Some(exe) = find_desktop_exe() else {
            state.fail(InstallFail::InstallerFailed, "Docker Desktop was not found.".into());
            return;
        };
        let mut cmd = if exe.extension().is_some_and(|e| e == "app") {
            let mut c = Command::new("open");
            c.arg("-a").arg(&exe);
            c
        } else {
            Command::new(&exe)
        };
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if let Err(e) = cmd.spawn() {
            state.fail(InstallFail::InstallerFailed, format!("couldn't start Docker Desktop: {e}"));
            return;
        }
        let start = Instant::now();
        loop {
            if docker_info_ok(Duration::from_secs(8)) {
                break;
            }
            if state.cancel.load(Ordering::SeqCst) {
                return; // the app is quitting
            }
            if start.elapsed() >= START_TIMEOUT {
                state.fail(InstallFail::InstallerFailed, "Docker Desktop didn't become ready in 3 minutes.".into());
                return;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    }
    let _ = first_run::set_docker(data_dir, "done", false, first_run::now_secs());
    state.set_phase(Phase::Done);
}

// ---------------------------------------------------------------- commands

fn open_url(url: &str) -> Result<(), String> {
    let mut cmd = match platform() {
        Platform::Windows => {
            let mut c = Command::new("rundll32");
            c.args(["url.dll,FileProtocolHandler", url]);
            c
        }
        Platform::Macos => {
            let mut c = Command::new("open");
            c.arg(url);
            c
        }
        Platform::Other => {
            let mut c = Command::new("xdg-open");
            c.arg(url);
            c
        }
    };
    hide_window(&mut cmd);
    cmd.stdin(Stdio::null()).status().map(|_| ()).map_err(|e| format!("couldn't open the browser: {e}"))
}

#[tauri::command]
pub async fn docker_status(app: AppHandle) -> Result<DockerStatus, String> {
    let dir = first_run::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let marker = first_run::read(&dir);
        let pending = marker.as_ref().is_some_and(|m| first_run::restart_still_pending(m.docker.restart_pending, m.docker.restart_at, first_run::now_secs(), uptime_secs()));
        let info_ok = docker_info_ok(Duration::from_secs(8));
        if info_ok && marker.as_ref().is_some_and(|m| m.docker.restart_pending) {
            let _ = first_run::set_docker(&dir, "done", false, first_run::now_secs());
        }
        let state = classify_state(info_ok, find_desktop_exe().is_some(), pending);
        DockerStatus { state, platform: platform(), arch: arch() }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn docker_install_start(app: AppHandle) -> Result<(), String> {
    let data_dir = first_run::data_dir(&app)?;
    let state = app.state::<InstallState>();
    // Idempotent: a worker already running, or a finished install waiting on a restart, is left alone.
    if matches!(state.snapshot().phase, Phase::RestartNeeded | Phase::Done) || !state.try_claim() {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<InstallState>();
        let steps = RealSteps { tracker: &state.children, dir: data_dir.join("downloads"), data_dir, platform: platform(), arch: arch() };
        run_install_flow(&steps, &state);
        state.release();
    });
    Ok(())
}

#[tauri::command]
pub fn docker_install_cancel(app: AppHandle) {
    app.state::<InstallState>().cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn docker_install_status(app: AppHandle) -> InstallStatus {
    app.state::<InstallState>().snapshot()
}

#[tauri::command]
pub fn docker_open_download_page() -> Result<(), String> {
    open_url(DOWNLOAD_PAGE)
}

#[tauri::command]
pub fn docker_start(app: AppHandle) -> Result<(), String> {
    let data_dir = first_run::data_dir(&app)?;
    let state = app.state::<InstallState>();
    if !state.try_claim() {
        return Ok(());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<InstallState>();
        start_docker_blocking(&state, &data_dir);
        state.release();
    });
    Ok(())
}

#[tauri::command]
pub fn restart_computer(app: AppHandle) -> Result<(), String> {
    let mut cmd = match platform() {
        Platform::Windows => {
            let mut c = Command::new("shutdown");
            c.args(["/r", "/t", "15"]);
            c
        }
        Platform::Macos => {
            let mut c = Command::new("osascript");
            c.args(["-e", "tell application \"System Events\" to restart"]);
            c
        }
        Platform::Other => return Err("Restarting from JARVIS is not available on this system.".into()),
    };
    hide_window(&mut cmd);
    let result = cmd.stdin(Stdio::null()).output();
    match result {
        Ok(o) if o.status.success() => Ok(()),
        other => {
            let detail = match other {
                Ok(o) => String::from_utf8_lossy(&o.stderr).trim().to_string(),
                Err(e) => e.to_string(),
            };
            app.state::<InstallState>().fail(InstallFail::RestartDeclined, detail.clone());
            Err(detail)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn state_classification_table() {
        use DockerState::*;
        // (info_ok, installed, restart_pending) -> state
        let table = [
            (true, true, false, Running),
            (true, false, false, Running),
            (true, true, true, Running),
            (false, true, true, NeedsRestart),
            (false, false, true, NeedsRestart),
            (false, true, false, InstalledNotRunning),
            (false, false, false, Missing),
        ];
        for (i, inst, p, want) in table {
            assert_eq!(classify_state(i, inst, p), want, "info={i} installed={inst} pending={p}");
        }
    }

    #[test]
    fn desktop_is_looked_for_in_both_windows_locations_and_the_mac_applications_folder() {
        let w = desktop_candidates(Platform::Windows, Some("C:\\Program Files"), Some("C:\\Users\\a\\AppData\\Local"));
        assert_eq!(w.len(), 2);
        assert!(w[0].starts_with("C:\\Program Files"));
        assert!(w[1].to_string_lossy().contains("Programs"));
        assert_eq!(desktop_candidates(Platform::Windows, None, None).len(), 0);
        assert_eq!(desktop_candidates(Platform::Macos, None, None), vec![PathBuf::from("/Applications/Docker.app")]);
        assert!(desktop_candidates(Platform::Other, Some("x"), Some("y")).is_empty());
    }

    #[test]
    fn install_exit_table() {
        use InstallFail::*;
        use InstallOutcome::*;
        let table: Vec<(Option<i32>, &str, InstallOutcome)> = vec![
            (Some(0), "", Success),
            (Some(0), "Installation succeeded", Success),
            (Some(3010), "", RestartNeeded),
            (Some(1641), "", RestartNeeded),
            (Some(0), "A restart is required to finish", RestartNeeded),
            (Some(1223), "The operation was canceled by the user.", Failed(AdminDeclined)),
            (Some(1), "The operation was canceled by the user", Failed(AdminDeclined)),
            (None, "execution error: User canceled. (-128)", Failed(AdminDeclined)),
            (Some(112), "", Failed(DiskFull)),
            (Some(1), "There is not enough space on the disk", Failed(DiskFull)),
            (Some(1), "Hardware assisted virtualization is disabled in the BIOS", Failed(VirtualizationOff)),
            (Some(1), "Docker Desktop requires Windows 10 version 22H2", Failed(WindowsTooOld)),
            (Some(1), "something broke", Failed(InstallerFailed)),
            (None, "couldn't run it", Failed(InstallerFailed)),
            (Some(5), "", Failed(InstallerFailed)),
        ];
        for (code, out, want) in table {
            assert_eq!(classify_install(code, out), want, "exit={code:?} out={out:?}");
        }
    }

    #[test]
    fn download_exit_table() {
        assert_eq!(classify_download_exit(Some(23)), InstallFail::DiskFull);
        for c in [Some(6), Some(7), Some(22), Some(28), Some(33), None] {
            assert_eq!(classify_download_exit(c), InstallFail::DownloadFailed);
        }
    }

    #[test]
    fn urls_per_platform_and_arch() {
        assert!(download_url(Platform::Windows, Arch::X64).unwrap().ends_with("Docker%20Desktop%20Installer.exe"));
        assert!(download_url(Platform::Macos, Arch::X64).unwrap().contains("/mac/main/amd64/Docker.dmg"));
        assert!(download_url(Platform::Macos, Arch::Arm64).unwrap().contains("/mac/main/arm64/Docker.dmg"));
        assert!(download_url(Platform::Other, Arch::X64).is_none());
    }

    #[test]
    fn content_length_takes_the_last_response() {
        let h = "HTTP/1.1 302 Found\r\nContent-Length: 0\r\nLocation: x\r\n\r\nHTTP/2 200\r\ncontent-length: 123456\r\n\r\n";
        assert_eq!(parse_content_length(h), Some(123456));
        assert_eq!(parse_content_length("HTTP/1.1 200 OK\r\n"), None);
    }

    #[test]
    fn eta_waits_for_a_believable_rate() {
        assert_eq!(eta_secs(1000, 0, Some(10_000), 1000), None, "too early");
        assert_eq!(eta_secs(0, 0, Some(10_000), 5000), None, "nothing moved");
        assert_eq!(eta_secs(1000, 0, None, 5000), None, "unknown total");
        // 1000 bytes in 5 s = 200 B/s; 9000 left -> 45 s
        assert_eq!(eta_secs(1000, 0, Some(10_000), 5000), Some(45));
        // a resumed download measures only what moved this run
        assert_eq!(eta_secs(5000, 4000, Some(6000), 5000), Some(5));
        assert_eq!(eta_secs(10_000, 0, Some(10_000), 5000), None);
    }

    #[test]
    fn the_windows_script_quotes_the_path_and_asks_for_elevation() {
        let s = windows_install_script(Path::new("C:\\Users\\O'Neil\\Docker Desktop Installer.exe"));
        assert!(s.contains("'C:\\Users\\O''Neil\\Docker Desktop Installer.exe'"));
        assert!(s.contains("-Verb RunAs -Wait -PassThru"));
        assert!(s.contains("'install','--quiet','--accept-license','--backend=wsl-2'"));
        assert!(s.contains("exit 1223"));
    }

    #[test]
    fn status_serialises_to_the_contract_shape() {
        let st = InstallStatus { phase: Phase::RestartNeeded, received_bytes: 5, total_bytes: Some(9), eta_s: None, fail_kind: Some(InstallFail::RestartDeclined), detail: None };
        let v = serde_json::to_value(&st).unwrap();
        assert_eq!(v["phase"], "restartNeeded");
        assert_eq!(v["receivedBytes"], 5);
        assert_eq!(v["totalBytes"], 9);
        assert!(v["etaS"].is_null());
        assert_eq!(v["failKind"], "restartDeclined");
        let d = serde_json::to_value(DockerStatus { state: DockerState::InstalledNotRunning, platform: Platform::Macos, arch: Arch::Arm64 }).unwrap();
        assert_eq!(d["state"], "installedNotRunning");
        assert_eq!(d["platform"], "macos");
        assert_eq!(d["arch"], "arm64");
        let kinds = ["downloadFailed", "diskFull", "adminDeclined", "virtualizationOff", "windowsTooOld", "installerFailed", "unsupportedMac", "restartDeclined"];
        let all = [InstallFail::DownloadFailed, InstallFail::DiskFull, InstallFail::AdminDeclined, InstallFail::VirtualizationOff, InstallFail::WindowsTooOld, InstallFail::InstallerFailed, InstallFail::UnsupportedMac, InstallFail::RestartDeclined];
        for (k, w) in all.iter().zip(kinds) {
            assert_eq!(serde_json::to_value(k).unwrap(), w);
        }
        for (p, w) in [(Phase::Idle, "idle"), (Phase::Downloading, "downloading"), (Phase::Installing, "installing"), (Phase::Waiting, "waiting"), (Phase::Done, "done"), (Phase::Failed, "failed")] {
            assert_eq!(serde_json::to_value(p).unwrap(), w);
        }
    }

    struct Fake {
        pre: Result<(), (InstallFail, String)>,
        dl: RefCell<Option<Result<PathBuf, DownloadError>>>,
        run: InstallerRun,
        log: RefCell<Vec<&'static str>>,
        cancel_during_download: bool,
    }
    impl InstallSteps for Fake {
        fn preflight(&self) -> Result<(), (InstallFail, String)> {
            self.pre.clone()
        }
        fn download(&self, progress: &mut dyn FnMut(u64, Option<u64>), cancel: &AtomicBool) -> Result<PathBuf, DownloadError> {
            self.log.borrow_mut().push("download");
            progress(10, Some(100));
            if self.cancel_during_download {
                cancel.store(true, Ordering::SeqCst);
                return Err(DownloadError::Cancelled);
            }
            self.dl.borrow_mut().take().unwrap()
        }
        fn run_installer(&self, _: &Path) -> InstallerRun {
            self.log.borrow_mut().push("install");
            InstallerRun { exit: self.run.exit, output: self.run.output.clone() }
        }
        fn after_success(&self, _: &Path) {
            self.log.borrow_mut().push("after");
        }
        fn mark_restart_pending(&self) {
            self.log.borrow_mut().push("mark");
        }
    }
    fn fake(exit: Option<i32>, out: &str) -> Fake {
        Fake { pre: Ok(()), dl: RefCell::new(Some(Ok(PathBuf::from("i.exe")))), run: InstallerRun { exit, output: out.into() }, log: RefCell::new(vec![]), cancel_during_download: false }
    }

    #[test]
    fn a_clean_install_ends_done() {
        let (f, st) = (fake(Some(0), ""), InstallState::default());
        run_install_flow(&f, &st);
        assert_eq!(st.snapshot().phase, Phase::Done);
        assert_eq!(*f.log.borrow(), vec!["download", "install", "after"]);
        assert_eq!(st.snapshot().received_bytes, 10);
        assert_eq!(st.snapshot().total_bytes, Some(100));
    }

    #[test]
    fn a_restart_request_writes_the_marker_and_waits() {
        let (f, st) = (fake(Some(3010), ""), InstallState::default());
        run_install_flow(&f, &st);
        assert_eq!(st.snapshot().phase, Phase::RestartNeeded);
        assert_eq!(*f.log.borrow(), vec!["download", "install", "mark"]);
    }

    #[test]
    fn a_declined_uac_fails_as_admin_declined() {
        let (f, st) = (fake(Some(1223), "canceled by the user"), InstallState::default());
        run_install_flow(&f, &st);
        let s = st.snapshot();
        assert_eq!((s.phase, s.fail_kind), (Phase::Failed, Some(InstallFail::AdminDeclined)));
        assert!(s.detail.is_some());
    }

    #[test]
    fn a_failed_download_never_runs_the_installer() {
        let f = fake(Some(0), "");
        *f.dl.borrow_mut() = Some(Err(DownloadError::Failed(InstallFail::DownloadFailed, "curl exit 6".into())));
        let st = InstallState::default();
        run_install_flow(&f, &st);
        assert_eq!(st.snapshot().fail_kind, Some(InstallFail::DownloadFailed));
        assert_eq!(*f.log.borrow(), vec!["download"]);
    }

    #[test]
    fn preflight_failure_stops_before_downloading() {
        let mut f = fake(Some(0), "");
        f.pre = Err((InstallFail::UnsupportedMac, "old".into()));
        let st = InstallState::default();
        run_install_flow(&f, &st);
        assert_eq!(st.snapshot().fail_kind, Some(InstallFail::UnsupportedMac));
        assert!(f.log.borrow().is_empty());
    }

    #[test]
    fn cancelling_a_download_returns_to_idle() {
        let mut f = fake(Some(0), "");
        f.cancel_during_download = true;
        let st = InstallState::default();
        run_install_flow(&f, &st);
        assert_eq!(st.snapshot(), InstallStatus::idle());
        assert_eq!(*f.log.borrow(), vec!["download"]);
    }

    #[test]
    fn shutdown_kills_every_tracked_child_and_clears_them() {
        let t = ChildTracker::default();
        assert!(t.register(10));
        assert!(t.register(11));
        t.unregister(10);
        let killed = RefCell::new(vec![]);
        t.kill_all(&|p| killed.borrow_mut().push(p));
        assert_eq!(*killed.borrow(), vec![11]);
        assert_eq!(t.count(), 0);
    }

    #[test]
    fn nothing_registers_after_shutdown() {
        let t = ChildTracker::default();
        t.kill_all(&|_| {});
        assert!(!t.register(5), "a racing worker must kill its own child");
        assert_eq!(t.count(), 0);
    }

    #[test]
    fn run_capture_waits_for_the_child_and_forgets_it() {
        let t = ChildTracker::default();
        let mut c = if cfg!(windows) { let mut c = Command::new("cmd"); c.args(["/C", "echo hi"]); c } else { let mut c = Command::new("sh"); c.args(["-c", "echo hi"]); c };
        let r = run_capture(&mut c, &t);
        assert_eq!(r.exit, Some(0));
        assert!(r.output.contains("hi"));
        assert_eq!(t.count(), 0);
        t.kill_all(&|_| {});
        let r = run_capture(&mut if cfg!(windows) { let mut c = Command::new("cmd"); c.args(["/C", "echo hi"]); c } else { let mut c = Command::new("sh"); c.args(["-c", "echo hi"]); c }, &t);
        assert_eq!(r.exit, None, "a closed tracker refuses to run work");
    }

    #[test]
    fn only_one_worker_can_hold_the_slot() {
        let st = InstallState::default();
        assert!(st.try_claim());
        assert!(!st.try_claim());
        st.release();
        assert!(st.try_claim());
    }
}
