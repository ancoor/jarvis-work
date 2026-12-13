//! First-run marker `<app_local_data_dir>/first-run.json`: where an installed copy is in its
//! set-up, so a restart (Docker may need one) resumes instead of starting over. No secrets.
//! A source checkout never needs a first run.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::data_choice::DataChoice;

const FILE: &str = "first-run.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    Welcome,
    Check,
    Docker,
    Database,
    Done,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerMarker {
    pub phase: String,
    pub restart_pending: bool,
    /// Unix seconds when the restart was asked for; lets a later launch tell "restarted since" from "not yet".
    #[serde(default)]
    pub restart_at: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    pub schema: u32,
    pub step: Step,
    pub docker: DockerMarker,
    pub started_at: u64,
    pub attempt: u32,
    /// Whose database this copy uses: "adopt" a source checkout's, or "fresh" of its own. Absent until chosen (means fresh).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<DataChoice>,
    /// The database's host port once decided, so it stays the same across launches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    /// The adopted source checkout (a folder path, no secrets).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
}

impl Marker {
    pub fn new(now: u64) -> Self {
        Marker { schema: 1, step: Step::Welcome, docker: DockerMarker { phase: "idle".into(), restart_pending: false, restart_at: None }, started_at: now, attempt: 1, data: None, port: None, source_path: None }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunStatus {
    pub needed: bool,
    pub step: Step,
    pub resumed: bool,
    pub docker_restart_pending: bool,
    /// The recorded data choice ("adopt" | "fresh"), absent until chosen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<DataChoice>,
}

pub fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// A restart is still pending when it was asked for after the machine last booted.
/// With no uptime reading (non-Windows) it stays pending until Docker is started.
pub fn restart_still_pending(marker_pending: bool, restart_at: Option<u64>, now: u64, uptime_secs: Option<u64>) -> bool {
    if !marker_pending {
        return false;
    }
    match (restart_at, uptime_secs) {
        (Some(at), Some(up)) => at >= now.saturating_sub(up),
        _ => true,
    }
}

/// Pure: what the UI is told. A source checkout and a finished set-up never need one. With no marker but evidence of a
/// previous install (its database logins in the keychain AND its database volume or container), set-up resumes at the database
/// step: the earlier steps need no redoing and provisioning is idempotent.
pub fn status_from(marker: Option<&Marker>, source_checkout: bool, restart_pending: bool, previous_install: bool) -> FirstRunStatus {
    let data = marker.and_then(|m| m.data);
    if source_checkout {
        return FirstRunStatus { needed: false, step: Step::Done, resumed: false, docker_restart_pending: false, data };
    }
    match marker {
        None if previous_install => FirstRunStatus { needed: true, step: Step::Database, resumed: true, docker_restart_pending: false, data },
        None => FirstRunStatus { needed: true, step: Step::Welcome, resumed: false, docker_restart_pending: false, data },
        Some(m) if m.step == Step::Done => FirstRunStatus { needed: false, step: Step::Done, resumed: false, docker_restart_pending: false, data },
        Some(m) => FirstRunStatus { needed: true, step: m.step, resumed: true, docker_restart_pending: restart_pending, data },
    }
}

/// Boot starts at launch for a source checkout and for an installed copy whose set-up is finished.
pub fn should_autostart_boot(source_checkout: bool, marker: Option<&Marker>) -> bool {
    source_checkout || marker.is_some_and(|m| m.step == Step::Done)
}

pub fn marker_path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// Missing or unreadable (corrupt) means "no marker": set-up starts again, which is safe because every step is idempotent.
pub fn read(dir: &Path) -> Option<Marker> {
    let text = std::fs::read_to_string(marker_path(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Write to a temp file in the same folder, then rename over the marker.
pub fn write_atomic(dir: &Path, marker: &Marker) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("couldn't create the data folder: {e}"))?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    let text = serde_json::to_string_pretty(marker).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("couldn't write the set-up marker: {e}"))?;
    std::fs::rename(&tmp, marker_path(dir)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("couldn't save the set-up marker: {e}")
    })
}

pub fn set_step(dir: &Path, step: Step, now: u64) -> Result<Marker, String> {
    let mut m = read(dir).unwrap_or_else(|| Marker::new(now));
    m.step = step;
    write_atomic(dir, &m)?;
    Ok(m)
}

pub fn complete(dir: &Path, now: u64) -> Result<Marker, String> {
    let mut m = read(dir).unwrap_or_else(|| Marker::new(now));
    m.step = Step::Done;
    m.docker.restart_pending = false;
    m.docker.restart_at = None;
    write_atomic(dir, &m)?;
    Ok(m)
}

/// Updates the Docker part of the marker (phase and restart flag).
pub fn set_docker(dir: &Path, phase: &str, restart_pending: bool, now: u64) -> Result<Marker, String> {
    let mut m = read(dir).unwrap_or_else(|| Marker::new(now));
    m.docker.phase = phase.to_string();
    m.docker.restart_pending = restart_pending;
    m.docker.restart_at = restart_pending.then_some(now);
    write_atomic(dir, &m)?;
    Ok(m)
}

/// An installed copy launched again before set-up finished: count the attempt.
pub fn note_launch(dir: &Path) {
    if let Some(mut m) = read(dir) {
        if m.step != Step::Done {
            m.attempt += 1;
            let _ = write_atomic(dir, &m);
        }
    }
}

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| format!("data folder: {e}"))
}

fn is_source_checkout() -> bool {
    crate::resources::repo_root().is_some()
}

/// `previous_install` is only called when there is no marker (it asks the keychain and Docker).
pub fn status_for(dir: &Path, previous_install: &dyn Fn() -> bool) -> FirstRunStatus {
    let marker = read(dir);
    let pending = marker.as_ref().is_some_and(|m| {
        restart_still_pending(m.docker.restart_pending, m.docker.restart_at, now_secs(), crate::docker_setup::uptime_secs())
    });
    let source = is_source_checkout();
    let prior = marker.is_none() && !source && previous_install();
    status_from(marker.as_ref(), source, pending, prior)
}

#[tauri::command]
pub async fn first_run_status(app: AppHandle) -> Result<FirstRunStatus, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || status_for(&dir, &|| crate::data_choice::previous_install_real()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn first_run_set_step(app: AppHandle, step: Step) -> Result<(), String> {
    set_step(&data_dir(&app)?, step, now_secs()).map(|_| ())
}

#[tauri::command]
pub fn first_run_complete(app: AppHandle) -> Result<(), String> {
    complete(&data_dir(&app)?, now_secs()).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jarvis-fr-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_source_checkout_never_needs_first_run() {
        for m in [None, Some(Marker::new(1))] {
            let s = status_from(m.as_ref(), true, true, false);
            assert!(!s.needed);
            assert!(!s.resumed);
            assert!(!s.docker_restart_pending);
        }
    }

    #[test]
    fn an_installed_copy_without_a_marker_starts_at_welcome() {
        let s = status_from(None, false, false, false);
        assert_eq!((s.needed, s.step, s.resumed), (true, Step::Welcome, false));
    }

    #[test]
    fn a_marker_mid_way_resumes_at_its_step() {
        let mut m = Marker::new(1);
        m.step = Step::Docker;
        let s = status_from(Some(&m), false, true, false);
        assert_eq!((s.needed, s.step, s.resumed, s.docker_restart_pending), (true, Step::Docker, true, true));
    }

    #[test]
    fn evidence_of_a_previous_install_resumes_at_the_database_step() {
        let s = status_from(None, false, false, true);
        assert_eq!((s.needed, s.step, s.resumed, s.docker_restart_pending), (true, Step::Database, true, false));
        // table: marker x previous x source -> (needed, step, resumed)
        let mut done = Marker::new(1);
        done.step = Step::Done;
        let mut mid = Marker::new(1);
        mid.step = Step::Check;
        #[allow(clippy::type_complexity)]
        let cases: Vec<(Option<&Marker>, bool, bool, (bool, Step, bool))> = vec![
            (None, false, false, (true, Step::Welcome, false)),
            (None, false, true, (true, Step::Database, true)),
            (None, true, true, (false, Step::Done, false)),
            (Some(&done), false, true, (false, Step::Done, false)),
            (Some(&mid), false, true, (true, Step::Check, true)),
        ];
        for (m, src, prev, want) in cases {
            let s = status_from(m, src, false, prev);
            assert_eq!((s.needed, s.step, s.resumed), want);
        }
    }

    #[test]
    fn the_data_choice_is_optional_in_the_marker_and_named_for_the_ui() {
        let old = r#"{"schema":1,"step":"done","docker":{"phase":"idle","restartPending":false},"startedAt":1,"attempt":1}"#;
        let m: Marker = serde_json::from_str(old).unwrap();
        assert_eq!((m.data, m.port, m.source_path.clone()), (None, None, None));
        let mut m = Marker::new(1);
        m.data = Some(DataChoice::Adopt);
        m.port = Some(5433);
        m.source_path = Some("C:/x".into());
        let v = serde_json::to_value(&m).unwrap();
        assert_eq!((v["data"].as_str(), v["port"].as_u64(), v["sourcePath"].as_str(), v["schema"].as_u64()), (Some("adopt"), Some(5433), Some("C:/x"), Some(1)));
        let st = serde_json::to_value(status_from(Some(&m), false, false, false)).unwrap();
        assert_eq!(st["data"], "adopt");
        assert!(serde_json::to_value(status_from(None, false, false, false)).unwrap().get("data").is_none());
    }

    #[test]
    fn done_is_not_needed() {
        let mut m = Marker::new(1);
        m.step = Step::Done;
        assert!(!status_from(Some(&m), false, false, false).needed);
    }

    #[test]
    fn boot_autostarts_only_for_source_or_finished_setup() {
        let mut m = Marker::new(1);
        assert!(should_autostart_boot(true, None));
        assert!(!should_autostart_boot(false, None));
        assert!(!should_autostart_boot(false, Some(&m)));
        m.step = Step::Done;
        assert!(should_autostart_boot(false, Some(&m)));
    }

    #[test]
    fn a_restart_is_pending_until_the_machine_has_booted_after_it() {
        // asked at t=1000, now 1500: booted 100 s ago (t=1400) -> restarted since
        assert!(!restart_still_pending(true, Some(1000), 1500, Some(100)));
        // booted 900 s ago (t=600), before the request -> still pending
        assert!(restart_still_pending(true, Some(1000), 1500, Some(900)));
        assert!(restart_still_pending(true, Some(1000), 1500, None));
        assert!(!restart_still_pending(false, Some(1000), 1500, Some(10)));
    }

    #[test]
    fn marker_round_trips_atomically_and_leaves_no_temp_file() {
        let d = tmp("rt");
        assert!(read(&d).is_none());
        set_step(&d, Step::Check, 5).unwrap();
        set_docker(&d, "restartNeeded", true, 9).unwrap();
        let m = read(&d).unwrap();
        assert_eq!(m.step, Step::Check);
        assert_eq!(m.docker, DockerMarker { phase: "restartNeeded".into(), restart_pending: true, restart_at: Some(9) });
        assert_eq!(m.started_at, 5);
        assert!(!d.join("first-run.json.tmp").exists());
        complete(&d, 10).unwrap();
        let m = read(&d).unwrap();
        assert_eq!((m.step, m.docker.restart_pending), (Step::Done, false));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn marker_json_uses_the_contract_shape() {
        let v = serde_json::to_value(Marker::new(7)).unwrap();
        assert_eq!(v["schema"], 1);
        assert_eq!(v["step"], "welcome");
        assert_eq!(v["docker"]["restartPending"], false);
        assert_eq!(v["startedAt"], 7);
        assert_eq!(v["attempt"], 1);
        let s = serde_json::to_value(status_from(None, false, false, false)).unwrap();
        assert!(s.get("dockerRestartPending").is_some());
    }

    #[test]
    fn a_corrupt_marker_reads_as_absent_and_launches_count_attempts() {
        let d = tmp("bad");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(marker_path(&d), "{not json").unwrap();
        assert!(read(&d).is_none());
        set_step(&d, Step::Docker, 1).unwrap();
        note_launch(&d);
        assert_eq!(read(&d).unwrap().attempt, 2);
        complete(&d, 2).unwrap();
        note_launch(&d);
        assert_eq!(read(&d).unwrap().attempt, 2, "a finished set-up is not counted");
        std::fs::remove_dir_all(&d).ok();
    }
}
