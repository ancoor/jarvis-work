//! Headless `jarvis-desktop --purge-data`: removes what an installed copy created, for the uninstaller's
//! "Delete the application data" checkbox. No window, no Tauri runtime.
//!
//! Exit codes: 0 everything removed, 1 some of it remains (listed in the log), 3 refused (the data is a developer's
//! source setup, project `jarvis`: nothing is deleted). The result is also written to `%TEMP%\jarvis-purge.log`.
//! Only the project of this copy's data choice is touched; keychain entries are removed by exact account name.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::data_choice::{self, DataChoice, Keychain, SecretStore, ACCT_ADMIN, ACCT_ADMIN_ADOPTED, ACCT_APP, ACCT_APP_ADOPTED, DEV_PROJECT, FRESH_PROJECT};
use crate::{first_run, keychain, resources};

pub const EXIT_OK: i32 = 0;
pub const EXIT_REMAINS: i32 = 1;
pub const EXIT_REFUSED: i32 = 3;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    RemoveContainers(String),
    RemoveVolumes(String),
    DeleteSecret(String),
    RemoveDir(PathBuf),
    /// Removed only when nothing else is in it (the shared JARVIS folder).
    RemoveDirIfEmpty(PathBuf),
}

impl Step {
    pub fn describe(&self) -> String {
        match self {
            Step::RemoveContainers(p) => format!("database container of project {p}"),
            Step::RemoveVolumes(p) => format!("database volume of project {p}"),
            Step::DeleteSecret(a) => format!("keychain entry {a}"),
            Step::RemoveDir(p) | Step::RemoveDirIfEmpty(p) => format!("folder {}", p.display()),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Plan {
    Refuse(String),
    Steps(Vec<Step>),
}

pub struct Facts {
    pub choice: Option<DataChoice>,
    pub env_project: Option<String>,
    /// Does a source setup (or its database) share this user's keychain key and JARVIS folder? None = could not tell.
    pub shared_with_source: Option<bool>,
    pub app_data_dir: Option<PathBuf>,
    pub jarvis_dir: Option<PathBuf>,
}

/// Pure. Refuses the developer's project; otherwise containers, volumes, logins, (master key, models), then the app data folder last
/// (the marker that records the choice is read before anything is deleted).
pub fn plan(f: &Facts) -> Plan {
    let project = f.env_project.as_deref().filter(|p| !p.is_empty()).unwrap_or(if f.choice == Some(DataChoice::Adopt) { DEV_PROJECT } else { FRESH_PROJECT });
    if project == DEV_PROJECT {
        return Plan::Refuse("this copy uses your existing source setup's database (project jarvis); it was not touched. Remove it from the source checkout if you want it gone.".into());
    }
    let mut steps = vec![Step::RemoveContainers(project.to_string()), Step::RemoveVolumes(project.to_string())];
    for a in [ACCT_ADMIN, ACCT_APP, ACCT_ADMIN_ADOPTED, ACCT_APP_ADOPTED] {
        steps.push(Step::DeleteSecret(a.into()));
    }
    // The master key is shared with any source setup and any other data of this user: only an explicit fresh choice, with proof nothing else uses it.
    let nothing_else = f.shared_with_source == Some(false);
    if f.choice == Some(DataChoice::Fresh) && nothing_else {
        steps.push(Step::DeleteSecret(keychain::MASTER_KEY_ACCOUNT.into()));
    }
    if nothing_else {
        if let Some(j) = &f.jarvis_dir {
            steps.push(Step::RemoveDir(j.join("models")));
            steps.push(Step::RemoveDirIfEmpty(j.clone()));
        }
    }
    if let Some(a) = &f.app_data_dir {
        steps.push(Step::RemoveDir(a.clone()));
    }
    Plan::Steps(steps)
}

pub trait Ops {
    fn remove_containers(&self, project: &str) -> Result<(), String>;
    fn remove_volumes(&self, project: &str) -> Result<(), String>;
    fn delete_secret(&self, account: &str) -> Result<(), String>;
    fn remove_dir(&self, path: &Path, only_if_empty: bool) -> Result<(), String>;
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub removed: Vec<String>,
    /// What is left, each with the reason.
    pub remaining: Vec<String>,
}

pub fn execute(steps: &[Step], ops: &dyn Ops) -> Report {
    let mut r = Report::default();
    for s in steps {
        let res = match s {
            Step::RemoveContainers(p) => ops.remove_containers(p),
            Step::RemoveVolumes(p) => ops.remove_volumes(p),
            Step::DeleteSecret(a) => ops.delete_secret(a),
            Step::RemoveDir(p) => ops.remove_dir(p, false),
            Step::RemoveDirIfEmpty(p) => ops.remove_dir(p, true),
        };
        match res {
            Ok(()) => r.removed.push(s.describe()),
            Err(e) => r.remaining.push(format!("{}: {e}", s.describe())),
        }
    }
    r
}

pub fn exit_code(p: &Plan, r: Option<&Report>) -> i32 {
    match (p, r) {
        (Plan::Refuse(_), _) => EXIT_REFUSED,
        (_, Some(r)) if !r.remaining.is_empty() => EXIT_REMAINS,
        _ => EXIT_OK,
    }
}

pub fn log_text(p: &Plan, r: Option<&Report>) -> String {
    let mut out = String::from("JARVIS purge\n");
    match p {
        Plan::Refuse(why) => out.push_str(&format!("REFUSED: {why}\nNothing was deleted.\n")),
        Plan::Steps(_) => {
            if let Some(r) = r {
                for x in &r.removed {
                    out.push_str(&format!("removed: {x}\n"));
                }
                for x in &r.remaining {
                    out.push_str(&format!("REMAINS: {x}\n"));
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------- real ops

struct RealOps;

fn docker_lines(args: &[&str]) -> Result<Vec<String>, String> {
    match data_choice::docker_query(args, Duration::from_secs(30)) {
        Some((true, out)) => Ok(out.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()),
        Some((false, out)) => Err(format!("Docker said: {}", out.trim().lines().next().unwrap_or("an error"))),
        None => Err("Docker is not running".into()),
    }
}

impl Ops for RealOps {
    fn remove_containers(&self, project: &str) -> Result<(), String> {
        let filter = format!("label=com.docker.compose.project={project}");
        let ids = docker_lines(&["ps", "-aq", "--filter", &filter])?;
        if ids.is_empty() {
            return Ok(());
        }
        let mut args = vec!["rm", "-f"];
        args.extend(ids.iter().map(String::as_str));
        docker_lines(&args).map(|_| ())
    }
    fn remove_volumes(&self, project: &str) -> Result<(), String> {
        let filter = format!("label=com.docker.compose.project={project}");
        let names = docker_lines(&["volume", "ls", "-q", "--filter", &filter])?;
        if names.is_empty() {
            return Ok(());
        }
        let mut args = vec!["volume", "rm", "-f"];
        args.extend(names.iter().map(String::as_str));
        docker_lines(&args).map(|_| ())
    }
    fn delete_secret(&self, account: &str) -> Result<(), String> {
        Keychain.delete(account).map(|_| ())
    }
    fn remove_dir(&self, path: &Path, only_if_empty: bool) -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }
        let r = if only_if_empty { std::fs::remove_dir(path) } else { std::fs::remove_dir_all(path) };
        match r {
            Ok(()) => Ok(()),
            // A folder that still holds a source setup's files is correctly left alone.
            Err(_) if only_if_empty && path.read_dir().map(|mut d| d.next().is_some()).unwrap_or(false) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Does a source setup share this user's keychain key and JARVIS folder? None when Docker could not be asked.
fn shared_with_source_real(jarvis_dir: Option<&Path>) -> Option<bool> {
    if jarvis_dir.is_some_and(|d| d.join("source.json").is_file()) {
        return Some(true);
    }
    let name = format!("name=^{}$", resources::volume_name(DEV_PROJECT));
    match data_choice::docker_query(&["volume", "ls", "-q", "--filter", &name], Duration::from_secs(8)) {
        Some((true, out)) => Some(!out.trim().is_empty()),
        _ => None,
    }
}

/// Entry point for `--purge-data`. Returns the process exit code.
pub fn run_cli() -> i32 {
    let app = data_choice::app_data_dir();
    let jarvis = data_choice::jarvis_dir();
    let choice = app.as_deref().and_then(first_run::read).and_then(|m| m.data);
    let facts = Facts {
        choice,
        env_project: std::env::var("COMPOSE_PROJECT_NAME").ok(),
        shared_with_source: shared_with_source_real(jarvis.as_deref()),
        app_data_dir: app,
        jarvis_dir: jarvis,
    };
    let p = plan(&facts);
    let report = match &p {
        Plan::Steps(steps) => Some(execute(steps, &RealOps)),
        Plan::Refuse(_) => None,
    };
    let text = log_text(&p, report.as_ref());
    print!("{text}");
    let _ = std::fs::write(std::env::temp_dir().join("jarvis-purge.log"), &text);
    exit_code(&p, report.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn facts(choice: Option<DataChoice>, shared: Option<bool>) -> Facts {
        Facts { choice, env_project: None, shared_with_source: shared, app_data_dir: Some("/app".into()), jarvis_dir: Some("/j".into()) }
    }

    fn secrets(p: &Plan) -> Vec<String> {
        match p {
            Plan::Steps(s) => s.iter().filter_map(|x| if let Step::DeleteSecret(a) = x { Some(a.clone()) } else { None }).collect(),
            _ => vec![],
        }
    }

    #[test]
    fn an_adopted_dev_project_is_refused_and_nothing_is_planned() {
        let p = plan(&facts(Some(DataChoice::Adopt), Some(false)));
        assert!(matches!(&p, Plan::Refuse(why) if why.contains("jarvis")));
        assert_eq!(exit_code(&p, None), 3);
        let mut f = facts(Some(DataChoice::Fresh), Some(false));
        f.env_project = Some("jarvis".into());
        assert!(matches!(plan(&f), Plan::Refuse(_)), "the dev project is refused whatever selected it");
        let text = log_text(&p, None);
        assert!(text.contains("REFUSED") && text.contains("Nothing was deleted"));
    }

    #[test]
    fn a_fresh_purge_runs_in_a_safe_order_with_the_app_folder_last() {
        let Plan::Steps(s) = plan(&facts(Some(DataChoice::Fresh), Some(false))) else { panic!("refused") };
        assert_eq!(s[0], Step::RemoveContainers("jarvis-app".into()));
        assert_eq!(s[1], Step::RemoveVolumes("jarvis-app".into()));
        assert!(matches!(&s[2], Step::DeleteSecret(a) if a == "db-admin-password"));
        assert_eq!(s.last().unwrap(), &Step::RemoveDir("/app".into()));
        let pos = |x: &Step| s.iter().position(|y| y == x).unwrap();
        assert!(pos(&Step::DeleteSecret("master-key".into())) > pos(&Step::DeleteSecret("db-app-password".into())));
        assert!(pos(&Step::RemoveDirIfEmpty("/j".into())) > pos(&Step::RemoveDir(PathBuf::from("/j").join("models"))));
        assert!(!s.iter().any(|x| matches!(x, Step::RemoveContainers(p) | Step::RemoveVolumes(p) if p == "jarvis")));
    }

    #[test]
    fn the_master_key_and_models_are_kept_unless_fresh_and_nothing_else_uses_them() {
        let master = "master-key".to_string();
        assert!(secrets(&plan(&facts(Some(DataChoice::Fresh), Some(false)))).contains(&master));
        for (choice, shared) in [(Some(DataChoice::Fresh), Some(true)), (Some(DataChoice::Fresh), None), (None, Some(false)), (None, None)] {
            let p = plan(&facts(choice, shared));
            assert!(!secrets(&p).contains(&master), "{choice:?} {shared:?}");
            if let Plan::Steps(s) = &p {
                let models = s.iter().any(|x| matches!(x, Step::RemoveDir(d) if d.ends_with("models")));
                assert_eq!(models, shared == Some(false), "models only go when nothing else shares them: {choice:?} {shared:?}");
            }
        }
        // a test project name is honoured
        let mut f = facts(Some(DataChoice::Fresh), Some(true));
        f.env_project = Some("jarvis-test".into());
        let Plan::Steps(s) = plan(&f) else { panic!() };
        assert_eq!(s[0], Step::RemoveContainers("jarvis-test".into()));
    }

    struct Fake {
        docker_up: bool,
        calls: RefCell<Vec<String>>,
    }
    impl Ops for Fake {
        fn remove_containers(&self, p: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("c:{p}"));
            if self.docker_up { Ok(()) } else { Err("Docker is not running".into()) }
        }
        fn remove_volumes(&self, p: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("v:{p}"));
            if self.docker_up { Ok(()) } else { Err("Docker is not running".into()) }
        }
        fn delete_secret(&self, a: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("k:{a}"));
            Ok(())
        }
        fn remove_dir(&self, p: &Path, e: bool) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("d:{}:{e}", p.display()));
            Ok(())
        }
    }

    #[test]
    fn without_docker_it_deletes_what_it_can_and_lists_what_remains() {
        let p = plan(&facts(Some(DataChoice::Fresh), Some(false)));
        let Plan::Steps(steps) = &p else { panic!() };
        let fake = Fake { docker_up: false, calls: RefCell::new(vec![]) };
        let r = execute(steps, &fake);
        assert_eq!(r.remaining.len(), 2);
        assert!(r.remaining[0].contains("project jarvis-app") && r.remaining[0].contains("Docker is not running"));
        assert!(fake.calls.borrow().iter().any(|c| c.starts_with("k:db-app-password")), "keychain still cleared");
        assert!(fake.calls.borrow().last().unwrap().starts_with("d:/app") || fake.calls.borrow().last().unwrap().starts_with("d:\\app"));
        assert_eq!(exit_code(&p, Some(&r)), 1);
        assert!(log_text(&p, Some(&r)).contains("REMAINS"));
        let ok = execute(steps, &Fake { docker_up: true, calls: RefCell::new(vec![]) });
        assert!(ok.remaining.is_empty());
        assert_eq!(exit_code(&p, Some(&ok)), 0);
    }

    #[test]
    fn real_dir_removal_keeps_a_shared_folder_that_still_has_files() {
        let d = std::env::temp_dir().join(format!("jarvis-purge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("models")).unwrap();
        std::fs::write(d.join("source.json"), "{}").unwrap();
        let ops = RealOps;
        ops.remove_dir(&d.join("models"), false).unwrap();
        ops.remove_dir(&d, true).unwrap();
        assert!(d.join("source.json").exists(), "a non-empty shared folder is kept");
        std::fs::remove_file(d.join("source.json")).unwrap();
        ops.remove_dir(&d, true).unwrap();
        assert!(!d.exists());
        ops.remove_dir(&d, false).unwrap();
    }

    #[test]
    fn accounts_match_the_ones_the_app_writes() {
        assert_eq!((ACCT_ADMIN, ACCT_APP, ACCT_ADMIN_ADOPTED, ACCT_APP_ADOPTED), ("db-admin-password", "db-app-password", "db-admin-password-adopted", "db-app-password-adopted"));
        assert_eq!(keychain::MASTER_KEY_ACCOUNT, "master-key");
    }
}
