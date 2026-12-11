//! Starts and supervises the Python ML sidecar (document parsing + local voice,
//! ADR-0006) on 127.0.0.1, like the API sidecar. The shell mints its token and
//! picks its port; the API gets both (JARVIS_SIDECAR_URL/TOKEN) so parsing and
//! the voice probe light up, and the webview gets them via `voice_info` to open
//! the /voice control channel.
//!
//! There is no frozen Python binary yet, so the interpreter is resolved:
//! JARVIS_ML_SIDECAR_PYTHON + JARVIS_ML_SIDECAR_DIR, else (dev builds) the
//! repo's runtimes/ml-sidecar/.venv. If neither exists the app still runs and
//! coverage reports voice/parsing as unavailable: never a hard failure.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

/// Where the webview reaches the sidecar's /voice channel.
#[derive(Clone, serde::Serialize)]
pub struct MlInfo {
    pub port: u16,
    pub token: String,
}

#[derive(Default)]
pub struct MlState {
    pub child: Mutex<Option<Child>>,
    pub info: Mutex<Option<MlInfo>>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct MlCommand {
    pub python: PathBuf,
    pub dir: PathBuf,
}

/// Decide how to run the sidecar. Pure: the environment and filesystem are
/// passed in so the precedence is unit-tested.
pub fn resolve(
    env_python: Option<String>,
    env_dir: Option<String>,
    dev_dir: Option<PathBuf>,
    exists: impl Fn(&Path) -> bool,
) -> Option<MlCommand> {
    if let (Some(python), Some(dir)) = (env_python, env_dir) {
        let (python, dir) = (PathBuf::from(python), PathBuf::from(dir));
        return (exists(&python) && exists(&dir)).then_some(MlCommand { python, dir });
    }
    let dir = dev_dir?;
    let python = if cfg!(windows) {
        dir.join(".venv").join("Scripts").join("python.exe")
    } else {
        dir.join(".venv").join("bin").join("python")
    };
    exists(&python).then_some(MlCommand { python, dir })
}

/// The repo's sidecar directory, for dev builds only.
pub fn dev_dir() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../runtimes/ml-sidecar"))
    } else {
        None
    }
}

/// Start the sidecar if it can be found. Returns its port + token on success.
pub fn start(app: &AppHandle, port: u16, token: String) -> Option<MlInfo> {
    let cmd = resolve(
        std::env::var("JARVIS_ML_SIDECAR_PYTHON").ok(),
        std::env::var("JARVIS_ML_SIDECAR_DIR").ok(),
        dev_dir(),
        |p| p.exists(),
    );
    let Some(cmd) = cmd else {
        eprintln!("[ml] no ML sidecar found; voice and document parsing are unavailable");
        return None;
    };

    let mut command = Command::new(&cmd.python);
    command
        .args(["-m", "jarvis_sidecar.server"])
        .current_dir(&cmd.dir)
        .env("JARVIS_SIDECAR_PORT", port.to_string())
        .env("JARVIS_PARENT_PID", std::process::id().to_string())
        .env("JARVIS_SIDECAR_TOKEN", &token)
        .env("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match command.spawn() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[ml] could not start the ML sidecar: {e}");
            return None;
        }
    };
    // Forward logs (never the environment).
    if let Some(out) = child.stdout.take() {
        std::thread::spawn(move || BufReader::new(out).lines().map_while(Result::ok).for_each(|l| eprintln!("[ml] {l}")));
    }
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).for_each(|l| eprintln!("[ml!] {l}")));
    }

    let info = MlInfo { port, token };
    let state = app.state::<MlState>();
    state.child.lock().unwrap().replace(child);
    state.info.lock().unwrap().replace(info.clone());
    Some(info)
}

pub fn stop(app: &AppHandle) {
    if let Some(mut child) = app.state::<MlState>().child.lock().unwrap().take() {
        // On Windows a venv's python.exe is a launcher that spawns the real
        // interpreter as a child; killing only the launcher would orphan the
        // process that holds the microphone. Kill the whole tree.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.id().to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn venv_python(dir: &Path) -> PathBuf {
        if cfg!(windows) {
            dir.join(".venv").join("Scripts").join("python.exe")
        } else {
            dir.join(".venv").join("bin").join("python")
        }
    }

    #[test]
    fn explicit_environment_wins_when_it_exists() {
        let got = resolve(Some("C:/py/python.exe".into()), Some("C:/side".into()), Some(PathBuf::from("D:/repo/ml")), |_| true);
        assert_eq!(got, Some(MlCommand { python: PathBuf::from("C:/py/python.exe"), dir: PathBuf::from("C:/side") }));
    }

    #[test]
    fn explicit_environment_that_does_not_exist_is_not_silently_replaced() {
        let got = resolve(Some("C:/missing.exe".into()), Some("C:/side".into()), Some(PathBuf::from("D:/repo/ml")), |p| !p.ends_with("missing.exe"));
        assert_eq!(got, None);
    }

    #[test]
    fn dev_builds_fall_back_to_the_repo_venv() {
        let dir = PathBuf::from("D:/repo/runtimes/ml-sidecar");
        let py = venv_python(&dir);
        let got = resolve(None, None, Some(dir.clone()), |p| p == py);
        assert_eq!(got, Some(MlCommand { python: py, dir }));
    }

    #[test]
    fn nothing_found_means_no_sidecar_not_an_error() {
        assert_eq!(resolve(None, None, Some(PathBuf::from("D:/nowhere")), |_| false), None);
        assert_eq!(resolve(None, None, None, |_| true), None);
    }
}
