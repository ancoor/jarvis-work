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

fn quiet(cmd: &mut Command) -> &mut Command {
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
            if has(&dir) {
                return Some(dir);
            }
            cur = dir.parent().map(Path::to_path_buf);
        }
    }
    let built_from = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let built_from = built_from.canonicalize().ok()?;
    has(&built_from).then_some(built_from)
}

/// One value from the repo's `.env` (no export, no interpolation).
pub fn dotenv_value(root: &Path, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(root.join(".env")).ok()?;
    text.lines().find_map(|l| {
        let (k, v) = l.trim().split_once('=')?;
        (k.trim() == key).then(|| v.trim().trim_matches('"').trim_matches('\'').to_string())
    })
}

fn docker_ready() -> bool {
    ok(Command::new("docker").arg("info"))
}

fn docker_desktop_exe() -> Option<PathBuf> {
    [
        std::env::var("ProgramFiles").ok().map(|p| PathBuf::from(p).join("Docker/Docker/Docker Desktop.exe")),
        Some(PathBuf::from("/Applications/Docker.app")),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.exists())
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

fn port_open(port: u16) -> bool {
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
fn compose_up(compose: &Path, limit: Duration) -> Result<(), String> {
    let mut up = Command::new("docker");
    up.args(["compose", "-f"]).arg(compose).args(["up", "-d"]);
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
pub fn ensure(db_port: u16, report: &mut dyn FnMut(Stage)) -> Result<(), (FailKind, String)> {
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
    let root = repo_root().ok_or((FailKind::NoRepoRoot, "Couldn't find the JARVIS folder (set JARVIS_HOME).".to_string()))?;
    let compose = root.join("infrastructure").join("docker-compose.yml");
    compose_up(&compose, Duration::from_secs(300)).map_err(|e| (FailKind::ComposeFailed, e))?;
    if !wait_for(Duration::from_secs(90), || port_open(db_port)) {
        return Err((FailKind::DatabaseTimeout, "The database didn't start listening in time.".into()));
    }
    Ok(())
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
    fn url_port_reads_the_port_or_defaults() {
        assert_eq!(url_port("postgres://u@127.0.0.1:5433/jarvis"), 5433);
        assert_eq!(url_port("postgres://u@127.0.0.1/jarvis"), 5432);
    }
}
