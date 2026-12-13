//! Whose database an installed copy uses, and how it finds data a previous install or a developer's source setup left.
//!
//! Two layouts. FRESH (the default): compose project `jarvis-app` (volume `jarvis-app_jarvis-pg`), the first free host
//! port from 5434, logins generated into keychain entries `db-admin-password` / `db-app-password`. ADOPT: the developer's
//! own project `jarvis` (volume `jarvis_jarvis-pg`), the port and passwords from the source checkout's `.env`, copied to
//! the separate keychain entries `db-*-password-adopted`. Adopting never provisions, migrates or otherwise modifies the
//! existing data. Decisions here are pure (facts passed in); Docker and the keychain sit behind thin seams.
//!
//! The master key is the same keychain entry (`jarvis` / `master-key`) for every copy run by the same OS user, so a
//! reinstall and an adopted setup read the same key.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::boot::{FailKind, Stage};
use crate::{first_run, keychain, resources};

pub const DEV_PROJECT: &str = "jarvis";
pub const FRESH_PROJECT: &str = "jarvis-app";
pub const DEV_PORT: u16 = 5433;
pub const FRESH_PORT_START: u16 = 5434;
pub const ACCT_ADMIN: &str = "db-admin-password";
pub const ACCT_APP: &str = "db-app-password";
pub const ACCT_ADMIN_ADOPTED: &str = "db-admin-password-adopted";
pub const ACCT_APP_ADOPTED: &str = "db-app-password-adopted";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataChoice {
    Adopt,
    Fresh,
}

// ---------------------------------------------------------------- paths

/// `%LOCALAPPDATA%` / `~/Library/Application Support` / `$XDG_DATA_HOME`.
pub fn local_base() -> Option<PathBuf> {
    let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
    if cfg!(windows) {
        var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|h| h.join("Library").join("Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local").join("share")))
    }
}

/// The folder JARVIS keeps models and `source.json` in (shared with a source setup).
pub fn jarvis_dir() -> Option<PathBuf> {
    local_base().map(|b| b.join(if cfg!(windows) || cfg!(target_os = "macos") { "JARVIS" } else { "jarvis" }))
}

/// Tauri's `app_local_data_dir` for this app (holds first-run.json), without needing a running app.
pub fn app_data_dir() -> Option<PathBuf> {
    local_base().map(|b| b.join("ai.jarvis.desktop"))
}

// ---------------------------------------------------------------- secrets seam

pub trait SecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<bool, String>;
    /// A 32-hex secret, created on first use.
    fn get_or_create_hex(&self, account: &str) -> Result<String, String>;
}

pub struct Keychain;

impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        keychain::get_secret(account)
    }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        keychain::set_secret(account, value)
    }
    fn delete(&self, account: &str) -> Result<bool, String> {
        keychain::delete_secret(account)
    }
    fn get_or_create_hex(&self, account: &str) -> Result<String, String> {
        keychain::get_or_create_hex_secret(account)
    }
}

// ---------------------------------------------------------------- source.json and .env

/// `source.json`, written by scripts/setup.ps1 / setup.sh after a successful set-up of a source checkout.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceJson {
    pub path: String,
    #[serde(default)]
    pub compose_project: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    #[allow(dead_code)]
    pub written_at: Option<String>,
}

pub fn parse_source_json(text: &str) -> Option<SourceJson> {
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

pub struct PgUrl {
    pub password: String,
    pub port: u16,
}

/// `postgres://user:password@host:port/db` (password percent-decoded).
pub fn parse_pg_url(url: &str) -> Option<PgUrl> {
    let url = url.trim();
    let rest = url.strip_prefix("postgres://").or_else(|| url.strip_prefix("postgresql://"))?;
    let (userinfo, _host) = rest.rsplit_once('@')?;
    let (_, pw) = userinfo.split_once(':')?;
    if pw.is_empty() {
        return None;
    }
    Some(PgUrl { password: resources::pct_decode(pw), port: resources::url_port(url) })
}

/// A source setup that looks usable. Holds the two passwords, so it never leaves Rust and its Debug hides them.
pub struct SourceCandidate {
    pub path: String,
    pub port: u16,
    pub admin_password: String,
    pub app_password: String,
}

impl std::fmt::Debug for SourceCandidate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SourceCandidate").field("path", &self.path).field("port", &self.port).finish_non_exhaustive()
    }
}

/// Pure: a source setup is only a candidate when `source.json` points at a folder whose `.env` has the database URLs.
pub fn source_candidate(json: &SourceJson, path_is_dir: bool, env_text: Option<&str>) -> Option<SourceCandidate> {
    if !path_is_dir || json.compose_project.as_deref().is_some_and(|p| p != DEV_PROJECT) {
        return None;
    }
    let env = env_text?;
    let app = parse_pg_url(&resources::dotenv_get(env, "JARVIS_DATABASE_URL")?)?;
    let admin = parse_pg_url(&resources::dotenv_get(env, "JARVIS_PG_ADMIN_URL")?)?;
    Some(SourceCandidate { path: json.path.clone(), port: app.port, admin_password: admin.password, app_password: app.password })
}

// ---------------------------------------------------------------- layout decision

pub struct LayoutInput<'a> {
    pub choice: Option<DataChoice>,
    pub marker_port: Option<u16>,
    pub env_project: Option<&'a str>,
    pub env_port: Option<u16>,
    /// The port the fresh project's container is already bound to, when Docker knows one.
    pub existing_port: Option<u16>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Layout {
    pub project: String,
    pub port: u16,
    pub adopted: bool,
}

pub fn first_free_port(start: u16, free: &dyn Fn(u16) -> bool) -> u16 {
    (start..start.saturating_add(100)).find(|p| free(*p)).unwrap_or(start)
}

/// Pure. Env overrides (COMPOSE_PROJECT_NAME, JARVIS_PG_PORT) win, for tests.
pub fn decide_layout(i: &LayoutInput, port_free: &dyn Fn(u16) -> bool) -> Layout {
    let adopted = i.choice == Some(DataChoice::Adopt);
    let project = i.env_project.filter(|p| !p.is_empty()).unwrap_or(if adopted { DEV_PROJECT } else { FRESH_PROJECT }).to_string();
    let port = i.env_port.or(i.marker_port).unwrap_or_else(|| {
        if adopted {
            DEV_PORT
        } else {
            i.existing_port.unwrap_or_else(|| first_free_port(FRESH_PORT_START, port_free))
        }
    });
    Layout { project, port, adopted }
}

pub struct EnvOverrides {
    pub project: Option<String>,
    pub port: Option<u16>,
}

impl EnvOverrides {
    pub fn from_env() -> Self {
        EnvOverrides { project: std::env::var("COMPOSE_PROJECT_NAME").ok(), port: std::env::var("JARVIS_PG_PORT").ok().and_then(|p| p.parse().ok()) }
    }
}

pub trait Probes {
    fn port_free(&self, port: u16) -> bool;
    fn container_port(&self, container: &str) -> Option<u16>;
}

pub struct RealProbes;

impl Probes for RealProbes {
    fn port_free(&self, port: u16) -> bool {
        !resources::port_open(port) && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
    }
    fn container_port(&self, container: &str) -> Option<u16> {
        let (ok, out) = docker_query(&["port", container, "5432/tcp"], Duration::from_secs(5))?;
        ok.then(|| parse_docker_port(&out)).flatten()
    }
}

/// First line of `docker port` output (`127.0.0.1:5434`, `0.0.0.0:5434`).
pub fn parse_docker_port(out: &str) -> Option<u16> {
    out.lines().next()?.trim().rsplit(':').next()?.parse().ok()
}

/// The host port the database will use, for the system check: the recorded one, an env override, or the first free one.
pub fn planned_port(dir: &Path) -> u16 {
    let env = EnvOverrides::from_env();
    env.port.or_else(|| first_run::read(dir).and_then(|m| m.port)).unwrap_or_else(|| first_free_port(FRESH_PORT_START, &|p| RealProbes.port_free(p)))
}

/// Boot-time (and retry-time) derivation of an installed copy's database layout from the marker, never from launch time.
pub fn resolve_installed(dir: &Path, resource_dir: &Path, store: &dyn SecretStore, env: &EnvOverrides, probes: &dyn Probes) -> Result<resources::Installed, String> {
    let marker = first_run::read(dir);
    let choice = marker.as_ref().and_then(|m| m.data);
    let marker_port = marker.as_ref().and_then(|m| m.port);
    let provisional = if choice == Some(DataChoice::Adopt) { DEV_PROJECT } else { FRESH_PROJECT };
    let project_for_lookup = env.project.as_deref().unwrap_or(provisional);
    let existing_port = if marker_port.is_none() && env.port.is_none() && choice != Some(DataChoice::Adopt) { probes.container_port(&resources::container_name(project_for_lookup)) } else { None };
    let layout = decide_layout(&LayoutInput { choice, marker_port, env_project: env.project.as_deref(), env_port: env.port, existing_port }, &|p| probes.port_free(p));
    if env.port.is_none() && marker_port != Some(layout.port) {
        persist_port(dir, layout.port, first_run::now_secs())?;
    }
    let (admin, app, compose_override) = if layout.adopted {
        let get = |a: &str| store.get(a)?.ok_or_else(|| "the saved login for your existing JARVIS data is missing".to_string());
        let src = marker.as_ref().and_then(|m| m.source_path.as_deref()).map(|p| Path::new(p).join("infrastructure").join("docker-compose.yml"));
        (get(ACCT_ADMIN_ADOPTED)?, get(ACCT_APP_ADOPTED)?, src)
    } else {
        (store.get_or_create_hex(ACCT_ADMIN).map_err(|e| format!("database login: {e}"))?, store.get_or_create_hex(ACCT_APP).map_err(|e| format!("database login: {e}"))?, None)
    };
    resources::installed_layout(resource_dir, &layout.project, layout.port, &admin, &app, compose_override.as_deref(), !layout.adopted)
        .ok_or_else(|| "the shipped database files are missing from this install".to_string())
}

// ---------------------------------------------------------------- marker persistence

pub fn persist_port(dir: &Path, port: u16, now: u64) -> Result<(), String> {
    let mut m = first_run::read(dir).unwrap_or_else(|| first_run::Marker::new(now));
    m.port = Some(port);
    first_run::write_atomic(dir, &m)
}

/// Records the choice. Changing it resets the port and source (a fresh choice picks its own port again).
pub fn apply_choice(dir: &Path, choice: DataChoice, candidate: Option<&SourceCandidate>, store: &dyn SecretStore, now: u64) -> Result<(), String> {
    let mut m = first_run::read(dir).unwrap_or_else(|| first_run::Marker::new(now));
    match choice {
        DataChoice::Fresh => {
            if m.data != Some(DataChoice::Fresh) {
                m.port = None;
            }
            m.source_path = None;
        }
        DataChoice::Adopt => {
            let c = candidate.ok_or_else(|| "no existing JARVIS data was found to use".to_string())?;
            store.set(ACCT_ADMIN_ADOPTED, &c.admin_password)?;
            store.set(ACCT_APP_ADOPTED, &c.app_password)?;
            m.port = Some(c.port);
            m.source_path = Some(c.path.clone());
        }
    }
    m.data = Some(choice);
    first_run::write_atomic(dir, &m)
}

// ---------------------------------------------------------------- what exists

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExistingKind {
    None,
    PreviousInstall,
    SourceSetup,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingData {
    pub kind: ExistingKind,
    pub source_path: Option<String>,
    pub port: Option<u16>,
    pub running: bool,
}

/// Pure: previous install evidence needs BOTH its logins in the keychain and its database volume or container.
pub fn previous_install_evidence(has_db_keys: bool, volume: bool, container: bool) -> bool {
    has_db_keys && (volume || container)
}

pub struct SourceFacts<'a> {
    pub candidate: &'a SourceCandidate,
    /// The volume or container of project `jarvis` exists.
    pub data_present: bool,
    pub port_open: bool,
}

/// Pure. Our own earlier data wins over a source setup: it is never silently replaced.
pub fn classify(previous: Option<(Option<u16>, bool)>, source: Option<SourceFacts>) -> ExistingData {
    if let Some((port, running)) = previous {
        return ExistingData { kind: ExistingKind::PreviousInstall, source_path: None, port, running };
    }
    match source {
        Some(s) if s.data_present || s.port_open => ExistingData { kind: ExistingKind::SourceSetup, source_path: Some(s.candidate.path.clone()), port: Some(s.candidate.port), running: s.port_open },
        _ => ExistingData { kind: ExistingKind::None, source_path: None, port: None, running: false },
    }
}

fn project_in_use() -> String {
    std::env::var("COMPOSE_PROJECT_NAME").ok().filter(|p| !p.is_empty()).unwrap_or_else(|| FRESH_PROJECT.to_string())
}

/// Real facts: is there a previous install's data? Asks the keychain first and Docker only when logins exist.
pub fn previous_install_real() -> bool {
    let store = Keychain;
    let keys = store.get(ACCT_ADMIN).ok().flatten().is_some() && store.get(ACCT_APP).ok().flatten().is_some();
    if !keys {
        return false;
    }
    let project = project_in_use();
    let volume = docker_ok(&["volume", "inspect", &resources::volume_name(&project)]);
    let container = !volume && docker_ok(&["container", "inspect", &resources::container_name(&project)]);
    previous_install_evidence(keys, volume, container)
}

fn read_source_candidate() -> Option<SourceCandidate> {
    let text = std::fs::read_to_string(jarvis_dir()?.join("source.json")).ok()?;
    let json = parse_source_json(&text)?;
    let root = PathBuf::from(&json.path);
    let env_text = std::fs::read_to_string(root.join(".env")).ok();
    source_candidate(&json, root.is_dir(), env_text.as_deref())
}

fn dev_data_present() -> bool {
    docker_ok(&["volume", "inspect", &resources::volume_name(DEV_PROJECT)]) || docker_ok(&["container", "inspect", &resources::container_name(DEV_PROJECT)])
}

pub fn existing_data_real(dir: &Path) -> ExistingData {
    if previous_install_real() {
        let port = first_run::read(dir).and_then(|m| m.port);
        return classify(Some((port, port.is_some_and(resources::port_open))), None);
    }
    let cand = read_source_candidate();
    let facts = cand.as_ref().map(|c| SourceFacts { candidate: c, data_present: dev_data_present(), port_open: resources::port_open(c.port) });
    classify(None, facts)
}

#[tauri::command]
pub async fn existing_data(app: AppHandle) -> Result<ExistingData, String> {
    let dir = first_run::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || existing_data_real(&dir)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn first_run_choose_data(app: AppHandle, choice: DataChoice) -> Result<(), String> {
    let dir = first_run::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let candidate = if choice == DataChoice::Adopt {
            let c = read_source_candidate().ok_or_else(|| "no existing JARVIS data was found to use".to_string())?;
            if !(dev_data_present() || resources::port_open(c.port)) {
                return Err("no existing JARVIS data was found to use".to_string());
            }
            Some(c)
        } else {
            None
        };
        apply_choice(&dir, choice, candidate.as_ref(), &Keychain, first_run::now_secs())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- adopted login check

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoginCheck {
    Accepted,
    Rejected,
    /// Couldn't tell (psql missing, container busy): do not block the boot on it.
    Unknown,
}

pub fn classify_login(exit_ok: bool, output: &str) -> LoginCheck {
    if exit_ok {
        LoginCheck::Accepted
    } else if output.to_lowercase().contains("password authentication failed") {
        LoginCheck::Rejected
    } else {
        LoginCheck::Unknown
    }
}

/// For an adopted database only: does the saved app login work? Run inside the container, over TCP so a password is required.
pub fn adopted_login_check(container: &str, app_password: &str) -> LoginCheck {
    let mut cmd = std::process::Command::new("docker");
    cmd.args(["exec", "-e", "PGPASSWORD", container, "psql", "-h", "127.0.0.1", "-U", "jarvis_app", "-d", "jarvis", "-tAc", "select 1"]).env("PGPASSWORD", app_password);
    match run_limited(&mut cmd, Duration::from_secs(15)) {
        Some((ok, out)) => classify_login(ok, &out),
        None => LoginCheck::Unknown,
    }
}

/// The boot failure for a rejected adopted login: stage database, closed kind.
pub fn login_failure() -> (Stage, FailKind, String) {
    (Stage::Database, FailKind::DataLoginFailed, "the saved login for the existing JARVIS data was rejected".to_string())
}

// ---------------------------------------------------------------- docker helpers

pub fn run_limited(cmd: &mut std::process::Command, limit: Duration) -> Option<(bool, String)> {
    let mut child = resources::quiet(cmd).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = child.wait_with_output().ok()?;
                let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
                text.push_str(&String::from_utf8_lossy(&out.stderr));
                return Some((status.success(), text));
            }
            Ok(None) if start.elapsed() >= limit => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return None,
        }
    }
}

pub fn docker_query(args: &[&str], limit: Duration) -> Option<(bool, String)> {
    run_limited(std::process::Command::new("docker").args(args), limit)
}

pub fn docker_ok(args: &[&str]) -> bool {
    docker_query(args, Duration::from_secs(5)).is_some_and(|(ok, _)| ok)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[derive(Default)]
    pub struct FakeStore(pub RefCell<HashMap<String, String>>);

    impl SecretStore for FakeStore {
        fn get(&self, a: &str) -> Result<Option<String>, String> {
            Ok(self.0.borrow().get(a).cloned())
        }
        fn set(&self, a: &str, v: &str) -> Result<(), String> {
            self.0.borrow_mut().insert(a.into(), v.into());
            Ok(())
        }
        fn delete(&self, a: &str) -> Result<bool, String> {
            Ok(self.0.borrow_mut().remove(a).is_some())
        }
        fn get_or_create_hex(&self, a: &str) -> Result<String, String> {
            Ok(self.0.borrow_mut().entry(a.into()).or_insert_with(|| format!("{:0>32}", a.len())).clone())
        }
    }

    struct FakeProbes {
        busy: Vec<u16>,
        container: Option<u16>,
    }
    impl Probes for FakeProbes {
        fn port_free(&self, p: u16) -> bool {
            !self.busy.contains(&p)
        }
        fn container_port(&self, _: &str) -> Option<u16> {
            self.container
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jarvis-dc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn resources_dir(root: &Path) -> PathBuf {
        let r = root.join("res");
        std::fs::create_dir_all(r.join("infrastructure").join("database").join("migrations")).unwrap();
        std::fs::write(r.join("infrastructure").join("docker-compose.yml"), "name: x").unwrap();
        r
    }

    const ENV: &str = "JARVIS_PG_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5433/jarvis\nJARVIS_DATABASE_URL=postgres://jarvis_app:p%40ss%3Aw@127.0.0.1:5433/jarvis\nJARVIS_MASTER_KEY_HEX=deadbeef\n";

    #[test]
    fn source_json_parses_with_or_without_a_bom_and_rejects_junk() {
        let text = r#"{"path":"C:\\Coding\\jarvis","composeProject":"jarvis","port":5433,"writtenAt":"2026-01-01T00:00:00Z"}"#;
        let j = parse_source_json(text).unwrap();
        assert_eq!((j.path.as_str(), j.compose_project.as_deref(), j.port), ("C:\\Coding\\jarvis", Some("jarvis"), Some(5433)));
        assert!(parse_source_json(&format!("\u{feff}{text}")).is_some());
        assert!(parse_source_json("{nope").is_none());
        assert!(parse_source_json(r#"{"port":5433}"#).is_none(), "path is required");
    }

    #[test]
    fn a_source_candidate_needs_a_folder_and_both_database_urls() {
        let j = SourceJson { path: "/x".into(), compose_project: Some("jarvis".into()), port: Some(5433), written_at: None };
        let c = source_candidate(&j, true, Some(ENV)).unwrap();
        assert_eq!((c.port, c.admin_password.as_str(), c.app_password.as_str()), (5433, "postgres", "p@ss:w"));
        assert!(!format!("{c:?}").contains("p@ss"), "Debug never shows secrets");
        assert!(source_candidate(&j, false, Some(ENV)).is_none());
        assert!(source_candidate(&j, true, None).is_none());
        assert!(source_candidate(&j, true, Some("JARVIS_DATABASE_URL=postgres://jarvis_app:x@127.0.0.1:5433/jarvis")).is_none(), "admin URL missing");
        let other = SourceJson { compose_project: Some("other".into()), ..j };
        assert!(source_candidate(&other, true, Some(ENV)).is_none());
    }

    #[test]
    fn layout_table_for_fresh_and_adopt() {
        let free = |_: u16| true;
        let busy_5434 = |p: u16| p != 5434;
        let base = LayoutInput { choice: None, marker_port: None, env_project: None, env_port: None, existing_port: None };
        let l = decide_layout(&base, &free);
        assert_eq!((l.project.as_str(), l.port, l.adopted), ("jarvis-app", 5434, false));
        assert_eq!(decide_layout(&base, &busy_5434).port, 5435, "first free port from 5434");
        let fresh = LayoutInput { choice: Some(DataChoice::Fresh), ..base };
        assert_eq!(decide_layout(&LayoutInput { marker_port: Some(5440), ..fresh }, &busy_5434).port, 5440, "a recorded port is kept");
        assert_eq!(decide_layout(&LayoutInput { existing_port: Some(5436), ..fresh }, &busy_5434).port, 5436, "a running container's port wins over a scan");
        let adopt = LayoutInput { choice: Some(DataChoice::Adopt), ..base };
        let l = decide_layout(&adopt, &free);
        assert_eq!((l.project.as_str(), l.port, l.adopted), ("jarvis", 5433, true));
        assert_eq!(decide_layout(&LayoutInput { marker_port: Some(5555), ..adopt }, &free).port, 5555);
        let l = decide_layout(&LayoutInput { env_project: Some("t"), env_port: Some(6000), marker_port: Some(5555), ..adopt }, &free);
        assert_eq!((l.project.as_str(), l.port), ("t", 6000), "env overrides win");
    }

    #[test]
    fn fresh_boot_uses_its_own_project_port_and_generated_logins_and_remembers_the_port() {
        let d = tmp("fresh");
        let res = resources_dir(&d);
        let store = FakeStore::default();
        let env = EnvOverrides { project: None, port: None };
        let probes = FakeProbes { busy: vec![5434], container: None };
        let i = resolve_installed(&d.join("data"), &res, &store, &env, &probes).unwrap();
        assert_eq!(i.database.project, "jarvis-app");
        assert_eq!(i.container, "jarvis-app-postgres-1");
        assert!(i.database_url.contains("@127.0.0.1:5435/jarvis"));
        assert!(i.provision.is_some());
        assert!(store.0.borrow().contains_key(ACCT_ADMIN) && store.0.borrow().contains_key(ACCT_APP));
        assert!(!store.0.borrow().contains_key(ACCT_APP_ADOPTED));
        assert_eq!(first_run::read(&d.join("data")).unwrap().port, Some(5435));
        // the next launch: 5435 now busy (our own container) but the recorded port is kept
        let probes = FakeProbes { busy: vec![5434, 5435], container: None };
        let again = resolve_installed(&d.join("data"), &res, &store, &env, &probes).unwrap();
        assert!(again.database_url.contains(":5435/"));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn adopt_boot_uses_the_dev_project_port_and_adopted_logins_without_provisioning() {
        let d = tmp("adopt");
        let res = resources_dir(&d);
        let data = d.join("data");
        let store = FakeStore::default();
        let j = SourceJson { path: d.to_string_lossy().into_owned(), compose_project: Some("jarvis".into()), port: Some(5433), written_at: None };
        let cand = source_candidate(&j, true, Some(ENV)).unwrap();
        apply_choice(&data, DataChoice::Adopt, Some(&cand), &store, 7).unwrap();
        // the installed copy's own entries are untouched
        assert!(!store.0.borrow().contains_key(ACCT_APP) && !store.0.borrow().contains_key(ACCT_ADMIN));
        let m = first_run::read(&data).unwrap();
        assert_eq!((m.data, m.port), (Some(DataChoice::Adopt), Some(5433)));
        let none = EnvOverrides { project: None, port: None };
        let i = resolve_installed(&data, &res, &store, &none, &FakeProbes { busy: vec![5433], container: None }).unwrap();
        assert_eq!((i.database.project.as_str(), i.container.as_str()), ("jarvis", "jarvis-postgres-1"));
        assert_eq!(i.database_url, "postgres://jarvis_app:p%40ss%3Aw@127.0.0.1:5433/jarvis");
        assert!(i.provision.is_none(), "adopted data is never provisioned or migrated");
        assert!(i.database.env.contains(&("JARVIS_PG_ADMIN_PASSWORD".into(), "postgres".into())));
        // flip to fresh (Start fresh after a rejected login): nothing adopted is deleted, port and source reset
        apply_choice(&data, DataChoice::Fresh, None, &store, 8).unwrap();
        let m = first_run::read(&data).unwrap();
        assert_eq!((m.data, m.port, m.source_path), (Some(DataChoice::Fresh), None, None));
        assert!(store.0.borrow().contains_key(ACCT_APP_ADOPTED));
        let i = resolve_installed(&data, &res, &store, &none, &FakeProbes { busy: vec![], container: None }).unwrap();
        assert_eq!(i.database.project, "jarvis-app");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn adopting_without_a_source_or_with_missing_logins_fails_cleanly() {
        let d = tmp("adopt-fail");
        let store = FakeStore::default();
        assert!(apply_choice(&d.join("data"), DataChoice::Adopt, None, &store, 1).is_err());
        assert!(first_run::read(&d.join("data")).is_none(), "nothing recorded on failure");
        let data = d.join("data2");
        let mut m = first_run::Marker::new(1);
        m.data = Some(DataChoice::Adopt);
        first_run::write_atomic(&data, &m).unwrap();
        let none = EnvOverrides { project: None, port: None };
        assert!(resolve_installed(&data, &resources_dir(&d), &store, &none, &FakeProbes { busy: vec![], container: None }).is_err());
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn previous_install_needs_keys_and_data() {
        for (keys, vol, con, want) in [(true, true, false, true), (true, false, true, true), (true, false, false, false), (false, true, true, false), (false, false, false, false)] {
            assert_eq!(previous_install_evidence(keys, vol, con), want, "{keys} {vol} {con}");
        }
    }

    #[test]
    fn classify_prefers_our_own_data_and_needs_proof_for_a_source() {
        let c = SourceCandidate { path: "/src".into(), port: 5433, admin_password: "a".into(), app_password: "b".into() };
        let none = classify(None, None);
        assert_eq!((none.kind, none.source_path, none.port, none.running), (ExistingKind::None, None, None, false));
        let prev = classify(Some((Some(5434), true)), Some(SourceFacts { candidate: &c, data_present: true, port_open: true }));
        assert_eq!((prev.kind, prev.port, prev.running), (ExistingKind::PreviousInstall, Some(5434), true));
        let s = classify(None, Some(SourceFacts { candidate: &c, data_present: true, port_open: false }));
        assert_eq!((s.kind, s.source_path.as_deref(), s.port, s.running), (ExistingKind::SourceSetup, Some("/src"), Some(5433), false));
        assert!(classify(None, Some(SourceFacts { candidate: &c, data_present: false, port_open: true })).running);
        assert_eq!(classify(None, Some(SourceFacts { candidate: &c, data_present: false, port_open: false })).kind, ExistingKind::None);
    }

    #[test]
    fn wire_shapes_and_docker_port_parsing() {
        let v = serde_json::to_value(ExistingData { kind: ExistingKind::PreviousInstall, source_path: None, port: Some(5434), running: false }).unwrap();
        assert_eq!(v, serde_json::json!({"kind":"previousInstall","sourcePath":null,"port":5434,"running":false}));
        assert_eq!(serde_json::to_value(ExistingKind::SourceSetup).unwrap(), "sourceSetup");
        assert_eq!(serde_json::to_value(ExistingKind::None).unwrap(), "none");
        assert_eq!(serde_json::from_str::<DataChoice>("\"adopt\"").unwrap(), DataChoice::Adopt);
        assert_eq!(serde_json::from_str::<DataChoice>("\"fresh\"").unwrap(), DataChoice::Fresh);
        assert!(serde_json::from_str::<DataChoice>("\"other\"").is_err());
        assert_eq!(parse_docker_port("127.0.0.1:5434\n[::]:5434\n"), Some(5434));
        assert_eq!(parse_docker_port("Error: no public port\n"), None);
    }

    #[test]
    fn login_check_classification_and_failure_kind() {
        assert_eq!(classify_login(true, ""), LoginCheck::Accepted);
        assert_eq!(classify_login(false, "psql: FATAL:  password authentication failed for user \"jarvis_app\""), LoginCheck::Rejected);
        assert_eq!(classify_login(false, "Error response from daemon: No such container"), LoginCheck::Unknown);
        let (stage, kind, _) = login_failure();
        assert_eq!(stage, Stage::Database);
        assert_eq!(serde_json::to_string(&kind).unwrap(), "\"dataLoginFailed\"");
    }
}
