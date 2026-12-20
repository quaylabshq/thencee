//! The Library builds complete manifests under the workspace lock. Live only
//! needs the identities and titles of active writers that have no catalog row.
use super::*;
use crate::{history, indexer, scan_cache::FileStamp, worktrees};
use std::path::Path;
use walkdir::WalkDir;

pub(super) fn find(db: &Connection, project: &Value, missing: &Sessions) -> Previews {
    let mut entries = HashMap::new();
    let mut add = |tool: &str, id: &str, home: &Path, path: &Path| {
        if let Ok(entry) = preview(db, project, tool, id, home, path) {
            entries.insert((tool.to_owned(), id.to_owned()), entry);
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
    entries
}

fn preview(
    db: &Connection,
    project: &Value,
    tool: &str,
    id: &str,
    home: &Path,
    path: &Path,
) -> Result<Value> {
    crate::resource_commands::canonical_path(home, path)?;
    let stamp = FileStamp::of(path).ok_or("Session unavailable.")?;
    let records = if path.extension().is_some_and(|s| s == "zst") {
        native::complete_records(&history::read_session(path)?)?
    } else {
        if stamp.length > history::MAX_FILE {
            return Err(history::SESSION_SIZE_ERROR.into());
        }
        local_resources::oversized_transcript_prefix(path, &stamp, tool)?.1
    };
    let (actual, cwd, title) = native::session_info(tool, &records)?;
    if actual != id || tool == "codex" && !history::eligible_codex_session(db, id, &records)? {
        return Err("Session identity changed.".into());
    }
    let mut source =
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
    Ok(
        json!({"resource":row,"livePreview":true,"nativeId":id,"paths":[path],
            "nativeParentId":crate::session_forks::native_parent(tool,id,&records),
            "path":source["path"],"folderIdentity":source["folderIdentity"],"updatedAt":updated}),
    )
}

pub(super) fn source(
    db: &Connection,
    project: &Value,
    tool: &str,
    id: &str,
    cwd: &Path,
) -> Result<Option<Value>> {
    let home = worktrees::home()?;
    for source in sources::views(project) {
        let Some(root) = source["path"].as_str() else {
            continue;
        };
        let all = worktrees::session_sources(db, &source)?;
        let route =
            worktrees::SessionScope::new(db, &source, Path::new(root), &all, &home)?.read_only();
        if route.for_session(tool, id, cwd)?.is_none() {
            continue;
        }
        return Ok(Some(source));
    }
    Ok(None)
}
