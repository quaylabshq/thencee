use crate::{
    db::{self, Result},
    native,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn refresh_key(project: &Value) -> Result<String> {
    let root = Path::new(project["path"].as_str().ok_or("Connect a folder")?);
    let project_id = project["id"].as_str().ok_or("Missing project")?;
    Ok(format!(
        "codex-skill-refresh:{project_id}:{}",
        db::digest(root.to_string_lossy().as_bytes())
    ))
}

pub fn queue(db: &Connection, project: &Value, changed: bool) -> Result<()> {
    let root = Path::new(project["path"].as_str().ok_or("Connect a folder")?);
    let project_id = project["id"].as_str().ok_or("Missing project")?;
    let key = refresh_key(project)?;
    if changed || db::get(db, &key)?.is_null() {
        db::set(
            db,
            &key,
            &json!({"projectId":project_id,"path":root,"pending":true,"requestId":uuid::Uuid::new_v4()}),
        )?;
    }
    Ok(())
}

#[cfg(test)]
pub fn refresh(db: &Connection) -> Result<()> {
    refresh_pending(db, &pending(db, None)?)
}

fn pending(db: &Connection, project: Option<&str>) -> Result<Vec<Value>> {
    db::rows(
        db,
        "SELECT json_set(value,'$.key',key) FROM meta WHERE key LIKE 'codex-skill-refresh:%'
         AND json_extract(value,'$.pending')=1
         AND json_extract(value,'$.projectId') NOT IN
             (SELECT id FROM projects WHERE json_extract(value,'$.hidden')=1)
         AND (?1 IS NULL OR json_extract(value,'$.projectId')=?1)",
        &[&project],
    )
}

fn refresh_pending(db: &Connection, pending: &[Value]) -> Result<()> {
    if pending.is_empty() || native::binary("codex").is_err() || !native::codex_home()?.is_dir() {
        return Ok(());
    }
    let paths: Vec<_> = pending.iter().map(|item| item["path"].clone()).collect();
    native::Rpc::connect()?
        .call_optional("skills/list", json!({"cwds":paths,"forceReload":true}))?;
    for item in pending {
        complete(
            db,
            item["key"].as_str().ok_or("Missing refresh key")?,
            item["requestId"].as_str(),
        )?;
    }
    Ok(())
}

// The watcher refreshes outside the project lock. An older reply must
// not clear a newer request for the same checkout, even across a restart.
fn complete(db: &Connection, key: &str, request: Option<&str>) -> Result<()> {
    db.execute(
        "UPDATE meta SET value=json_set(value,'$.pending',json('false'))
         WHERE key=?1 AND json_extract(value,'$.requestId') IS ?2",
        rusqlite::params![key, request],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[test]
fn disconnect_project_holds_pending_reader_refresh_until_reconnected() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
         CREATE TABLE projects(id TEXT PRIMARY KEY,value TEXT NOT NULL);
         INSERT INTO projects VALUES('disconnected','{\"hidden\":true}'),('other','{}');",
    )
    .unwrap();
    for id in ["disconnected", "other"] {
        queue(&db, &json!({"id":id,"path":id}), true).unwrap();
    }
    assert!(pending(&db, Some("disconnected")).unwrap().is_empty());
    let visible = pending(&db, None).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0]["projectId"], "other");
    db.execute("UPDATE projects SET value='{}' WHERE id='disconnected'", [])
        .unwrap();
    assert_eq!(pending(&db, Some("disconnected")).unwrap().len(), 1);
}

#[test]
fn late_reader_reply_preserves_a_newer_refresh() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
        .unwrap();
    let source = json!({"id":"project","path":"/fixture"});
    let key = refresh_key(&source).unwrap();
    queue(&db, &source, true).unwrap();
    let first = db::get(&db, &key).unwrap();
    queue(&db, &source, true).unwrap();
    let second = db::get(&db, &key).unwrap();
    complete(&db, &key, first["requestId"].as_str()).unwrap();
    assert_eq!(db::get(&db, &key).unwrap(), second);
    complete(&db, &key, second["requestId"].as_str()).unwrap();
    assert_eq!(db::get(&db, &key).unwrap()["pending"], false);
}

pub fn retry(db: &Connection) -> Result<()> {
    retry_scoped(db, None)
}

pub(crate) fn retry_project(db: &Connection, project: &str) -> Result<()> {
    retry_scoped(db, Some(project))
}

fn retry_scoped(db: &Connection, project: Option<&str>) -> Result<()> {
    let requests = pending(db, project)?;
    if requests.is_empty() {
        return Ok(());
    }
    let projects = requests
        .iter()
        .map(|item| item["projectId"].as_str().ok_or("Missing refresh project"))
        .collect::<std::result::Result<std::collections::BTreeSet<_>, _>>()?;
    let result = refresh_pending(db, &requests)
        .map_err(|error| format!("Codex skill refresh pending: {error}"));
    // The watcher and a sync can finish in either order. Only a remaining
    // request can have a failure, and only the last success clears one.
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    for id in projects {
        let pending: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key LIKE 'codex-skill-refresh:%'
             AND json_extract(value,'$.projectId')=?1 AND json_extract(value,'$.pending')=1)",
                [id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if pending == result.is_err() {
            crate::sync::record_result(&tx, &format!("{id}:codex-skills"), result.clone())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}
