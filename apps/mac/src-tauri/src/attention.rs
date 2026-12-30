use crate::{
    db::{self, Result},
    governance, indexer, packages, sources, sync,
};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(crate) fn blocked(db: &Connection, project: &str, id: &str, binding: &Value) -> Result<bool> {
    let queued: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox WHERE project=?1 AND (json_extract(value,'$.resource.resourceId')=?2 OR json_extract(value,'$.resourceId')=?2)) OR EXISTS(SELECT 1 FROM conflicts WHERE project=?1 AND json_extract(value,'$.resourceId')=?2) OR EXISTS(SELECT 1 FROM drafts WHERE project=?1 AND json_extract(value,'$.status')='proposed' AND (json_extract(value,'$.resource.resourceId')=?2 OR json_extract(value,'$.submission.resource.resourceId')=?2))",
        params![project, id],
        |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    let pending = db::get(db, &format!("requests:{project}"))?
        .as_array()
        .is_some_and(|requests| {
            requests
                .iter()
                .any(|request| request["resourceId"] == id && request["status"] == "pending")
        });
    Ok(queued
        || pending
        || binding["needsCopy"] == true
        || binding["mirrorReview"] == true
        || !db::get(db, &format!("installation:{id}"))?.is_null())
}

fn paths(project: &Value, resource: &Value) -> Result<Vec<PathBuf>> {
    let root = Path::new(project["path"].as_str().ok_or("Connect a folder")?);
    let logical = resource["logicalPath"]
        .as_str()
        .ok_or("Missing resource path")?;
    if resource["kind"] == "skill" {
        let name = packages::safe_relative(logical)?;
        if name.components().count() != 1 {
            return Err("Skill must have a single folder name".into());
        }
        Ok(vec![
            root.join(".agents/skills").join(&name),
            root.join(".claude/skills").join(&name),
        ])
    } else {
        Ok(vec![root.join(packages::safe_relative(
            logical
                .strip_prefix("instructions/")
                .ok_or("Not an instruction resource")?,
        )?)])
    }
}

pub(crate) fn matching_paths(
    project: &Value,
    resource: &Value,
    binding: &Value,
) -> Result<Option<Value>> {
    sources::validate(project)?;
    let root = Path::new(project["path"].as_str().ok_or("Connect a folder")?);
    let global = if resource["kind"] == "skill" {
        crate::shared_skills::selected(binding, resource)?
    } else {
        None
    };
    let paths = match &global {
        Some(path) => vec![path.clone()],
        None => paths(project, resource)?,
    };
    if binding["paths"].as_array().is_some_and(|existing| {
        existing.iter().any(|value| {
            value.as_str().is_none_or(|raw| {
                let path = Path::new(raw);
                !paths.iter().any(|expected| {
                    path == expected
                        || path.canonicalize().is_ok_and(|path| {
                            expected
                                .canonicalize()
                                .is_ok_and(|expected| path == expected)
                        })
                })
            })
        })
    }) {
        return Ok(None);
    }
    for path in &paths {
        let parent = path.parent().ok_or("Missing parent")?;
        if !parent.is_dir() {
            return Ok(None);
        }
        if global.is_none() {
            packages::check_existing_directory(root, parent)?;
        }
        if !path.try_exists().map_err(|error| error.to_string())? {
            return Ok(None);
        }
    }
    let candidate = json!({"paths":paths,"base":resource});
    let guards = sync::live_hash(
        &candidate,
        resource["kind"].as_str().ok_or("Missing kind")?,
        root,
    )?;
    let accepted = indexer::local_manifest_hash(
        resource["kind"].as_str().unwrap_or_default(),
        &resource["files"],
    );
    Ok(
        (!guards.is_empty() && guards.iter().all(|hash| hash == &accepted))
            .then(|| json!({"paths":paths,"guards":guards})),
    )
}

pub fn matching_instruction(
    db: &Connection,
    project: &Value,
    resource: &Value,
    binding: &Value,
) -> Result<Option<Value>> {
    if crate::memory_context::temporary_instruction(project, resource)
        || crate::memory_context::held_instruction(db, project, resource)?
    {
        // Settle only the installation prompt. Leave the reviewed revision,
        // local drafts and frozen uploads intact.
        return Ok(matches!(
            binding["installationState"].as_str(),
            Some("review_pending" | "update_available" | "locally_modified")
        )
        .then(|| {
            let mut next = binding.clone();
            next["installationState"] = json!("excluded");
            next
        }));
    }
    if project["governed"] != true
        || resource["kind"] != "memory"
        || !governance::protected(resource)
        || resource["deleted"] == true
        || resource["revision"].as_u64().unwrap_or(0) == 0
        || binding["reviewedRevision"] == resource["revision"]
        || resource["access"]["mode"] == "hidden"
    {
        return Ok(None);
    }
    let id = resource["resourceId"].as_str().ok_or("Missing resource")?;
    let project_id = project["id"].as_str().ok_or("Missing project")?;
    if blocked(db, project_id, id, binding)? {
        return Ok(None);
    }
    let Some(matching) = matching_paths(project, resource, binding)? else {
        return Ok(None);
    };
    Ok(Some(matching_binding(resource, binding, matching)))
}

fn matching_binding(resource: &Value, binding: &Value, matching: Value) -> Value {
    let mut next = binding.clone();
    if next["base"].is_object() && next["base"] != *resource {
        next["previous"] = next["base"].clone();
    }
    next["base"] = resource.clone();
    next["paths"] = matching["paths"].clone();
    next["guards"] = matching["guards"].clone();
    next["reviewedRevision"] = resource["revision"].clone();
    next["availableRevision"] = resource["revision"].clone();
    next["installationState"] = json!("current");
    next["lastSeenHash"] = json!(indexer::manifest_hash(&resource["files"]));
    next["writeGuard"] = next["lastSeenHash"].clone();
    next
}

/// A previous service refused some updates referencing an older version of
/// the same skill. A fresh pull can prove the installation is already current.
/// Never publish, install or approve scripts to retire those refusals.
pub(crate) fn recover_skills(db: &Connection, project: &Value) -> Result<()> {
    use crate::{
        context_sharing::{CONTEXT_CYCLE, SELF_REFERENCE},
        skill_reconciliation,
    };
    if project["governed"] != true || !crate::projects::sharing_allowed(project, "skill") {
        return Ok(());
    }
    let project_id = project["id"].as_str().ok_or("Missing project")?;
    let ids = db::rows(
        db,
        "SELECT DISTINCT json_quote(json_extract(value,'$.resource.resourceId')) FROM outbox
         WHERE project=? AND path=? AND error IN (?,?) AND json_extract(value,'$.resource.kind')='skill'",
        &[&project_id, &crate::global_skills::IMPORT_PATH, &CONTEXT_CYCLE, &SELF_REFERENCE],
    )?;
    if ids.is_empty() || !crate::projects::is_active(db, project_id)? {
        return Ok(());
    }
    for key in ids {
        let Some(id) = key.as_str() else { continue };
        let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
        let Some(shared) = db::rows(
            &tx,
            "SELECT value FROM resources WHERE project=? AND id=?",
            &[&project_id, &id],
        )?
        .pop() else {
            continue;
        };
        if shared["resourceId"] != id || !crate::shared_skills::move_candidate(project, &shared) {
            continue;
        }
        let Some(source) = sources::for_resource(project, &shared) else {
            continue;
        };
        let binding = indexer::binding(&tx, id)?;
        if source["firstSyncWaiting"] == true
            || !source["mergedIntoSourceId"].is_null()
            || binding["globalSkillReadOnly"] == true
            || (binding["base"].is_object()
                && (binding["base"]["resourceId"] != id
                    || binding["base"]["sourceId"] != shared["sourceId"]))
            || !binding["keptLocalSkill"].is_null()
            || !binding["pendingSkillScripts"].is_null()
            || !orka_sync::skill_scripts::resource_manifest(&shared).is_empty()
        {
            continue;
        }
        let Ok(Some(matching)) = matching_paths(&source, &shared, &binding) else {
            continue;
        };
        // Ignore only the exact rejections just archived. An active upload,
        // a proposal or any other blocker rolls back the whole skill.
        if !skill_reconciliation::archive_rejections(&tx, &shared)?
            || blocked(&tx, project_id, id, &binding)?
        {
            continue;
        }
        let mut next = matching_binding(&shared, &binding, matching);
        next["skillReviewFingerprint"] = Value::Null;
        db::upsert(&tx, "bindings", id, project_id, &next)?;
        skill_reconciliation::clear_review_errors(&tx, &source, &shared)?;
        tx.execute(
            "DELETE FROM errors WHERE source=? AND error=?",
            params![id, sync::INCOMING_STAGED],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn reconcile_project(db: &Connection, project: &Value, apply: bool) -> Result<Value> {
    let project_id = project["id"].as_str().ok_or("Missing project")?;
    let mut instructions = 0;
    let mut archived = 0;
    let mut preserved = 0;
    let mut updates = Vec::new();
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Deferred)
        .map_err(|error| error.to_string())?;
    let has_local_drafts: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM drafts WHERE project=? AND json_extract(value,'$.status')='local')",
            [project_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let any_governed = sources::views(project)
        .iter()
        .any(|source| source["governed"] == true);
    if !has_local_drafts && !any_governed {
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(
            json!({"projectId":project_id,"applied":apply,"instructionsReconciled":0,"draftsArchived":0,"draftsPreserved":0}),
        );
    }
    for resource in db::rows(
        &tx,
        "SELECT value FROM resources WHERE project=? AND (json_extract(value,'$.kind')='skill' OR (json_extract(value,'$.kind')='memory' AND json_extract(value,'$.logicalPath') LIKE 'instructions/%'))",
        &[&project_id],
    )? {
        let Some(source) = sources::for_resource(project, &resource) else {
            continue;
        };
        let id = resource["resourceId"].as_str().ok_or("Missing resource")?;
        let mut binding = indexer::binding(&tx, id)?;
        if let Ok(Some(next)) = matching_instruction(&tx, &source, &resource, &binding) {
            instructions += 1;
            if apply {
                updates.push(("bindings", id.to_owned(), next.clone()));
                binding = next;
            }
        }
        if !has_local_drafts {
            continue;
        }
        let drafts = db::rows(
            &tx,
            "SELECT value FROM drafts WHERE project=? AND json_extract(value,'$.resource.resourceId')=? AND json_extract(value,'$.status')='local'",
            &[&project_id, &id],
        )?;
        if drafts.is_empty() {
            continue;
        }
        let eligible = resource["kind"] == "skill"
            && crate::projects::sharing_allowed(&source, "skill")
            && resource["deleted"] != true
            && resource["revision"].as_u64().unwrap_or(0) > 0
            && binding["installationState"] == "current"
            && binding["base"]["resourceId"] == resource["resourceId"]
            && binding["base"]["sourceId"] == resource["sourceId"]
            && binding["base"]["revision"] == resource["revision"]
            && binding["base"]["files"] == resource["files"]
            && !blocked(&tx, project_id, id, &binding)?
            && matching_paths(&source, &resource, &binding)
                .ok()
                .flatten()
                .is_some();
        for mut draft in drafts {
            if !eligible
                || !draft["requestId"].is_null()
                || !draft["submission"].is_null()
                || draft["resource"]["sourceId"] != resource["sourceId"]
                || draft["resource"]["files"] == resource["files"]
            {
                preserved += 1;
                continue;
            }
            archived += 1;
            if apply {
                draft["status"] = json!("dismissed");
                draft["dismissalReason"] = json!("superseded");
                draft["supersededByRevision"] = resource["revision"].clone();
                draft["archivedAt"] = json!(db::now());
                updates.push((
                    "drafts",
                    draft["id"].as_str().ok_or("Missing draft")?.to_owned(),
                    draft,
                ));
            }
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    if !updates.is_empty() {
        let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        for (table, id, value) in updates {
            db::upsert(&tx, table, &id, project_id, &value)?;
        }
        tx.commit().map_err(|error| error.to_string())?;
    }
    Ok(
        json!({"projectId":project_id,"applied":apply,"instructionsReconciled":instructions,"draftsArchived":archived,"draftsPreserved":preserved}),
    )
}
