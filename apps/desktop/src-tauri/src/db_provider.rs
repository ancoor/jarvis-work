//! The seam between "bring the database up" and how that is done. Today only Docker exists
//! (`DockerProvider` wraps `resources::ensure`); an embedded Postgres can slot in later
//! without `boot.rs` changing.

use crate::boot::{FailKind, Stage};
use crate::resources::{self, Database};

pub type ProviderResult = Result<(), (FailKind, String)>;

pub trait DbProvider {
    /// One-time work before the first start (nothing for Docker; initdb for an embedded database).
    fn prepare(&self, report: &mut dyn FnMut(Stage)) -> ProviderResult;
    /// Brings the database up and waits until it answers. Idempotent.
    fn start(&self, report: &mut dyn FnMut(Stage)) -> ProviderResult;
    /// Stops what `start` began. The Docker container is deliberately left running between launches.
    #[allow(dead_code)] // part of the seam; no caller yet
    fn stop(&self);
}

pub struct DockerProvider<'a> {
    pub db_port: u16,
    pub database: &'a Database,
}

impl DbProvider for DockerProvider<'_> {
    fn prepare(&self, _report: &mut dyn FnMut(Stage)) -> ProviderResult {
        Ok(())
    }
    fn start(&self, report: &mut dyn FnMut(Stage)) -> ProviderResult {
        resources::ensure(self.db_port, self.database, report)
    }
    fn stop(&self) {}
}

/// prepare, then start; a failed prepare stops here.
pub fn bring_up(provider: &dyn DbProvider, report: &mut dyn FnMut(Stage)) -> ProviderResult {
    provider.prepare(report)?;
    provider.start(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake {
        log: RefCell<Vec<&'static str>>,
        fail_prepare: bool,
        fail_start: bool,
    }
    impl DbProvider for Fake {
        fn prepare(&self, report: &mut dyn FnMut(Stage)) -> ProviderResult {
            self.log.borrow_mut().push("prepare");
            report(Stage::Checking);
            if self.fail_prepare { Err((FailKind::Internal, "p".into())) } else { Ok(()) }
        }
        fn start(&self, report: &mut dyn FnMut(Stage)) -> ProviderResult {
            self.log.borrow_mut().push("start");
            report(Stage::Database);
            if self.fail_start { Err((FailKind::ComposeFailed, "s".into())) } else { Ok(()) }
        }
        fn stop(&self) {
            self.log.borrow_mut().push("stop");
        }
    }
    fn fake(fp: bool, fs: bool) -> Fake {
        Fake { log: RefCell::new(vec![]), fail_prepare: fp, fail_start: fs }
    }

    #[test]
    fn prepare_runs_before_start_and_stages_are_forwarded() {
        let f = fake(false, false);
        let mut seen = vec![];
        assert!(bring_up(&f, &mut |s| seen.push(s)).is_ok());
        assert_eq!(*f.log.borrow(), vec!["prepare", "start"]);
        assert_eq!(seen, vec![Stage::Checking, Stage::Database]);
    }

    #[test]
    fn a_failed_prepare_skips_start() {
        let f = fake(true, false);
        let err = bring_up(&f, &mut |_| {}).unwrap_err();
        assert_eq!(err.0, FailKind::Internal);
        assert_eq!(*f.log.borrow(), vec!["prepare"]);
    }

    #[test]
    fn a_failed_start_surfaces_its_kind() {
        let f = fake(false, true);
        assert_eq!(bring_up(&f, &mut |_| {}).unwrap_err().0, FailKind::ComposeFailed);
    }

    #[test]
    fn the_docker_provider_prepares_and_stops_as_no_ops() {
        let db = Database { compose: "x.yml".into(), project: "jarvis".into(), env: vec![] };
        let p = DockerProvider { db_port: 1, database: &db };
        assert!(p.prepare(&mut |_| panic!("prepare must not report")).is_ok());
        p.stop();
    }
}
