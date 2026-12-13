// Windows: no console window in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Headless uninstall helper: no window, no single-instance check (see purge.rs for the exit codes).
    if std::env::args().any(|a| a == "--purge-data") {
        std::process::exit(jarvis_desktop_lib::purge::run_cli());
    }
    jarvis_desktop_lib::run();
}
