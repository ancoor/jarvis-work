//! First-run system check. `gather` reads the machine into `Facts`; `evaluate` is pure and
//! table-driven, so every outcome is testable without touching the machine.

use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;
use tauri::AppHandle;

/// Images plus the database.
pub const MIN_FREE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Docker Desktop needs Windows 10 22H2 (build 19045) or newer.
pub const MIN_WINDOWS_BUILD: u32 = 19045;
/// UNVERIFIED lower bound for Docker Desktop on macOS; adjust when checked against Docker's page.
pub const MIN_MACOS_MAJOR: u32 = 13;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RowState {
    Ok,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckFail {
    DiskLow,
    DataFolderBlocked,
    VirtualizationOff,
    OsTooOld,
    PortBusy,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: &'static str,
    pub label: &'static str,
    pub state: RowState,
    pub value: String,
    pub fail_kind: Option<CheckFail>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SystemCheck {
    pub rows: Vec<Row>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PortState {
    Free,
    Ours,
    Busy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Windows { build: u32 },
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Mac { major: u32 },
    Other,
}

/// Everything the check needs to know. `None` = could not be read.
#[derive(Clone, Debug)]
pub struct Facts {
    pub os: Os,
    pub free_bytes: Option<u64>,
    /// Err carries the reason for Details.
    pub data_folder: Result<(), String>,
    /// Some(false) = firmware says virtualization is off and no hypervisor is running.
    pub virtualization: Option<bool>,
    pub port: PortState,
    pub port_number: u16,
}

fn gb(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1024.0 / 1024.0 / 1024.0)
}

fn row(id: &'static str, label: &'static str, fail: Option<CheckFail>, value: String) -> Row {
    Row { id, label, state: if fail.is_some() { RowState::Failed } else { RowState::Ok }, value, fail_kind: fail }
}

pub fn evaluate(f: &Facts) -> SystemCheck {
    let (os_fail, os_value) = match f.os {
        Os::Windows { build } => ((build < MIN_WINDOWS_BUILD).then_some(CheckFail::OsTooOld), format!("Windows (build {build})")),
        Os::Mac { major } => ((major < MIN_MACOS_MAJOR).then_some(CheckFail::OsTooOld), format!("macOS {major}")),
        Os::Other => (None, "not detected".to_string()),
    };
    let (disk_fail, disk_value) = match f.free_bytes {
        Some(b) => ((b < MIN_FREE_BYTES).then_some(CheckFail::DiskLow), format!("{} free", gb(b))),
        None => (None, "not detected".to_string()),
    };
    let (folder_fail, folder_value) = match &f.data_folder {
        Ok(()) => (None, "writable".to_string()),
        Err(e) => (Some(CheckFail::DataFolderBlocked), e.clone()),
    };
    let (virt_fail, virt_value) = match f.virtualization {
        Some(true) => (None, "on".to_string()),
        Some(false) => (Some(CheckFail::VirtualizationOff), "off".to_string()),
        None => (None, "not detected".to_string()),
    };
    let (port_fail, port_value) = match f.port {
        PortState::Free => (None, format!("{} free", f.port_number)),
        PortState::Ours => (None, format!("{} in use by JARVIS", f.port_number)),
        PortState::Busy => (Some(CheckFail::PortBusy), format!("{} in use by another program", f.port_number)),
    };
    SystemCheck {
        rows: vec![
            row("os", "Operating system", os_fail, os_value),
            row("disk", "Free disk space", disk_fail, disk_value),
            row("dataFolder", "Data folder", folder_fail, folder_value),
            row("virtualization", "Virtualization", virt_fail, virt_value),
            row("port", "Database port", port_fail, port_value),
        ],
    }
}

/// `VirtualizationFirmwareEnabled,HypervisorPresent` as printed by the PowerShell probe (`True,False`).
/// Virtualization counts as on when either is true: with a hypervisor running, the firmware flag can read False.
pub fn parse_virtualization(output: &str) -> Option<bool> {
    let parts: Vec<bool> = output.trim().split(',').map(|p| p.trim().eq_ignore_ascii_case("true")).collect();
    let valid = output.trim().split(',').all(|p| matches!(p.trim().to_ascii_lowercase().as_str(), "true" | "false"));
    (valid && !parts.is_empty()).then(|| parts.iter().any(|b| *b))
}

/// Free bytes from `df -Pk <path>` output (POSIX format, 1024-byte blocks).
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_df_free(output: &str) -> Option<u64> {
    let line = output.lines().nth(1)?;
    let avail: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
    Some(avail * 1024)
}

pub fn parse_macos_major(output: &str) -> Option<u32> {
    output.trim().split('.').next()?.parse().ok()
}

fn run_text(cmd: &mut Command) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(windows)]
fn detect_os() -> Os {
    #[repr(C)]
    struct VersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        csd: [u16; 128],
    }
    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(info: *mut VersionInfo) -> i32;
    }
    let mut v = VersionInfo { size: std::mem::size_of::<VersionInfo>() as u32, major: 0, minor: 0, build: 0, platform: 0, csd: [0; 128] };
    // SAFETY: `v` is a correctly sized, initialised OSVERSIONINFOW; RtlGetVersion only writes into it.
    let status = unsafe { RtlGetVersion(&mut v) };
    if status == 0 { Os::Windows { build: v.build } } else { Os::Other }
}

#[cfg(target_os = "macos")]
fn detect_os() -> Os {
    run_text(Command::new("sw_vers").arg("-productVersion")).and_then(|t| parse_macos_major(&t)).map_or(Os::Other, |major| Os::Mac { major })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn detect_os() -> Os {
    Os::Other
}

#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(dir: *const u16, avail: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    }
    let mut probe = dir;
    while !probe.exists() {
        probe = probe.parent()?;
    }
    let wide: Vec<u16> = probe.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    // SAFETY: `wide` is NUL-terminated and the three out-pointers are valid for the call.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    (ok != 0).then_some(avail)
}

#[cfg(not(windows))]
fn free_bytes(dir: &Path) -> Option<u64> {
    let mut probe = dir;
    while !probe.exists() {
        probe = probe.parent()?;
    }
    run_text(Command::new("df").arg("-Pk").arg(probe)).and_then(|t| parse_df_free(&t))
}

fn check_writable(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let probe = dir.join(".write-test");
    std::fs::write(&probe, b"ok").map_err(|e| format!("{}: {e}", dir.display()))?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

#[cfg(windows)]
fn virtualization() -> Option<bool> {
    let script = "$ErrorActionPreference='Stop'; $f=(Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled; $h=(Get-CimInstance Win32_ComputerSystem).HypervisorPresent; \"$f,$h\"";
    run_text(Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script])).and_then(|t| parse_virtualization(&t))
}

#[cfg(not(windows))]
fn virtualization() -> Option<bool> {
    None
}

/// Port is "ours" when it is open and Docker publishes it (our container).
fn port_state(port: u16) -> PortState {
    if !crate::resources::port_open(port) {
        return PortState::Free;
    }
    let ours = run_text(Command::new("docker").args(["ps", "--format", "{{.Ports}}"])).is_some_and(|t| t.contains(&format!(":{port}->")));
    if ours { PortState::Ours } else { PortState::Busy }
}

pub fn gather(data_dir: &Path, db_port: u16) -> Facts {
    Facts {
        os: detect_os(),
        free_bytes: free_bytes(data_dir),
        data_folder: check_writable(data_dir),
        virtualization: virtualization(),
        port: port_state(db_port),
        port_number: db_port,
    }
}

#[tauri::command]
pub async fn system_check(app: AppHandle) -> Result<SystemCheck, String> {
    let dir = crate::first_run::data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let port = crate::data_choice::planned_port(&dir);
        evaluate(&gather(&dir, port))
    }).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Facts {
        Facts { os: Os::Windows { build: 26100 }, free_bytes: Some(50 << 30), data_folder: Ok(()), virtualization: Some(true), port: PortState::Free, port_number: 5433 }
    }
    fn failing(f: &Facts) -> Vec<(&'static str, CheckFail)> {
        evaluate(f).rows.iter().filter_map(|r| r.fail_kind.map(|k| (r.id, k))).collect()
    }

    #[test]
    fn a_healthy_machine_passes_every_row_in_contract_order() {
        let c = evaluate(&good());
        let ids: Vec<_> = c.rows.iter().map(|r| r.id).collect();
        assert_eq!(ids, vec!["os", "disk", "dataFolder", "virtualization", "port"]);
        assert!(c.rows.iter().all(|r| r.state == RowState::Ok && r.fail_kind.is_none()));
    }

    #[test]
    fn each_check_fails_with_its_own_kind() {
        let cases: Vec<(Facts, &str, CheckFail)> = vec![
            (Facts { os: Os::Windows { build: 19044 }, ..good() }, "os", CheckFail::OsTooOld),
            (Facts { os: Os::Mac { major: 11 }, ..good() }, "os", CheckFail::OsTooOld),
            (Facts { free_bytes: Some(MIN_FREE_BYTES - 1), ..good() }, "disk", CheckFail::DiskLow),
            (Facts { data_folder: Err("C:\\x: denied".into()), ..good() }, "dataFolder", CheckFail::DataFolderBlocked),
            (Facts { virtualization: Some(false), ..good() }, "virtualization", CheckFail::VirtualizationOff),
            (Facts { port: PortState::Busy, ..good() }, "port", CheckFail::PortBusy),
        ];
        for (f, id, kind) in cases {
            assert_eq!(failing(&f), vec![(id, kind)]);
        }
    }

    #[test]
    fn boundaries_and_unknowns_pass() {
        assert!(failing(&Facts { free_bytes: Some(MIN_FREE_BYTES), ..good() }).is_empty());
        assert!(failing(&Facts { os: Os::Windows { build: MIN_WINDOWS_BUILD }, ..good() }).is_empty());
        assert!(failing(&Facts { os: Os::Other, free_bytes: None, virtualization: None, ..good() }).is_empty());
        let c = evaluate(&Facts { virtualization: None, ..good() });
        assert_eq!(c.rows[3].value, "not detected");
        assert!(failing(&Facts { port: PortState::Ours, ..good() }).is_empty());
    }

    #[test]
    fn serialises_to_the_contract_shape() {
        let v = serde_json::to_value(evaluate(&Facts { port: PortState::Busy, ..good() })).unwrap();
        let port = &v["rows"][4];
        assert_eq!(port["id"], "port");
        assert_eq!(port["state"], "failed");
        assert_eq!(port["failKind"], "portBusy");
        assert!(v["rows"][0]["failKind"].is_null());
        assert_eq!(v["rows"][0]["state"], "ok");
        assert_eq!(serde_json::to_value(CheckFail::DataFolderBlocked).unwrap(), "dataFolderBlocked");
    }

    #[test]
    fn virtualization_output_parses() {
        assert_eq!(parse_virtualization("True,False\r\n"), Some(true));
        assert_eq!(parse_virtualization("False,True"), Some(true));
        assert_eq!(parse_virtualization("False,False"), Some(false));
        assert_eq!(parse_virtualization(",True"), None, "an empty firmware value is unknown, not off");
        assert_eq!(parse_virtualization("garbage"), None);
        assert_eq!(parse_virtualization(""), None);
    }

    #[test]
    fn df_and_sw_vers_parse() {
        let df = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk1 100000 40000 60000 40% /\n";
        assert_eq!(parse_df_free(df), Some(60000 * 1024));
        assert_eq!(parse_df_free("nope"), None);
        assert_eq!(parse_macos_major("14.5.1\n"), Some(14));
        assert_eq!(parse_macos_major("x"), None);
    }

    #[test]
    fn the_writable_probe_reports_a_blocked_folder() {
        let d = std::env::temp_dir().join(format!("jarvis-sc-{}", std::process::id()));
        assert!(check_writable(&d).is_ok());
        assert!(!d.join(".write-test").exists());
        // a folder under a regular file cannot be created
        let file = d.join("f");
        std::fs::write(&file, "x").unwrap();
        assert!(check_writable(&file.join("sub")).is_err());
        std::fs::remove_dir_all(&d).ok();
    }
}
