//! Opted-in assignments get detached checkouts keyed to the account and work.
//! A continuation can use only its existing checkout. Never reset a user's
//! branch, copy unpublished edits, or treat a missing checkout as a clean one.
use super::*;
use crate::onboarding::discovery::{primary_common_dir, registered_worktree};
use assignment::Assignment;
use cloud::git;

pub(super) const CHANGED: &str =
    "Could not verify the isolated checkout. Check the original Git folder and saved worktree.";
pub(super) const DIRTY: &str = "Waiting for a clean Git checkout with no uncommitted changes.";

fn valid_revision(revision: &str) -> bool {
    matches!(revision.len(), 40 | 64) && revision.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn head(grant: &Grant) -> Result<String> {
    let output = git(grant, &["rev-parse", "--verify", "HEAD"]).await?;
    let oid = std::str::from_utf8(&output.stdout)
        .map_err(|_| CHANGED)?
        .trim();
    if !output.status.success() || !valid_revision(oid) {
        return Err(CHANGED.into());
    }
    Ok(oid.into())
}

fn common(folder: &Folder) -> Result<PathBuf> {
    primary_common_dir(&folder.root)
        .or_else(|| registered_worktree(&folder.root).map(|(_, common)| common))
        .ok_or(CHANGED.into())
}

async fn clean_revision(grant: &Grant) -> Result<String> {
    common(&grant.folder)?;
    // Filters may execute project-defined commands during checkout or status.
    if git(grant, &["config", "--get-regexp", r"^filter\."])
        .await?
        .status
        .code()
        != Some(1)
    {
        return Err(CHANGED.into());
    }
    let revision = head(grant).await?;
    let status = git(
        grant,
        &[
            "status",
            "--porcelain",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    if !status.status.success() {
        return Err(CHANGED.into());
    }
    if !status.stdout.is_empty() {
        return Err(DIRTY.into());
    }
    Ok(revision)
}

pub(super) async fn poll(grant: &Grant, dispatch: bool) -> Result<Value> {
    let mut request = json!({"action":"pollExecutor"});
    if dispatch && !grant.cloud() {
        request["dispatchVersion"] = json!(1);
    }
    if grant.allow_worktree {
        if !dispatch || grant.cloud() {
            return Err(UNAVAILABLE.into());
        }
        // Existing work may itself have changed the source checkout.
        // Keep those continuations and coordinated reviews reachable.
        let revision = match clean_revision(grant).await {
            Ok(revision) => revision,
            Err(error) if error == DIRTY => {
                request["continuationsOnly"] = json!(true);
                head(grant).await?
            }
            Err(error) => return Err(error),
        };
        request["baseRevision"] = json!(revision);
        request["supportsWorktree"] = json!(true);
        if grant.secondary {
            request["isolatedOnly"] = json!(true);
        }
    } else if grant.secondary {
        return Err(STALE.into());
    }
    Ok(request)
}

fn checkout_path(grant: &Grant, work: &Assignment) -> Result<PathBuf> {
    let root = db::base_root()?.canonicalize().map_err(|_| CHANGED)?;
    if root.starts_with(&grant.folder.root) {
        return Err(CHANGED.into());
    }
    let mut dir = root;
    for name in ["inbox-worktrees", &grant.profile] {
        dir.push(name);
        if !dir.exists() {
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            if let Err(e) = builder.create(&dir) {
                if e.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(CHANGED.into());
                }
            }
        }
        if !dir.is_dir() || dir.canonicalize().map_err(|_| CHANGED)? != dir {
            return Err(CHANGED.into());
        }
    }
    Ok(dir.join(work.work_id.to_string()))
}

fn metadata(grant: &Grant, checkout: &Folder, work: &Assignment) -> Value {
    json!({"source":grant.folder, "project":work.project_id, "checkout":checkout, "baseRevision":work.base_revision})
}

pub(super) async fn verify(grant: &Grant, checkout: &Grant, work: &Assignment) -> Result<()> {
    if !work.isolated {
        return Ok(());
    }
    let path = &checkout.folder.root;
    if !grant.allow_worktree
        || path.canonicalize().map_err(|_| CHANGED)? != *path
        || !indexer::folder_identity_matches(path, &checkout.folder.identity)?
        || registered_worktree(path).ok_or(CHANGED)?.1 != common(&grant.folder)?
        || head(checkout).await? != work.base_revision.as_deref().ok_or(CHANGED)?
        || git(checkout, &["symbolic-ref", "-q", "HEAD"])
            .await?
            .status
            .code()
            != Some(1)
    {
        return Err(CHANGED.into());
    }
    Ok(())
}

pub(super) async fn prepare(scope: &Scope, grant: &Grant, work: &Assignment) -> Result<Grant> {
    if !work.isolated {
        if grant.secondary {
            return Err(CHANGED.into());
        }
        if grant.allow_worktree && !work.coordinated && work.session_id.is_none() {
            clean_revision(grant).await?;
        }
        return Ok(grant.clone());
    }
    let revision = work
        .base_revision
        .as_deref()
        .filter(|s| valid_revision(s))
        .ok_or(CHANGED)?;
    if !grant.allow_worktree || work.dispatch_version != 1 || grant.cloud() {
        return Err(CHANGED.into());
    }
    let _reservation = assignment::reserve(&grant.folder, Operation::Investigate)?;
    let key = format!("inbox-worktree:{}", work.work_id);
    let saved = db::get(&grant.check(scope)?, &key)?;
    let path = checkout_path(grant, work)?;
    if saved.is_null() {
        if path.exists() || work.session_id.is_some() || !work.snapshot.is_empty() {
            return Err(CHANGED.into());
        }
        if clean_revision(grant).await? != revision {
            return Err(CHANGED.into());
        }
        let added = git(
            grant,
            &[
                "worktree",
                "add",
                "--detach",
                path.to_str().ok_or(CHANGED)?,
                revision,
            ],
        )
        .await?;
        if !added.status.success() {
            return Err(CHANGED.into());
        }
    }
    let mut checkout = grant.clone();
    checkout.folder = Folder {
        identity: indexer::folder_identity(&path)?,
        root: path,
    };
    let record = metadata(grant, &checkout.folder, work);
    if !saved.is_null() && saved != record {
        return Err(CHANGED.into());
    }
    verify(grant, &checkout, work).await?;
    if saved.is_null() {
        if clean_revision(&checkout).await? != revision {
            return Err(CHANGED.into());
        }
        db::set(&grant.check(scope)?, &key, &record)?;
    }
    Ok(checkout)
}
