use super::*;
use rusqlite::OptionalExtension;

fn set_error(f: &Fixture, row: &str, project: &str, error: &str) {
    f.db.execute(
        "INSERT OR REPLACE INTO outbox VALUES(?,?,'/v2/sync/push','{}',?)",
        rusqlite::params![row, project, error],
    )
    .unwrap();
}

fn error(f: &Fixture, row: &str) -> Option<String> {
    f.db.query_row("SELECT error FROM outbox WHERE id=?", [row], |r| r.get(0))
        .optional()
        .unwrap()
        .flatten()
}

fn queue(f: &Fixture, project: &str) -> Option<(i64, String)> {
    f.db.query_row(
        "SELECT priority, reason FROM sync_queue WHERE project=?",
        [project],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .unwrap()
}

fn future() -> String {
    (chrono::Utc::now() + chrono::Duration::days(30)).to_rfc3339()
}

fn local_project() -> (Fixture, Value) {
    let mut f = Fixture::new();
    let origin = "https://workspace.example";
    let account = db::get(&f.db, "user").unwrap();
    db::set(&f.db, "config", &json!({"apiUrl":origin})).unwrap();
    db::profile(account.as_str().unwrap()).unwrap();
    f.db = db::open().unwrap();
    db::set(&f.db, "user", &account).unwrap();
    let id = f.project["id"].as_str().unwrap();
    db::upsert(&f.db, "projects", id, id, &f.project).unwrap();
    let scope = json!({"projectId":id,"accountId":account,"serviceOrigin":origin});
    (f, scope)
}

#[tokio::test]
async fn disconnect_project_preserves_local_work_across_catalog_refresh_and_reconnect() {
    use crate::sync_queue::{Priority, SyncQueue};
    let (f, scope) = local_project();
    let id = scope["projectId"].as_str().unwrap();
    let file = f.root.join("pending.md");
    fs::write(&file, "pending").unwrap();
    let project = json!({"id":id,"role":"member","name":"One","sharing":{"memory":true},
        "sources":[{"id":"first","path":f.root},{"id":"second","path":f.root.join("moved")}]});
    let other = json!({"id":"other","name":"Two","path":f.root.join("other")});
    db::upsert(&f.db, "projects", id, id, &project).unwrap();
    db::upsert(&f.db, "projects", "other", "other", &other).unwrap();
    let resource = json!({"projectId":id,"sourceId":"second","resourceId":"memory",
        "kind":"memory","files":[{"hash":db::blob(b"pending").unwrap()}]});
    let request = json!({"projectId":id,"id":"pending","resource":resource});
    db::upsert(&f.db, "resources", "memory", id, &resource).unwrap();
    db::upsert(
        &f.db,
        "bindings",
        "memory",
        id,
        &json!({"base":resource,"paths":[file]}),
    )
    .unwrap();
    f.db.execute(
        "INSERT INTO outbox VALUES('pending',?,'/v2/sync/push',?,'Retry later')",
        rusqlite::params![id, request.to_string()],
    )
    .unwrap();
    for source in [
        id.to_owned(),
        format!("{id}:source:second"),
        "memory".into(),
        "other:scan:file".into(),
    ] {
        f.db.execute("INSERT INTO errors VALUES(?,'Unavailable')", [source])
            .unwrap();
    }
    db::set(&f.db,"sync",&json!({"online":false,"error":"Retry later","reason":"service","projectId":id,"lastSync":"earlier"})).unwrap();
    SyncQueue::request_all(&f.db, Priority::User, "sync now").unwrap();
    crate::projects::project_command("disconnect".into(), scope.clone())
        .await
        .unwrap();
    assert_eq!(queue(&f, id), None);
    assert!(queue(&f, "other").is_some());
    let refreshed =
        json!({"id":id,"name":"One","role":"member","sources":[{"id":"first"},{"id":"second"}]});
    crate::projects::merge_catalog(&f.db, &json!([refreshed, other])).unwrap();
    crate::commands::retry_uploads(None).await.unwrap();
    assert_eq!(queue(&f, id), None);
    assert_eq!(error(&f, "pending").as_deref(), Some("Retry later"));
    assert!(crate::worktrees::active_sources(&f.db)
        .unwrap()
        .iter()
        .all(|source| source["id"] != id));
    let state = crate::commands::snapshot().unwrap();
    assert_eq!(state["sync"]["lastSync"], "earlier");
    assert!(state["sync"]["error"].is_null());
    assert_eq!(
        state["errors"],
        json!([{"source":"other:scan:file","error":"Unavailable"}])
    );
    assert_eq!(state["projects"].as_array().unwrap().len(), 1);
    assert_eq!(state["projects"][0]["id"], "other");
    assert_eq!(state["managedProjects"][0]["pendingChanges"], 1);
    for key in ["outbox", "resources", "bindings"] {
        assert_eq!(state[key], json!([]));
    }
    let menu = crate::menu_bar::snapshot(&f.db, false).unwrap();
    assert_eq!(menu["issues"], 1);
    assert_eq!(menu["pending"], 0);
    crate::projects::project_command("show".into(), scope.clone())
        .await
        .unwrap();
    assert_eq!(queue(&f, id), Some((2, "project".into())));
    let restored = crate::commands::snapshot().unwrap();
    assert_eq!(
        restored["projects"][0]["sources"][0]["path"],
        project["sources"][0]["path"]
    );
    assert_eq!(restored["projects"][0]["sharing"], project["sharing"]);
    assert_eq!(restored["bindings"][0]["base"], resource);
    assert_eq!(restored["outbox"][0]["id"], "pending");
    assert_eq!(f.outbox(), vec![request]);
    assert_eq!(fs::read(&file).unwrap(), b"pending");
    assert_eq!(
        db::blob_read(resource["files"][0]["hash"].as_str().unwrap()).unwrap(),
        b"pending"
    );
}

#[tokio::test]
async fn disconnect_project_survives_an_owner_restore_and_receipt_replay() {
    let (f, scope) = local_project();
    let id = scope["projectId"].as_str().unwrap();
    set_error(&f, "pending", id, "403: Project access denied");
    set_error(&f, "denied", id, "403: Source context is unavailable");
    crate::projects::project_command("disconnect".into(), scope.clone())
        .await
        .unwrap();
    let archived = json!([{"id":id,"name":"One","role":"owner","lifecycleRevision":1,"archivedAt":"2026-01-01T00:00:00Z"}]);
    crate::projects::merge_catalog(&f.db, &archived).unwrap();
    let receipt = json!({"lifecycleRevision":2,"archivedAt":null,"deletedAt":null});
    for _ in 0..2 {
        crate::projects::apply_restore_receipt(&f.db, id, &receipt).unwrap();
        assert!(!crate::projects::is_active(&f.db, id).unwrap());
        assert_eq!(queue(&f, id), None);
        assert_eq!(error(&f, "pending"), None);
        assert_eq!(
            error(&f, "denied").as_deref(),
            Some("403: Source context is unavailable")
        );
    }
    crate::projects::project_command("show".into(), scope.clone())
        .await
        .unwrap();
    crate::projects::active(&f.db, id).unwrap();
    assert!(queue(&f, id).is_some());
}

#[tokio::test]
async fn disconnect_project_rejects_stale_scope_and_rechecks_access_on_reconnect() {
    use crate::projects::project_command;
    let (f, scope) = local_project();
    let id = scope["projectId"].as_str().unwrap();
    for key in ["accountId", "serviceOrigin"] {
        let mut stale = scope.clone();
        stale[key] = json!("other");
        assert!(project_command("disconnect".into(), stale).await.is_err());
        crate::projects::active(&f.db, id).unwrap();
    }
    let offline = json!({"online":false,"error":"Unavailable","reason":"offline"});
    db::set(&f.db, "sync", &offline).unwrap();
    project_command("disconnect".into(), scope.clone())
        .await
        .unwrap();
    assert_eq!(db::get(&f.db, "sync").unwrap(), offline);
    crate::projects::merge_catalog(&f.db, &json!([{"id":id,"archivedAt":db::now()}])).unwrap();
    assert!(project_command("show".into(), scope.clone()).await.is_err());
    crate::projects::merge_catalog(&f.db, &json!([{"id":id}])).unwrap();
    assert!(!crate::projects::is_active(&f.db, id).unwrap());
    assert_eq!(queue(&f, id), None);
}

#[test]
fn leaving_the_deleted_or_archived_state_queues_a_local_sync() {
    for (lifecycle, restore) in [
        (
            json!({"deletedAt":"2026-01-01T00:00:00Z","purgeAfter":future()}),
            json!({"archivedAt":null,"deletedAt":null}),
        ),
        (
            json!({"archivedAt":"2026-01-01T00:00:00Z"}),
            json!({"archivedAt":null}),
        ),
    ] {
        let f = Fixture::new();
        let id = f.project["id"].as_str().unwrap().to_string();
        let mut inactive = json!({"id":id,"name":"test","role":"member","lifecycleRevision":1});
        for (key, value) in lifecycle.as_object().unwrap() {
            inactive[key.as_str()] = value.clone();
        }
        crate::projects::merge_catalog(&f.db, &json!([inactive])).unwrap();
        assert!(crate::projects::active(&f.db, &id).is_err());
        assert_eq!(queue(&f, &id), None);
        set_error(&f, "refused", &id, "403: Project access denied");
        for (key, reason) in [
            ("selected-refused", "403: Publishing requires permission"),
            (
                "selected-held",
                "403: project_archived: Restore this project",
            ),
        ] {
            f.db.execute(
                "INSERT INTO outbox VALUES(?,?,?,'{}',?)",
                rusqlite::params![key, id, crate::selective_sharing::QUEUE_PATH, reason],
            )
            .unwrap();
        }
        let mut active = json!({"id":id,"name":"test","role":"member","lifecycleRevision":2});
        for (key, value) in restore.as_object().unwrap() {
            active[key.as_str()] = value.clone();
        }
        crate::projects::merge_catalog(&f.db, &json!([active])).unwrap();
        crate::projects::active(&f.db, &id).unwrap();
        assert_eq!(error(&f, "refused"), None);
        assert_eq!(error(&f, "selected-held"), None);
        assert_eq!(
            error(&f, "selected-refused").as_deref(),
            Some("403: Publishing requires permission")
        );
        assert_eq!(queue(&f, &id), Some((1, "restore".to_string())));
    }
}

#[test]
fn a_second_merge_without_a_flip_does_not_queue_again() {
    let f = Fixture::new();
    let id = f.project["id"].as_str().unwrap().to_string();
    let deleted =
        json!([{"id":id,"name":"test","deletedAt":"2026-01-01T00:00:00Z","purgeAfter":future()}]);
    crate::projects::merge_catalog(&f.db, &deleted).unwrap();
    let restored = json!([{"id":id,"name":"test","role":"member","lifecycleRevision":2}]);
    crate::projects::merge_catalog(&f.db, &restored).unwrap();
    assert_eq!(queue(&f, &id), Some((1, "restore".to_string())));
    f.db.execute("DELETE FROM sync_queue", []).unwrap();
    crate::projects::merge_catalog(&f.db, &restored).unwrap();
    assert_eq!(queue(&f, &id), None);
}

#[test]
fn an_owner_restore_receipt_unblocks_held_uploads_after_the_legacy_sweep() {
    let f = Fixture::new();
    let id = f.project["id"].as_str().unwrap();
    let deleted = json!([{
        "id":id, "name":"test", "role":"owner", "lifecycleRevision":1,
        "deletedAt":"2026-01-01T00:00:00Z", "purgeAfter":future()
    }]);
    set_error(&f, "refused", id, "403: Project access denied");
    set_error(&f, "conflict", id, "409: Project changed");
    crate::projects::merge_catalog(&f.db, &deleted).unwrap();
    assert_eq!(db::get(&f.db, "legacyDeniedRetry").unwrap(), json!(true));
    assert_eq!(
        error(&f, "refused").as_deref(),
        Some("403: Project access denied")
    );
    assert_eq!(queue(&f, id), None);

    let receipt = json!({"lifecycleRevision":2,"archivedAt":null,"deletedAt":null});
    crate::projects::apply_restore_receipt(&f.db, id, &receipt).unwrap();

    crate::projects::active(&f.db, id).unwrap();
    assert_eq!(error(&f, "refused"), None);
    assert_eq!(
        error(&f, "conflict").as_deref(),
        Some("409: Project changed")
    );
    assert_eq!(queue(&f, id), Some((2, "restore".to_string())));

    set_error(&f, "refused", id, "403: Project access denied");
    crate::projects::apply_restore_receipt(&f.db, id, &receipt).unwrap();
    assert_eq!(
        error(&f, "refused").as_deref(),
        Some("403: Project access denied")
    );

    let mut deleted_again = deleted;
    deleted_again[0]["lifecycleRevision"] = json!(3);
    crate::projects::merge_catalog(&f.db, &deleted_again).unwrap();
    crate::projects::apply_restore_receipt(&f.db, id, &receipt).unwrap();
    assert!(crate::projects::active(&f.db, id).is_err());
    assert_eq!(
        error(&f, "refused").as_deref(),
        Some("403: Project access denied")
    );
}

#[test]
fn the_legacy_access_denied_retry_runs_once_and_leaves_other_errors_alone() {
    let f = Fixture::new();
    let id = f.project["id"].as_str().unwrap().to_string();
    let archived = uuid::Uuid::new_v4().to_string();
    db::upsert(
        &f.db,
        "projects",
        &archived,
        "",
        &json!({"id":archived,"name":"archive","archivedAt":"2026-01-01T00:00:00Z","lifecycleRevision":1}),
    )
    .unwrap();
    for (row, project, failure) in [
        ("legacy", id.as_str(), "403: Project access denied"),
        ("coded", id.as_str(), "403: not_member: Not a member"),
        ("offline", id.as_str(), "503: Service unavailable"),
        ("inactive", archived.as_str(), "403: Project access denied"),
    ] {
        set_error(&f, row, project, failure);
    }
    let catalog = json!([
        {"id":id,"name":"test","role":"member","lifecycleRevision":2},
        {"id":archived,"name":"archive","archivedAt":"2026-01-01T00:00:00Z","lifecycleRevision":2}
    ]);
    crate::projects::merge_catalog(&f.db, &catalog).unwrap();
    assert_eq!(error(&f, "legacy"), None);
    assert_eq!(
        error(&f, "coded").as_deref(),
        Some("403: not_member: Not a member")
    );
    assert_eq!(
        error(&f, "offline").as_deref(),
        Some("503: Service unavailable")
    );
    assert_eq!(
        error(&f, "inactive").as_deref(),
        Some("403: Project access denied")
    );
    assert_eq!(db::get(&f.db, "legacyDeniedRetry").unwrap(), json!(true));
    assert_eq!(queue(&f, &id), Some((1, "retry".to_string())));
    f.db.execute("DELETE FROM sync_queue", []).unwrap();
    set_error(&f, "later", &id, "403: Project access denied");
    crate::projects::merge_catalog(&f.db, &catalog).unwrap();
    assert_eq!(
        error(&f, "later").as_deref(),
        Some("403: Project access denied")
    );
    assert_eq!(queue(&f, &id), None);
}
