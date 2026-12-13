//! Brings up what JARVIS needs before the API can run: Docker (Desktop on
//! Windows/macOS) and the local Postgres container. Opening the app is all the
//! owner has to do. Everything is idempotent: a part that is already up is left
//! alone. Nothing here handles secrets; the database login is read from the
//! repo's own `.env` only when the environment doesn't already provide it.

use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::boot::{FailKind, Stage};

pub(crate) fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null())
}

fn ok(cmd: &mut Command) -> bool {
    quiet(cmd)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// The folder holding `infrastructure/docker-compose.yml`: JARVIS_HOME, else a
/// parent of the running exe, else the source tree this build came from.
pub fn repo_root() -> Option<PathBuf> {
    let has = |p: &Path| p.join("infrastructure").join("docker-compose.yml").is_file();
    if let Ok(h) = std::env::var("JARVIS_HOME") {
        let p = PathBuf::from(h);
        if has(&p) {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        while let Some(dir) = cur {
            // An installed copy ships `infrastructure/` next to the exe; only a real source tree also has the workspace file.
            if has(&dir) && dir.join("pnpm-workspace.yaml").is_file() {
                return Some(dir);
            }
            cur = dir.parent().map(Path::to_path_buf);
        }
    }
    // Only a debug build trusts the source tree it was compiled from: a release build installed on the developer's own PC
    // must not mistake itself for a source checkout and open the developer's database.
    if !cfg!(debug_assertions) {
        return None;
    }
    let built_from = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let built_from = built_from.canonicalize().ok()?;
    has(&built_from).then_some(built_from)
}

/// One value from the repo's `.env` (no export, no interpolation).
pub fn dotenv_value(root: &Path, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(root.join(".env")).ok()?;
    dotenv_get(&text, key)
}

/// One value from the text of a `.env` file.
pub fn dotenv_get(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|l| {
        let (k, v) = l.trim().split_once('=')?;
        (k.trim() == key).then(|| v.trim().trim_matches('"').trim_matches('\'').to_string())
    })
}

fn docker_ready() -> bool {
    ok(Command::new("docker").arg("info"))
}

fn docker_desktop_exe() -> Option<PathBuf> {
    crate::docker_setup::find_desktop_exe()
}

fn wait_for(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < limit {
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    done()
}

pub fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(800)).is_ok()
}

/// Where the boot sequence starts. Pure so the branching is testable without Docker.
pub fn first_stage(port_open: bool, docker_ready: bool) -> Stage {
    if port_open {
        Stage::Engine
    } else if docker_ready {
        Stage::Database
    } else {
        Stage::Docker
    }
}

/// The stages `ensure` reports, in order, for a given starting point. Docker is reported only when it really is not ready.
pub fn reports_for(start: Stage) -> Vec<Stage> {
    match start {
        Stage::Engine => vec![Stage::Engine],
        Stage::Database => vec![Stage::Database],
        _ => vec![Stage::Docker, Stage::Database],
    }
}

/// `docker compose up -d`, killed after `limit` so a broken Docker cannot hang the boot.
fn compose_up(compose: &Path, project: &str, env: &[(String, String)], limit: Duration) -> Result<(), String> {
    let mut up = Command::new("docker");
    up.args(["compose", "-p", project, "-f"]).arg(compose).args(["up", "-d"]);
    for (k, v) in env {
        up.env(k, v);
    }
    let mut child = quiet(&mut up).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| format!("couldn't run docker compose: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("`docker compose up` failed for the database ({status}).")),
            Ok(None) if start.elapsed() >= limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("`docker compose up` did not finish in {} seconds.", limit.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(500)),
            Err(e) => return Err(format!("couldn't check docker compose: {e}")),
        }
    }
}

/// Starts Docker and the Postgres container if they are not already running,
/// then waits for the database port. `report` is told each stage as it begins.
/// Idempotent: whatever is already up is skipped, so a retry resumes where it failed.
///
/// `database` says where the compose file is and what it is given: a source checkout uses its own
/// folder and `.env`; an installed copy uses the shipped file and the keychain's passwords.
pub fn ensure(db_port: u16, database: &Database, report: &mut dyn FnMut(Stage)) -> Result<(), (FailKind, String)> {
    let open = port_open(db_port);
    let docker_up = open || docker_ready();
    let start = first_stage(open, docker_up);
    if start == Stage::Engine {
        report(Stage::Engine);
        return Ok(());
    }
    if reports_for(start).contains(&Stage::Docker) {
        report(Stage::Docker);
        let exe = docker_desktop_exe().ok_or((FailKind::DockerMissing, "Docker Desktop was not found.".to_string()))?;
        // On a Mac Docker is an app bundle (a folder): it is started with `open -a`, not run like a program.
        let mut launch = if exe.extension().is_some_and(|e| e == "app") {
            let mut open = Command::new("open");
            open.arg("-a").arg(&exe);
            open
        } else {
            Command::new(&exe)
        };
        quiet(&mut launch).stdout(Stdio::null()).stderr(Stdio::null());
        launch.spawn().map_err(|e| (FailKind::DockerMissing, format!("couldn't start Docker Desktop: {e}")))?;
        if !wait_for(Duration::from_secs(180), docker_ready) {
            return Err((FailKind::DockerTimeout, "Docker Desktop didn't become ready in 3 minutes.".into()));
        }
    }
    report(Stage::Database);
    compose_up(&database.compose, &database.project, &database.env, Duration::from_secs(300)).map_err(|e| (FailKind::ComposeFailed, e))?;
    if !wait_for(Duration::from_secs(90), || port_open(db_port)) {
        return Err((FailKind::DatabaseTimeout, "The database didn't start listening in time.".into()));
    }
    Ok(())
}

/// How the database container is started.
pub struct Database {
    pub compose: PathBuf,
    /// Compose project (`-p`): decides the container and volume names, so it decides whose data this is.
    pub project: String,
    /// Environment for `docker compose` (the container's admin password and port in an installed copy).
    pub env: Vec<(String, String)>,
}

/// What the API needs to migrate and give `jarvis_app` its login before it serves (fresh databases only).
pub struct Provision {
    pub admin_url: String,
    pub app_password: String,
    pub migrations_root: PathBuf,
}

/// What an installed copy (no source folder) needs, found next to the program.
pub struct Installed {
    pub database: Database,
    pub database_url: String,
    /// None for an adopted database: it is already set up and is never modified.
    pub provision: Option<Provision>,
    /// Name of the Postgres container (the API's backup runs `docker exec` in it).
    pub container: String,
}

pub fn container_name(project: &str) -> String {
    format!("{project}-postgres-1")
}

pub fn volume_name(project: &str) -> String {
    format!("{project}_jarvis-pg")
}

/// Percent-encodes everything but unreserved characters, so any password is safe inside a URL.
pub fn pct_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() && s.is_char_boundary(i + 1) && s.is_char_boundary(i + 3) {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The compose file and migrations for an installed copy. `compose_override` (an adopted source checkout's own file) is
/// used when it exists; `provision` is only wanted for a database this copy created.
pub fn installed_layout(resource_dir: &Path, project: &str, port: u16, admin_password: &str, app_password: &str, compose_override: Option<&Path>, provision: bool) -> Option<Installed> {
    let shipped = resource_dir.join("infrastructure").join("docker-compose.yml");
    let migrations_root = resource_dir.join("infrastructure").join("database").join("migrations");
    let compose = match compose_override {
        Some(p) if p.is_file() => p.to_path_buf(),
        _ => shipped,
    };
    if !compose.is_file() || (provision && !migrations_root.is_dir()) {
        return None;
    }
    let env = vec![("JARVIS_PG_ADMIN_PASSWORD".to_string(), admin_password.to_string()), ("JARVIS_PG_PORT".to_string(), port.to_string()), ("COMPOSE_PROJECT_NAME".to_string(), project.to_string())];
    Some(Installed {
        database: Database { compose, project: project.to_string(), env },
        database_url: format!("postgres://jarvis_app:{}@127.0.0.1:{port}/jarvis", pct_encode(app_password)),
        provision: provision.then(|| Provision { admin_url: format!("postgres://postgres:{}@127.0.0.1:{port}/jarvis", pct_encode(admin_password)), app_password: app_password.to_string(), migrations_root }),
        container: container_name(project),
    })
}

/// The port of a postgres:// URL (default 5432).
pub fn url_port(url: &str) -> u16 {
    url.rsplit('@')
        .next()
        .and_then(|h| h.split('/').next())
        .and_then(|h| h.rsplit(':').next())
        .and_then(|p| p.parse().ok())
        .unwrap_or(5432)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_stage_truth_table() {
        assert_eq!(first_stage(true, true), Stage::Engine);
        assert_eq!(first_stage(true, false), Stage::Engine, "an open database port means the database is up whatever docker info says");
        assert_eq!(first_stage(false, true), Stage::Database);
        assert_eq!(first_stage(false, false), Stage::Docker);
    }

    #[test]
    fn a_warm_start_never_reports_docker() {
        for (open, ready) in [(true, true), (true, false), (false, true)] {
            assert!(!reports_for(first_stage(open, ready)).contains(&Stage::Docker), "port_open={open} docker_ready={ready}");
        }
        assert_eq!(reports_for(first_stage(false, false)), vec![Stage::Docker, Stage::Database]);
    }

    #[test]
    fn an_installed_copy_needs_both_the_compose_file_and_the_migrations() {
        let dir = std::env::temp_dir().join(format!("jarvis-layout-{}", std::process::id()));
        let infra = dir.join("infrastructure");
        std::fs::create_dir_all(infra.join("database").join("migrations")).unwrap();
        assert!(installed_layout(&dir, "jarvis-app", 5434, "adminpw", "apppw", None, true).is_none(), "no compose file yet");
        std::fs::write(infra.join("docker-compose.yml"), "name: x").unwrap();
        let got = installed_layout(&dir, "jarvis-app", 5434, "adminpw", "apppw", None, true).expect("complete layout");
        assert_eq!(got.provision.as_ref().unwrap().admin_url, "postgres://postgres:adminpw@127.0.0.1:5434/jarvis");
        assert_eq!(got.database_url, "postgres://jarvis_app:apppw@127.0.0.1:5434/jarvis");
        assert_eq!(got.container, "jarvis-app-postgres-1");
        assert!(got.database.env.contains(&("JARVIS_PG_ADMIN_PASSWORD".into(), "adminpw".into())));
        assert!(got.database.env.contains(&("JARVIS_PG_PORT".into(), "5434".into())));
        assert!(got.database.env.contains(&("COMPOSE_PROJECT_NAME".into(), "jarvis-app".into())));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn percent_coding_round_trips_odd_passwords() {
        for pw in ["abc123", "p@ss:w/rd%20 ü", "a%b"] {
            assert_eq!(pct_decode(&pct_encode(pw)), pw);
        }
        assert_eq!(pct_decode("a%2Fb"), "a/b");
        assert_eq!(pct_decode("100%"), "100%");
    }

    #[test]
    fn url_port_reads_the_port_or_defaults() {
        assert_eq!(url_port("postgres://u@127.0.0.1:5433/jarvis"), 5433);
        assert_eq!(url_port("postgres://u@127.0.0.1/jarvis"), 5432);
    }
}
