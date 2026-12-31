//! Follow a verified checkout after a move without guessing from names,
//! scanning the user's disk or redirecting installations to another clone.
use super::*;
use rusqlite::{params, Connection, TransactionBehavior};
use std::os::unix::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawFd,
};

#[cfg(test)]
#[path = "relocation_tests.rs"]
mod tests;

// The device number is only a lookup hint. Both the volume UUID and the saved
// Git directory identity must match before we use the path returned by Darwin.
fn locate(old: &Path, identity: &str) -> Option<PathBuf> {
    let inode = identity
        .strip_prefix("volume:")?
        .rsplit_once(':')?
        .1
        .parse::<u64>()
        .ok()?;
    let dev = old
        .ancestors()
        .skip(1)
        .find_map(|p| fs::metadata(p).ok())?
        .dev();
    let directory = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(format!("/.vol/{dev}/{inode}"))
        .ok()?;
    let mut bytes = [0u8; libc::PATH_MAX as usize];
    // SAFETY: F_GETPATH writes at most PATH_MAX bytes to this writable buffer.
    // The directory descriptor stays open through the call.
    if unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_GETPATH, bytes.as_mut_ptr()) } == -1 {
        return None;
    }
    let end = bytes.iter().position(|b| *b == 0)?;
    let target = Path::new(std::ffi::OsStr::from_bytes(&bytes[..end]));
    if !target.is_absolute()
        || target == old
        || target
            .ancestors()
            .take_while(|parent| !old.starts_with(parent))
            .any(|part| {
                part.file_name()
                    .is_some_and(|name| name.as_bytes().starts_with(b"."))
            })
    {
        return None;
    }
    let canonical = selectable_root(target.to_str()?).ok()?;
    (canonical == target && indexer::folder_identity_matches(target, identity).ok()?)
        .then_some(canonical)
}

fn missing(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

fn candidate(source: &Value) -> Option<PathBuf> {
    if !is_active_source(source)
        || !source["verifiedRepositoryCheckout"]["gitIdentity"].is_string()
        || !(source["repositoryIdentity"] == true || source["repository"]["id"].is_string())
    {
        return None;
    }
    let old = Path::new(source["path"].as_str()?);
    if !old.is_absolute() || !missing(old) {
        return None;
    }
    let target = locate(old, source["folderIdentity"].as_str()?)?;
    let mut proposed = source.clone();
    proposed["path"] = json!(target);
    // A private checkout need not expose a remote key or clone URL in the
    // project. Require the actual saved proof even in that case.
    (verified_repository_checkout(&proposed, &target, &remote_keys(&target)) == Some(true)
        && checked_root(&proposed).is_ok())
    .then_some(target)
}

// A rename carries missing mirrors too. Never follow an existing link or
// transfer a guard to a replacement outside the verified directory.
fn destination(old: &Path, new: &Path, path: &Path) -> Option<PathBuf> {
    let relative = path.strip_prefix(old).ok()?;
    let mut target = new.to_owned();
    let mut components = relative.components().peekable();
    while let Some(component) = components.next() {
        let std::path::Component::Normal(name) = component else {
            return None;
        };
        target.push(name);
        match fs::symlink_metadata(&target) {
            Ok(m) if m.is_dir() || (components.peek().is_none() && m.is_file()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return None,
        }
    }
    (target != new).then_some(target)
}

// "Keep local" can precede the first accepted revision. For those decisions
// only, use the resource to establish scope when the binding has no base.
fn rebase_bindings(
    db: &Connection,
    project: &str,
    source: &str,
    old: &Path,
    new: &Path,
) -> Result<bool> {
    let rows = db::rows(
        db,
        "SELECT json_object('id',b.id,'binding',json(b.value)) FROM bindings b
         WHERE b.project=?1 AND (json_extract(b.value,'$.base.sourceId')=?2 OR
          (json_extract(b.value,'$.base.sourceId') IS NULL
           AND json_type(b.value,'$.keptLocalSkill.guards')='object'
           AND EXISTS (SELECT 1 FROM resources r WHERE r.id=b.id AND r.project=b.project
            AND json_extract(r.value,'$.kind')='skill' AND json_extract(r.value,'$.sourceId')=?2)))",
        &[&project, &source],
    )?;
    for mut row in rows {
        let id = row["id"].as_str().ok_or("Missing binding")?.to_owned();
        let binding = &mut row["binding"];
        let Some(paths) = binding.get_mut("paths").and_then(Value::as_array_mut) else {
            continue;
        };
        let mut changes = Vec::new();
        for path in paths {
            let Some(raw) = path.as_str() else {
                return Ok(false);
            };
            if Path::new(raw).starts_with(old) {
                let Some(target) = destination(old, new, Path::new(raw)) else {
                    return Ok(false);
                };
                changes.push((raw.to_owned(), target.to_string_lossy().into_owned()));
                *path = json!(target);
            }
        }
        if changes.is_empty() {
            continue;
        }
        if let Some(guards) = binding
            .pointer_mut("/keptLocalSkill/guards")
            .and_then(Value::as_object_mut)
        {
            for (from, to) in changes {
                if let Some(hash) = guards.remove(&from) {
                    if guards.insert(to, hash).is_some() {
                        return Ok(false);
                    }
                }
            }
        }
        db::upsert(db, "bindings", &id, project, binding)?;
    }
    Ok(true)
}

// Old transcripts still mention the original path. Preserve those lookup
// keys for provenance, but allow revocation to act only on the live receipt.
fn rebase_handoffs(
    db: &Connection,
    project: &str,
    source: &str,
    old: &Path,
    new: &Path,
) -> Result<bool> {
    let rows = db::rows(
        db,
        "SELECT json_object('key',key,'receipt',json(value)) FROM meta
         WHERE (key GLOB 'handoff:*' AND instr(key,'handoff:'||?1||':')=1
                 AND json_extract(value,'$.resource.sourceId')=?2)
            OR (key GLOB 'sessionForkHandoff:*' AND json_extract(value,'$.projectId')=?1
                 AND json_extract(value,'$.sourceId')=?2)",
        &[&project, &source],
    )?;
    let folder = old.join(".orka/handoffs");
    for row in rows {
        let key = row["key"].as_str().ok_or("Missing handoff key")?;
        let receipt = &row["receipt"];
        if receipt["historicalPath"] == true {
            continue;
        }
        let Some(raw) = receipt["path"].as_str() else {
            return Ok(false);
        };
        let path = Path::new(raw);
        if !path.starts_with(old) {
            continue;
        }
        if path.parent() != Some(folder.as_path()) {
            return Ok(false);
        }
        let Some(target) = destination(old, new, path) else {
            return Ok(false);
        };
        if !missing(&target) && !fs::symlink_metadata(&target).is_ok_and(|m| m.is_file()) {
            return Ok(false);
        }
        let prefix = if key.starts_with("handoff:") {
            let Some(id) = receipt["resource"]["resourceId"].as_str() else {
                return Ok(false);
            };
            format!("handoff:{project}:{id}:")
        } else {
            "sessionForkHandoff:".to_owned()
        };
        if key != format!("{prefix}{}", db::digest(raw.as_bytes())) {
            return Ok(false);
        }
        let next_key = format!("{prefix}{}", db::digest(target.as_os_str().as_bytes()));
        let mut moved = receipt.clone();
        moved["path"] = json!(target);
        let mut existing = db::get(db, &next_key)?;
        if let Some(fields) = existing.as_object_mut() {
            fields.remove("historicalPath");
        }
        if !existing.is_null() && existing != moved {
            return Ok(false);
        }
        db::set(db, &next_key, &moved)?;
        let mut history = receipt.clone();
        history["historicalPath"] = json!(true);
        db::set(db, key, &history)?;
    }
    Ok(true)
}

fn recover(db: &mut Connection, project: &str, source: &Value, target: &Path) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let sid = source["id"].as_str().ok_or("Missing source")?;
    let Some(mut current) = db::rows(
        &tx,
        &format!(
            "SELECT value FROM projects WHERE id=? AND {}",
            projects::ACTIVE
        ),
        &[&project],
    )?
    .pop() else {
        return Ok(());
    };
    // Never move a checkout midway through a filesystem transaction.
    let installing: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM resources r JOIN meta m ON m.key='installation:'||r.id
          WHERE r.project=? AND json_extract(r.value,'$.sourceId')=? AND m.value<>'null')",
            params![project, sid],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if installing || check_checkout_location(&tx, project, Some(sid), target).is_err() {
        return Ok(());
    }
    let Some(saved) = current["sources"]
        .as_array_mut()
        .and_then(|items| items.iter_mut().find(|s| **s == *source))
    else {
        return Ok(());
    };
    let old = Path::new(source["path"].as_str().ok_or("Missing old path")?);
    if candidate(source).as_deref() != Some(target) {
        return Ok(());
    }
    // A stale or unsafe record pauses this source. Drop the transaction
    // before continuing with other independently verified checkouts.
    if !rebase_bindings(&tx, project, sid, old, target)?
        || !rebase_handoffs(&tx, project, sid, old, target)?
        || candidate(source).as_deref() != Some(target)
    {
        return Ok(());
    }
    saved["path"] = json!(target);
    db::upsert(&tx, "projects", project, project, &current)?;
    diagnostics::retire(&tx, project, Some(sid), true)?;
    sync::clear_reconciliation(&tx, project)?;
    tx.commit().map_err(|e| e.to_string())?;
    crate::onboarding::discovery::invalidate_cache();
    Ok(())
}

/// Only full desktop refreshes, under the workspace lock. Unverified moves
/// remain paused for normal source recovery.
pub(crate) fn reconcile(db: &mut Connection) -> Result<()> {
    for project in db::rows(
        db,
        &format!("SELECT value FROM projects WHERE {}", projects::ACTIVE),
        &[],
    )? {
        let id = project["id"].as_str().ok_or("Missing project")?;
        for source in project["sources"].as_array().into_iter().flatten() {
            if let Some(target) = candidate(source) {
                recover(db, id, source, &target)?;
            }
        }
    }
    Ok(())
}
