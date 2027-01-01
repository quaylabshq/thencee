use super::*;
use assignment::Assignment;
use std::{process::Stdio, time::Duration};
use tokio::process::Command;

async fn git(grant: &Grant, args: &[&str]) -> Result<std::process::Output> {
    let mut cmd = Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/git"
    } else {
        "git"
    });
    cmd.current_dir(&grant.folder.root)
        .env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_NO_LAZY_FETCH", "1")
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
        ])
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| snapshot::CHANGED)?
        .map_err(|_| snapshot::CHANGED.into())
}

async fn check_head(grant: &Grant, revision: &str) -> Result<()> {
    let head = git(grant, &["rev-parse", "--verify", "HEAD"]).await?;
    if !head.status.success()
        || !head
            .stdout
            .trim_ascii()
            .eq_ignore_ascii_case(revision.as_bytes())
    {
        return Err(snapshot::CHANGED.into());
    }
    Ok(())
}

// Local work may name a draft or a branch. A full object ID pins the
// checkout even if two commits have exactly the same working-tree files.
pub(super) async fn check_local_revision(grant: &Grant, work: &Assignment) -> Result<()> {
    let Some(revision) = work.revision.as_deref().map(str::trim) else {
        return Ok(());
    };
    if matches!(revision.len(), 40 | 64) && revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        check_head(grant, revision).await?;
    }
    Ok(())
}
