use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

pub(crate) static SERIAL: Mutex<()> = Mutex::new(());

/// Holds the shared environment lock for the lifetime of the temporary home.
pub(crate) struct TestHome {
    home: tempfile::TempDir,
    _lock: MutexGuard<'static, ()>,
}

impl TestHome {
    pub(crate) fn new(home: tempfile::TempDir) -> Self {
        let lock = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("ORKA_TEST_HOME", home.path());
        std::env::set_var("CODEX_HOME", home.path().join(".codex"));
        std::env::set_var("CLAUDE_CONFIG_DIR", home.path().join(".claude"));
        Self { home, _lock: lock }
    }

    pub(crate) fn path(&self) -> &Path {
        self.home.path()
    }

    pub(crate) fn create_project(&self) -> PathBuf {
        let root = self.path().join("project");
        fs::create_dir(&root).unwrap();
        root.canonicalize().unwrap()
    }
}
