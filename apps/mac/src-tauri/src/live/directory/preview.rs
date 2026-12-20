//! The Library builds complete manifests under the workspace lock. Live only
//! needs the identities and titles of active writers that have no catalog row.
use super::*;
use crate::{history, indexer, scan_cache::FileStamp, worktrees};
use std::path::Path;
use walkdir::WalkDir;

pub(super) fn find(
    scope: &Scope,
    db: &Connection,
    project: &Value,
    missing: &Sessions,
) -> Previews {
    let mut entries = HashMap::new();
    let mut deferred = Vec::new();
    let mut add = |tool: &str, id: &str, home: &Path, path: &Path| {
        if let Ok((entry, checkout)) = preview(db, project, tool, id, home, path) {
            let key = (tool.to_owned(), id.to_owned());
            if checkout.pin(db, tool, id).is_err() {
                deferred.push((key.clone(), checkout));
            }
            entries.insert(key, entry);
        }
    };
    if missing.iter().any(|(tool, _)| tool == "codex") {
        if let Ok(home) = native::codex_home() {
            let index = history::CodexSegmentIndex::new(&home);
            for (_, id) in missing.iter().filter(|(tool, _)| tool == "codex") {
                let Ok(paths) = index.candidate_paths(id) else {
                    continue;
                };
                let Some(path) = paths.first() else { continue };
                if let Ok(current) = index.current_path(path, id) {
                    add("codex", id, &home, &current);
                }
            }
        }
    }
    let mut wanted: HashMap<_, Option<PathBuf>> = missing
        .iter()
        .filter(|(tool, _)| tool == "claude")
        .map(|(_, id)| (id.as_str(), None))
        .collect();
    if !wanted.is_empty() {
        if let Ok(home) = native::claude_home() {
            let root = home.join("projects");
            for file in WalkDir::new(&root)
                .follow_root_links(false)
                .into_iter()
                .flatten()
            {
                if !file.file_type().is_file() {
                    continue;
                }
                let Some(("claude", id)) = transcript_id(file.path()) else {
                    continue;
                };
                if let Some(slot) = wanted.get_mut(id) {
                    if slot.is_some() {
                        // A duplicate identity cannot name a unique conversation.
                        wanted.remove(id);
                    } else {
                        *slot = Some(file.into_path());
                    }
                }
            }
            for (id, path) in wanted {
                if let Some(path) = path {
                    add("claude", id, &root, &path);
                }
            }
        }
    }
    // Discovery uses a zero busy timeout. If sync owns the writer, save the
    // observed checkout on a separate connection without resolving its path
    // again. A different worktree may have taken that path by then.
    if !deferred.is_empty() {
        let scope = scope.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = save_assignments(&scope, &deferred) {
                eprintln!("Cannot save Live worktree assignments: {error}");
            }
        });
    }
    entries
}

fn save_assignments(
    scope: &Scope,
    pending: &[(SessionKey, worktrees::SessionCheckout)],
) -> Result<()> {
    loop {
        // Recheck the account and project after each busy timeout.
        let (mut db, _) = scope.open()?;
        let writer = match db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate) {
            Ok(writer) => writer,
            Err(e) if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy) => continue,
            Err(e) => return Err(e.to_string()),
        };
        for ((tool, id), checkout) in pending {
            checkout.pin(&writer, tool, id)?;
        }
        return writer.commit().map_err(|e| e.to_string());
    }
}

// Newly discovered files and appends to a partial first record must have
// the same attribution limits, including the fallback for large headers.
pub(super) fn records(tool: &str, path: &Path) -> Result<Vec<Value>> {
    let stamp = FileStamp::of(path).ok_or("Session unavailable.")?;
    let records = if path.extension().is_some_and(|s| s == "zst") {
        native::complete_records(&history::read_session(path)?)?
    } else {
        if stamp.length > history::MAX_FILE {
            return Err(history::SESSION_SIZE_ERROR.into());
        }
        let records = local_resources::oversized_transcript_prefix(path, &stamp, tool)?.1;
        // A single large metadata record can span the whole discovery prefix.
        if tool == "codex" && records.is_empty() && stamp.length > history::MAX_ATTRIBUTION_PREFIX {
            native::complete_records(history::first_line(path)?.as_bytes())?
        } else {
            records
        }
    };
    if FileStamp::of(path).as_ref() != Some(&stamp) {
        return Err("Session changed during discovery.".into());
    }
    Ok(records)
}

fn preview(
    db: &Connection,
    project: &Value,
    tool: &str,
    id: &str,
    home: &Path,
    path: &Path,
) -> Result<(Value, worktrees::SessionCheckout)> {
    if tool == "codex" {
        let (root, file) = local_resources::codex_home_location(home, path)?;
        crate::resource_commands::canonical_path(&root, &file)?;
    } else {
        crate::resource_commands::canonical_path(home, path)?;
    }
    let records = records(tool, path)?;
    let (actual, cwd, title) = native::session_info(tool, &records)?;
    if actual != id || tool == "codex" && !history::eligible_codex_session(db, id, &records)? {
        return Err("Session identity changed.".into());
    }
    let (mut source, checkout) =
        source(db, project, tool, id, &cwd)?.ok_or("Session belongs to another project.")?;
    sources::validate(&source)?;
    source["catalogOnly"] = json!(true);
    let logical = indexer::agent_session_logical(db, &source, tool, id, path)?;
    let resource = indexer::agent_session_id(db, &source, tool, id, &logical)?;
    let mut row = json!({
        "resourceId":resource, "projectId":project["id"], "kind":"session", "source":tool, "nativeSession":true,
        "logicalPath":logical,"title":title,"deleted":false,
        "contextSources":native::session_sources(db, field(project,"id")?, id)?
    });
    sources::scope(&source, &mut row);
    let updated = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(chrono::DateTime::<chrono::Utc>::from)
        .map_err(|e| e.to_string())?;
    Ok((
        json!({"resource":row,"livePreview":true,"nativeId":id,"paths":[path],
            "nativeParentId":crate::session_forks::native_parent(tool,id,&records),
            "path":source["path"],"folderIdentity":source["folderIdentity"],"updatedAt":updated}),
        checkout,
    ))
}

pub(super) fn source(
    db: &Connection,
    project: &Value,
    tool: &str,
    id: &str,
    cwd: &Path,
) -> Result<Option<(Value, worktrees::SessionCheckout)>> {
    let home = worktrees::home()?;
    for source in sources::views(project) {
        let Some(root) = source["path"].as_str() else {
            continue;
        };
        let all = worktrees::session_sources(db, &source)?;
        let route =
            worktrees::SessionScope::new(db, &source, Path::new(root), &all, &home)?.read_only();
        if let Some(checkout) = route.for_session(tool, id, cwd)? {
            return Ok(Some((source, checkout)));
        }
    }
    Ok(None)
}
