//! Folder failures belong to the checkout. A pull can cache many revisions
//! while that checkout is paused, but none of them failed individually.
use super::*;
use orka_sync::reconcile::Destination;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;

const FOLDER_ERRORS: [&str; 6] = [
    PIN_MISMATCH,
    SOURCE_UNAVAILABLE,
    indexer::FOLDER_CHANGED,
    indexer::FOLDER_UNAVAILABLE,
    NO_LINK_REMOTE,
    WRONG_LINK_REMOTE,
];

pub(crate) fn folder_error(error: &str) -> bool {
    FOLDER_ERRORS.contains(&error)
}

fn key(project: &str, source: Option<&str>) -> String {
    format!("{project}:source:{}", source.unwrap_or("default"))
}

// Scope cleanup to exact legacy folder diagnostics. Never touch conflicts,
// rejected uploads, installation journals or local-edit review markers.
pub(crate) fn retire(
    db: &Connection,
    project: &str,
    source: Option<&str>,
    clear_source: bool,
) -> Result<()> {
    let folder = key(project, source);
    let index = format!("{project}:memory-index:{}", source.unwrap_or("default"));
    db.execute(
        "DELETE FROM errors WHERE error IN (SELECT value FROM json_each(?1))
         AND ((?2 AND source=?3) OR source=?4 OR source IN
            (SELECT id FROM resources WHERE project=?5 AND json_extract(value,'$.sourceId') IS ?6))",
        params![json!(FOLDER_ERRORS).to_string(),clear_source,folder,index,project,source],
    ).map_err(|e|e.to_string())?;
    Ok(())
}

pub(crate) fn pause(
    db: &Connection,
    project: &str,
    source: Option<&str>,
    error: &str,
) -> Result<()> {
    db.execute(
        "INSERT INTO errors(source,error) VALUES(?1,?2) ON CONFLICT(source) DO UPDATE SET error=excluded.error
         WHERE errors.error<>excluded.error AND errors.error IN (SELECT value FROM json_each(?3))",
        params![key(project,source),error,json!(FOLDER_ERRORS).to_string()],
    ).map_err(|e|e.to_string())?;
    Ok(())
}

pub(crate) fn destinations(
    db: &Connection,
    project: &Value,
) -> Result<HashMap<Option<String>, Destination>> {
    let id = project["id"].as_str().ok_or("Missing project")?;
    let mut targets = HashMap::new();
    for source in registered_views(project) {
        let sid = source["sourceId"].as_str();
        let target = if source["firstSyncWaiting"] == true {
            Destination::Paused
        } else if !source["path"].is_string() {
            Destination::Library
        } else if let Err(error) = validate(&source) {
            pause(db, id, sid, &error)?;
            Destination::Paused
        } else {
            Destination::Ready
        };
        targets.insert(sid.map(str::to_owned), target);
    }
    Ok(targets)
}

/// One transaction per upgrade, including installations with no connected
/// folders that may never be scheduled again. No filesystem access on open.
pub(crate) fn migrate(db: &Connection) -> Result<()> {
    const DONE: &str = "sourceDiagnosticsV1";
    if db::get(db, DONE)? == true {
        return Ok(());
    }
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if db::get(&tx, DONE)? == true {
        return Ok(());
    }
    for project in db::rows(&tx, "SELECT value FROM projects", &[])? {
        let Some(id) = project["id"].as_str() else {
            continue;
        };
        for view in registered_views(&project) {
            let sid = view["sourceId"].as_str();
            let connected = view["path"].is_string();
            if connected {
                let index = format!("{id}:memory-index:{}", sid.unwrap_or("default"));
                let legacy = tx.query_row(
                    "SELECT error FROM errors WHERE error IN (SELECT value FROM json_each(?1)) AND
                        (source=?2 OR source IN (SELECT id FROM resources WHERE project=?3 AND json_extract(value,'$.sourceId') IS ?4))
                     ORDER BY source LIMIT 1",
                     params![json!(FOLDER_ERRORS).to_string(),index,id,sid],
                     |row| row.get::<_,String>(0)
                ).optional().map_err(|e|e.to_string())?;
                if let Some(error) = legacy {
                    pause(&tx, id, sid, &error)?;
                }
            }
            retire(&tx, id, sid, !connected)?;
        }
    }
    db::set(&tx, DONE, &json!(true))?;
    tx.commit().map_err(|e| e.to_string())
}
