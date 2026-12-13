//! JARVIS desktop shell (spec Module 18, Part 3.1). Tauri 2.
//!
//! Responsibilities: own the OS keychain master key, start the API sidecar on
//! 127.0.0.1, expose the local API's port+token to the webview, provide a tray
//! icon, a global hotkey to show/focus the window, and push-to-talk later.
//! The shell never implements JARVIS logic; everything runs in the sidecar.

mod boot;
mod data_choice;
mod db_provider;
mod docker_setup;
mod first_run;
mod keychain;
mod ml_sidecar;
pub mod purge;
mod resources;
mod sidecar;
mod syscheck;

use std::env;

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use boot::{BootPlan, BootState};
use ml_sidecar::{MlInfo, MlState};
use sidecar::{ApiInfo, SidecarState};

/// The webview calls this once on load to learn where the local API is and which
/// bearer token to use. Both are per-run and never persisted.
#[tauri::command]
fn api_info(state: tauri::State<'_, ApiInfo>) -> ApiInfo {
    state.inner().clone()
}

/// Where the webview opens the ML sidecar's /voice channel (ADR-0006). None
/// when the sidecar isn't available; the UI then hides voice.
#[tauri::command]
fn voice_info(state: tauri::State<'_, MlState>) -> Option<MlInfo> {
    state.info.lock().unwrap().clone()
}

/// Hands the master key to the webview only if it explicitly needs to run crypto
/// client-side. Normally the sidecar holds it; kept for completeness and audited.
#[tauri::command]
fn reveal_master_key_hex() -> Result<String, String> {
    keychain::get_or_create_master_key_hex()
}

/// The webview reports what the mic is doing; the tray tooltip mirrors it.
#[tauri::command]
fn set_tray_status(app: AppHandle, status: String) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(format!("JARVIS: {status}")));
    }
}

/// Quits JARVIS completely (the window's close button only hides to the tray). Used by the first-run flow's "Close JARVIS".
#[tauri::command]
fn quit_app(app: AppHandle) {
    sidecar::stop(&app);
    ml_sidecar::stop(&app);
    docker_setup::shutdown(&app);
    app.exit(0);
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_store::Builder::new().build())
        .manage(SidecarState::default())
        .manage(MlState::default())
        .manage(BootState::default())
        .manage(docker_setup::InstallState::default())
        .invoke_handler(tauri::generate_handler![boot::boot_status, boot::retry_boot,
            first_run::first_run_status,
            first_run::first_run_set_step,
            data_choice::existing_data,
            data_choice::first_run_choose_data,
            first_run::first_run_complete,
            syscheck::system_check,
            docker_setup::docker_status,
            docker_setup::docker_install_start,
            docker_setup::docker_install_cancel,
            docker_setup::docker_install_status,
            docker_setup::docker_open_download_page,
            docker_setup::docker_start,
            docker_setup::restart_computer,
            quit_app,
            api_info, voice_info, set_tray_status, reveal_master_key_hex])
        .setup(|app| {
            let handle = app.handle().clone();

            // Secrets: master key from the OS keychain, token minted per run.
            let master_key_hex =
                keychain::get_or_create_master_key_hex().map_err(|e| format!("master key: {e}"))?;
            let token = keychain::new_api_token();

            // Database: a source checkout uses its own .env. An installed copy derives its layout (compose project, port,
            // logins) from the first-run marker at each boot, see boot::run_boot, so nothing is created in the keychain here.
            let root = resources::repo_root();
            let source_database_url = root.is_some().then(|| {
                env::var("JARVIS_DATABASE_URL")
                    .ok()
                    .or_else(|| root.as_ref().and_then(|r| resources::dotenv_value(r, "JARVIS_DATABASE_URL")))
                    .unwrap_or_else(|| "postgres://jarvis_app@127.0.0.1:5432/jarvis".to_string())
            });
            let resource_dir = app.path().resource_dir().map_err(|e| format!("resource folder: {e}"))?;
            let time_zone = env::var("JARVIS_TIME_ZONE").unwrap_or_else(|_| "UTC".to_string());

            // The window opens at once. Docker + the database come up in the
            // background, then the API starts; the webview polls /health.
            let port = sidecar::pick_free_port()?;
            app.manage(ApiInfo { port, token: token.clone() });
            let ml_port = sidecar::pick_free_port()?;
            let ml_token = keychain::new_api_token();
            app.manage(BootPlan { source_database_url, resource_dir, master_key_hex, token, time_zone, port, ml_port, ml_token });
            // A source checkout and a finished set-up boot at once. An installed copy that has not finished
            // first-run waits: the UI starts boot with `retry_boot` when it reaches the database step.
            let data_dir = first_run::data_dir(&handle)?;
            let marker = first_run::read(&data_dir);
            first_run::note_launch(&data_dir);
            if first_run::should_autostart_boot(root.is_some(), marker.as_ref()) {
                boot::spawn_boot(&handle);
            }

            // Global hotkey: Ctrl/Cmd+Shift+J shows and focuses JARVIS.
            #[cfg(desktop)]
            {
                // Cmd on macOS, Ctrl elsewhere.
                let primary = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
                let hotkey = Shortcut::new(Some(primary | Modifiers::SHIFT), Code::KeyJ);
                let hk = hotkey;
                app.global_shortcut()
                    .on_shortcut(hotkey, move |app, _sc, event| {
                        if event.state() == ShortcutState::Pressed {
                            show_main_window(app);
                        }
                        let _ = hk;
                    })?;

                // Ctrl/Cmd+Shift+Space: talk to JARVIS (or interrupt it while it speaks).
                let voice_key = Shortcut::new(Some(primary | Modifiers::SHIFT), Code::Space);
                app.global_shortcut()
                    .on_shortcut(voice_key, move |app, _sc, event| {
                        if event.state() == ShortcutState::Pressed {
                            let _ = app.emit("jarvis://voice-hotkey", ());
                        }
                    })?;
            }

            // Tray icon with Show / Quit.
            let show_i = MenuItem::with_id(app, "show", "Show JARVIS", true, None::<&str>)?;
            let dnd_i = CheckMenuItem::with_id(app, "dnd", "Do not disturb", true, false, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &dnd_i, &quit_i])?;
            let dnd_item = dnd_i.clone();
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("JARVIS")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "dnd" => {
                        // The check item flips itself; tell the webview the new state.
                        let _ = app.emit("jarvis://dnd", dnd_item.is_checked().unwrap_or(false));
                    }
                    "quit" => {
                        sidecar::stop(app);
                        ml_sidecar::stop(app);
                        docker_setup::shutdown(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            let _ = handle.emit("jarvis://ready", ());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides to tray; quitting happens from the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building JARVIS")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                sidecar::stop(app);
                ml_sidecar::stop(app);
                docker_setup::shutdown(app);
            }
        });
}
