//! Boot state: what the shell is doing between "window open" and "API
//! answering". The webview polls `boot_status` (one mechanism, safe across
//! reloads and retries). The shell owns every timeout; the UI never decides a
//! boot has failed because it is slow. "Ready" is not a Rust stage: the UI
//! declares it when the API's own /health answers.

use std::sync::Mutex;
use std::time::Instant;

use tauri::{AppHandle, Manager};

use crate::ml_sidecar::{self, MlState};
use crate::resources;
use crate::sidecar::{self, SidecarConfig, SidecarState};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    /// Before `ensure` has looked at Docker: says nothing about what is or is not running.
    Checking,
    Docker,
    Database,
    Engine,
}

/// Closed set of causes. The UI picks its words from the kind and never parses `detail`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailKind {
    DockerMissing,
    DockerTimeout,
    ComposeFailed,
    DatabaseTimeout,
    NoRepoRoot,
    EngineSpawn,
    EngineExited,
    Internal,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Failure {
    pub stage: Stage,
    pub kind: FailKind,
    /// The raw message, shown only under "Details".
    pub detail: String,
}

struct Inner {
    stage: Stage,
    stage_since: Instant,
    running: bool,
    failed: Option<Failure>,
}

pub struct BootState(Mutex<Inner>);

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootStatus {
    pub stage: Stage,
    pub stage_elapsed_ms: u64,
    pub running: bool,
    pub failed: Option<Failure>,
}

impl Default for BootState {
    fn default() -> Self {
        BootState(Mutex::new(Inner { stage: Stage::Checking, stage_since: Instant::now(), running: false, failed: None }))
    }
}

impl BootState {
    /// Claims the right to run the boot sequence. False when one is already running.
    pub fn try_begin(&self) -> bool {
        let mut s = self.0.lock().unwrap();
        if s.running {
            return false;
        }
        s.running = true;
        s.failed = None;
        // A retry starts a fresh clock: the old elapsed time must not make it look slow at once.
        s.stage_since = Instant::now();
        true
    }

    pub fn stage(&self) -> Stage {
        self.0.lock().unwrap().stage
    }

    /// Moves to a stage. Re-reporting the current stage keeps its start time.
    pub fn set_stage(&self, stage: Stage) {
        let mut s = self.0.lock().unwrap();
        if s.stage != stage {
            s.stage = stage;
            s.stage_since = Instant::now();
        }
    }

    pub fn fail(&self, stage: Stage, kind: FailKind, detail: String) {
        let mut s = self.0.lock().unwrap();
        if s.stage != stage {
            s.stage = stage;
            s.stage_since = Instant::now();
        }
        // `running` is cleared only by the RunGuard, so a Retry cannot start while the thread is still ending.
        s.failed = Some(Failure { stage, kind, detail });
    }

    pub fn status(&self) -> BootStatus {
        let s = self.0.lock().unwrap();
        BootStatus {
            stage: s.stage,
            stage_elapsed_ms: s.stage_since.elapsed().as_millis() as u64,
            running: s.running,
            failed: s.failed.clone(),
        }
    }
}

/// Ends a run: clears `running`, and if the run neither finished nor recorded a
/// failure (a panic), records `Internal` so the UI offers Retry instead of waiting forever.
pub struct RunGuard<'a> {
    state: &'a BootState,
    finished: bool,
}

impl<'a> RunGuard<'a> {
    pub fn new(state: &'a BootState) -> Self {
        RunGuard { state, finished: false }
    }
    pub fn finish(&mut self) {
        self.finished = true;
    }
}

impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        let mut s = self.state.0.lock().unwrap_or_else(|e| e.into_inner());
        s.running = false;
        if !self.finished && s.failed.is_none() {
            let stage = s.stage;
            s.failed = Some(Failure { stage, kind: FailKind::Internal, detail: "the startup task stopped unexpectedly".into() });
        }
    }
}

/// Everything a boot (and a retry) needs. Never serialised, never leaves Rust.
pub struct BootPlan {
    pub database_url: String,
    pub master_key_hex: String,
    pub token: String,
    pub time_zone: String,
    pub port: u16,
    pub ml_port: u16,
    pub ml_token: String,
}

/// Starts the boot sequence on its own thread unless one is already running.
/// Startup and Retry both come through here.
pub fn spawn_boot(app: &AppHandle) -> bool {
    if !app.state::<BootState>().try_begin() {
        return false;
    }
    let app = app.clone();
    std::thread::spawn(move || run_boot(&app));
    true
}

/// ensure -> ML sidecar -> API sidecar. Every step skips what is already up, so
/// re-running it after a failure resumes from the failed step. A failed ensure
/// stops here: the API is not started without its database.
fn run_boot(app: &AppHandle) {
    let state = app.state::<BootState>();
    let mut guard = RunGuard::new(&state);
    let plan = app.state::<BootPlan>();

    let db_port = resources::url_port(&plan.database_url);
    if let Err((kind, detail)) = resources::ensure(db_port, &mut |s| state.set_stage(s)) {
        eprintln!("[resources] {detail}");
        let stage = state.stage();
        state.fail(stage, kind, detail);
        guard.finish();
        return;
    }
    state.set_stage(Stage::Engine);

    // ML sidecar first (parsing + local voice), so the API can use it. Not a stage; never fatal.
    let ml = {
        let ml_state = app.state::<MlState>();
        let running = ml_state.child.lock().unwrap().is_some();
        if running {
            ml_state.info.lock().unwrap().clone()
        } else {
            ml_sidecar::start(app, plan.ml_port, plan.ml_token.clone())
        }
    };

    if app.state::<SidecarState>().child.lock().unwrap().is_none() {
        let config = SidecarConfig {
            database_url: plan.database_url.clone(),
            master_key_hex: plan.master_key_hex.clone(),
            token: plan.token.clone(),
            time_zone: plan.time_zone.clone(),
            ml,
        };
        if let Err(e) = sidecar::start(app, config, plan.port) {
            eprintln!("[api] failed to start: {e}");
            state.fail(Stage::Engine, FailKind::EngineSpawn, e);
        }
    }
    guard.finish();
}

#[tauri::command]
pub fn boot_status(state: tauri::State<'_, BootState>) -> BootStatus {
    state.status()
}

/// Re-runs the idempotent boot sequence. A no-op while one is already running.
#[tauri::command]
pub fn retry_boot(app: AppHandle) -> Result<(), String> {
    spawn_boot(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn try_begin_is_exclusive_until_the_run_ends() {
        let s = BootState::default();
        assert!(s.try_begin());
        assert!(!s.try_begin());
        drop(RunGuard::new(&s));
        assert!(s.try_begin());
    }

    #[test]
    fn a_new_boot_starts_in_checking_not_docker() {
        let st = BootState::default().status();
        assert_eq!(st.stage, Stage::Checking);
        assert_eq!(serde_json::to_string(&Stage::Checking).unwrap(), "\"checking\"");
    }

    #[test]
    fn try_begin_resets_the_stage_clock() {
        let s = BootState::default();
        s.try_begin();
        s.fail(Stage::Database, FailKind::DatabaseTimeout, "x".into());
        drop(RunGuard::new(&s));
        std::thread::sleep(std::time::Duration::from_millis(40));
        assert!(s.status().stage_elapsed_ms >= 40);
        assert!(s.try_begin());
        assert!(s.status().stage_elapsed_ms < 40, "retry must not inherit the old elapsed time");
    }

    #[test]
    fn try_begin_clears_the_previous_failure() {
        let s = BootState::default();
        assert!(s.try_begin());
        s.fail(Stage::Database, FailKind::DatabaseTimeout, "x".into());
        assert!(s.status().failed.is_some());
        drop(RunGuard::new(&s));
        assert!(s.try_begin());
        assert!(s.status().failed.is_none());
    }

    #[test]
    fn fail_records_stage_and_kind_and_leaves_running_to_the_guard() {
        let s = BootState::default();
        s.try_begin();
        let g = RunGuard::new(&s);
        s.fail(Stage::Database, FailKind::ComposeFailed, "boom".into());
        let st = s.status();
        assert!(st.running, "still running until the guard drops, so try_begin cannot race the ending thread");
        assert!(!s.try_begin());
        drop(g);
        assert!(!s.status().running);
        assert!(s.try_begin());
        s.fail(Stage::Database, FailKind::ComposeFailed, "boom".into());
        let st = s.status();
        assert_eq!(st.stage, Stage::Database);
        assert_eq!(st.failed, Some(Failure { stage: Stage::Database, kind: FailKind::ComposeFailed, detail: "boom".into() }));
    }

    #[test]
    fn a_stage_change_resets_elapsed_and_the_same_stage_does_not() {
        let s = BootState::default();
        std::thread::sleep(std::time::Duration::from_millis(30));
        s.set_stage(Stage::Checking);
        assert!(s.status().stage_elapsed_ms >= 30);
        s.set_stage(Stage::Database);
        assert!(s.status().stage_elapsed_ms < 30);
        assert_eq!(s.status().stage, Stage::Database);
    }

    #[test]
    fn a_guard_dropped_without_an_outcome_records_internal() {
        let s = BootState::default();
        s.try_begin();
        drop(RunGuard::new(&s));
        let st = s.status();
        assert!(!st.running);
        assert_eq!(st.failed.map(|f| f.kind), Some(FailKind::Internal));
    }

    #[test]
    fn a_finished_guard_records_no_failure() {
        let s = BootState::default();
        s.try_begin();
        let mut g = RunGuard::new(&s);
        g.finish();
        drop(g);
        assert!(s.status().failed.is_none());
        assert!(!s.status().running);
    }

    #[test]
    fn a_failure_recorded_before_the_guard_drops_is_kept() {
        let s = BootState::default();
        s.try_begin();
        let mut g = RunGuard::new(&s);
        s.fail(Stage::Docker, FailKind::DockerMissing, "d".into());
        g.finish();
        drop(g);
        assert_eq!(s.status().failed.map(|f| f.kind), Some(FailKind::DockerMissing));
    }

    #[test]
    fn kinds_and_stages_serialise_to_the_strings_the_ui_expects() {
        let kinds = [
            (FailKind::DockerMissing, "dockerMissing"),
            (FailKind::DockerTimeout, "dockerTimeout"),
            (FailKind::ComposeFailed, "composeFailed"),
            (FailKind::DatabaseTimeout, "databaseTimeout"),
            (FailKind::NoRepoRoot, "noRepoRoot"),
            (FailKind::EngineSpawn, "engineSpawn"),
            (FailKind::EngineExited, "engineExited"),
            (FailKind::Internal, "internal"),
        ];
        for (k, want) in kinds {
            assert_eq!(serde_json::to_string(&k).unwrap(), format!("\"{want}\""));
        }
        assert_eq!(serde_json::to_string(&Stage::Docker).unwrap(), "\"docker\"");
        assert_eq!(serde_json::to_string(&Stage::Database).unwrap(), "\"database\"");
        assert_eq!(serde_json::to_string(&Stage::Engine).unwrap(), "\"engine\"");
        let v = serde_json::to_value(BootState::default().status()).unwrap();
        assert!(v.get("stageElapsedMs").is_some());
    }
}
