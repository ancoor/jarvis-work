//! Spawns and supervises the JARVIS backend (the @jarvis/api Node bundle) as a
//! Tauri sidecar bound to 127.0.0.1. The shell owns the secrets: it reads the
//! master key from the OS keychain, mints a per-run API token, picks a free
//! port, and passes all three to the sidecar through the environment. None of
//! these values are written to disk or exposed to the webview except the token
//! and port, which the webview needs to call the local API.

use std::net::TcpListener;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::boot::{BootState, FailKind, Stage};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// Connection details the webview needs to reach the local API.
#[derive(Clone, serde::Serialize)]
pub struct ApiInfo {
    pub port: u16,
    pub token: String,
}

/// Holds the running sidecar child so it can be killed on exit.
#[derive(Default)]
pub struct SidecarState {
    pub child: Mutex<Option<CommandChild>>,
}

pub struct SidecarConfig {
    pub database_url: String,
    /// Installed copy: the Postgres container's name, for the API's backups (`docker exec`). None keeps the API's default.
    pub pg_container: Option<String>,
    pub master_key_hex: String,
    pub token: String,
    pub time_zone: String,
    /// The ML sidecar, when running: lets the API parse files and probe voice.
    pub ml: Option<crate::ml_sidecar::MlInfo>,
    /// Installed copy: the API migrates the database and sets the app login before it serves.
    pub provision: Option<Provision>,
}

pub struct Provision {
    pub admin_url: String,
    pub app_password: String,
    pub migrations_root: std::path::PathBuf,
}

/// Starts the API sidecar. Returns the port + token once the process is
/// spawned; readiness is confirmed separately by the webview polling /health.
pub fn start(app: &AppHandle, config: SidecarConfig, port: u16) -> Result<ApiInfo, String> {

    let mut sidecar = app
        .shell()
        .sidecar("jarvis-api")
        .map_err(|e| format!("sidecar lookup: {e}"))?
        .env("JARVIS_DATABASE_URL", &config.database_url)
        .env("JARVIS_API_TOKEN", &config.token)
        .env("JARVIS_MASTER_KEY_HEX", &config.master_key_hex)
        .env("JARVIS_API_PORT", port.to_string())
        .env("JARVIS_PARENT_PID", std::process::id().to_string())
        .env("JARVIS_TIME_ZONE", &config.time_zone);
    if let Some(c) = &config.pg_container {
        sidecar = sidecar.env("JARVIS_PG_CONTAINER", c);
    }
    if let Some(p) = &config.provision {
        sidecar = sidecar
            .env("JARVIS_PROVISION_ADMIN_URL", &p.admin_url)
            .env("JARVIS_APP_PASSWORD", &p.app_password)
            .env("JARVIS_MIGRATIONS_ROOT", p.migrations_root.as_os_str())
            // The shipped copy carries the core migrations only.
            .env("JARVIS_MIGRATION_SETS", "core");
    }
    if let Some(ml) = &config.ml {
        sidecar = sidecar
            .env("JARVIS_SIDECAR_URL", format!("http://127.0.0.1:{}", ml.port))
            .env("JARVIS_SIDECAR_TOKEN", &ml.token);
    }

    let (mut rx, child) = sidecar.spawn().map_err(|e| format!("sidecar spawn: {e}"))?;

    app.state::<SidecarState>()
        .child
        .lock()
        .unwrap()
        .replace(child);

    // Forward sidecar stdout/stderr to the shell log for debugging. Never log env.
    let watcher = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    eprintln!("[api] {}", String::from_utf8_lossy(&line).trim_end())
                }
                CommandEvent::Stderr(line) => {
                    eprintln!("[api!] {}", String::from_utf8_lossy(&line).trim_end())
                }
                CommandEvent::Terminated(payload) => {
                    eprintln!("[api] terminated: {:?}", payload.code);
                    // `stop` takes the child first, so a child still in the slot means the API died on its own.
                    let died = watcher.state::<SidecarState>().child.lock().unwrap().take().is_some();
                    if died {
                        let detail = format!("the engine exited (code {:?})", payload.code);
                        watcher.state::<BootState>().fail(Stage::Engine, FailKind::EngineExited, detail);
                    }
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(ApiInfo {
        port,
        token: config.token,
    })
}

pub fn stop(app: &AppHandle) {
    if let Some(child) = app.state::<SidecarState>().child.lock().unwrap().take() {
        let _ = child.kill();
    }
}

/// Binds port 0 to let the OS choose a free port, then releases it. A brief race
/// window exists before the sidecar binds; acceptable for a single-user desktop.
pub fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("pick port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("pick port: {e}"))?
        .port();
    drop(listener);
    std::thread::sleep(Duration::from_millis(10));
    Ok(port)
}
