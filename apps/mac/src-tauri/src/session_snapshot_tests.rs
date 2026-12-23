use super::*;

fn cached_session(f: &Fixture, provider: &str) -> (Value, Value, PathBuf) {
    let id = uuid::Uuid::new_v4().to_string();
    let native_id = uuid::Uuid::new_v4().to_string();
    let records = if provider == "codex" {
        vec![
            json!({"type":"session_meta","payload":{"id":native_id,"cwd":f.root,"history_mode":"legacy","cli_version":"0.159.2"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Complete cached conversation"}]}}),
        ]
    } else {
        vec![
            json!({"type":"user","uuid":uuid::Uuid::new_v4().to_string(),"sessionId":native_id,"cwd":f.root,"message":{"role":"user","content":"Complete cached conversation"}}),
        ]
    };
    let bytes = native::encode(&records);
    let path = f.root.join(format!("{native_id}.jsonl"));
    fs::write(&path, &bytes).unwrap();
    let resource = json!({"resourceId":id,"projectId":f.project["id"],"kind":"session","source":provider,"logicalPath":format!("{provider}/{native_id}"),"title":"Cached conversation","files":[{"path":"session.jsonl","hash":db::blob(&bytes).unwrap(),"size":bytes.len(),"executable":false}],"deleted":false,"owner":uuid::Uuid::new_v4().to_string(),"revision":7,"updatedBy":uuid::Uuid::new_v4().to_string(),"updatedAt":"2026-11-17T00:00:00Z","access":{"mode":"read"},"contextSources":[]});
    let binding = json!({"base":resource,"paths":[path],"nativeId":native_id,"needsCopy":true,"lastSeenHash":indexer::manifest_hash(&resource["files"])});
    db::upsert(
        &f.db,
        "resources",
        &id,
        f.project["id"].as_str().unwrap(),
        &resource,
    )
    .unwrap();
    db::upsert(
        &f.db,
        "bindings",
        &id,
        f.project["id"].as_str().unwrap(),
        &binding,
    )
    .unwrap();
    (resource, binding, path)
}

#[test]
fn session_copy_freezes_complete_source_before_capability_negotiation() {
    for provider in ["codex", "claude"] {
        let f = Fixture::new();
        let (mut source, mut binding, path) = cached_session(&f, provider);
        source["sourceId"] = json!(uuid::Uuid::new_v4().to_string());
        if provider == "codex" {
            let lineage = b"Complete inherited history\n";
            source["files"].as_array_mut().unwrap().push(json!({"path":format!("lineage/{}/2.jsonl",uuid::Uuid::new_v4()),"hash":db::blob(lineage).unwrap(),"size":lineage.len(),"executable":false}));
        }
        binding["base"] = source.clone();
        let queued = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
        assert_eq!(queued["sourceSnapshot"]["files"], source["files"]);
        assert_eq!(queued["sourceSnapshot"]["sourceId"], source["sourceId"]);
        for field in [
            "projectId",
            "revision",
            "owner",
            "updatedBy",
            "updatedAt",
            "access",
        ] {
            assert!(queued["sourceSnapshot"].get(field).is_none(), "{field}");
        }

        fs::write(&path, "New local continuation\n").unwrap();
        source["revision"] = json!(8);
        source["files"] = json!([]);
        db::upsert(
            &f.db,
            "resources",
            source["resourceId"].as_str().unwrap(),
            f.project["id"].as_str().unwrap(),
            &source,
        )
        .unwrap();
        let prepared = sync::prepare_session_copy(&f.db, &queued, true).unwrap();
        assert_eq!(prepared, queued);
        let reopened = db::open().unwrap();
        assert_eq!(
            sync::prepare_session_copy(&reopened, &prepared, false).unwrap(),
            prepared
        );
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "New local continuation\n"
        );
    }
}

#[test]
fn session_copy_legacy_wire_identity_survives_service_upgrade() {
    let f = Fixture::new();
    let (source, binding, path) = cached_session(&f, "claude");
    let queued = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    let legacy = sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    assert!(legacy.get("sourceSnapshot").is_none());
    assert_eq!(legacy["id"], queued["id"]);
    assert_eq!(
        sync::prepare_session_copy(&f.db, &legacy, true).unwrap(),
        legacy
    );

    let bytes = fs::read(&path).unwrap();
    let mut latest = source.clone();
    latest["revision"] = json!(9);
    latest["files"] = json!([]);
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &latest,
    )
    .unwrap();
    assert!(sync::replace_unavailable_session_copy(&f.db, &legacy, "device").unwrap());
    let replacement = &f.outbox()[0];
    assert_ne!(replacement["id"], legacy["id"]);
    assert_eq!(replacement["expectedRevision"], source["revision"]);
    assert_eq!(replacement["sourceSnapshot"]["files"], source["files"]);
    assert_eq!(f.outbox().len(), 1);
    let retained = indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap();
    assert_eq!(retained["copyRequest"], replacement["id"]);
    assert_eq!(retained["needsCopy"], true);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn session_copy_cannot_replace_a_request_from_a_different_cached_revision() {
    let f = Fixture::new();
    let (source, binding, path) = cached_session(&f, "claude");
    let queued = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    let legacy = sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    let mut changed = indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap();
    changed["base"]["revision"] = json!(8);
    db::upsert(
        &f.db,
        "bindings",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &changed,
    )
    .unwrap();
    let before = f.outbox();
    let bytes = fs::read(&path).unwrap();
    assert!(!sync::replace_unavailable_session_copy(&f.db, &legacy, "device").unwrap());
    assert_eq!(f.outbox(), before);
    assert_eq!(
        indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap(),
        changed
    );
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn session_copy_latest_pull_reset_preserves_cached_source_and_pending_continuation() {
    let f = Fixture::new();
    let (source, binding, path) = cached_session(&f, "codex");
    let queued = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    fs::write(&path, "Private unsent continuation\n").unwrap();
    let mut latest = source.clone();
    latest["revision"] = json!(12);
    let events = json!([{"resource":latest,"conflicts":[],"activity":null}]);
    crate::governance::reset(&f.db, f.project["id"].as_str().unwrap(), &events).unwrap();
    sync::apply_event(&f.db, &events[0]).unwrap();
    let retained = indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap();
    assert_eq!(retained["base"], source);
    assert_eq!(retained["needsCopy"], true);
    assert_eq!(f.outbox(), vec![queued]);
    assert_eq!(f.resources()[0]["revision"], 12);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        "Private unsent continuation\n"
    );
}

#[test]
fn session_copy_original_ack_preserves_native_base_after_newer_pull() {
    let f = Fixture::new();
    let (source, binding, path) = cached_session(&f, "claude");
    let input = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    let mut copied = source.clone();
    copied["resourceId"] = json!(uuid::Uuid::new_v4().to_string());
    copied["owner"] = db::get(&f.db, "user").unwrap();
    copied["revision"] = json!(10);
    let original_ack =
        json!({"event":{"resource":copied,"conflicts":[],"activity":null},"conflict":false});
    let mut newer = copied.clone();
    newer["revision"] = json!(11);
    newer["files"] = json!([]);
    sync::apply_event(
        &f.db,
        &json!({"resource":newer,"conflicts":[],"activity":null}),
    )
    .unwrap();
    let bytes = fs::read(&path).unwrap();
    sync::apply_event(&f.db, &original_ack["event"]).unwrap();
    sync::acknowledge_session(
        &f.db,
        f.project["id"].as_str().unwrap(),
        "/v2/sessions/copy",
        &input,
        &original_ack,
    )
    .unwrap();
    let adopted = indexer::binding(&f.db, copied["resourceId"].as_str().unwrap()).unwrap();
    assert_eq!(adopted["base"], copied);
    assert_eq!(adopted["needsCopy"], false);
    assert!(db::rows(
        &f.db,
        "SELECT value FROM bindings WHERE id=?",
        &[&source["resourceId"].as_str().unwrap()]
    )
    .unwrap()
    .is_empty());
    assert_eq!(
        f.resources()
            .iter()
            .find(|r| r["resourceId"] == copied["resourceId"])
            .unwrap()["revision"],
        11
    );
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn session_copy_original_upload_ack_does_not_adopt_remote_bytes_for_native_binding() {
    let f = Fixture::new();
    let (mut source, mut binding, path) = cached_session(&f, "codex");
    source["owner"] = db::get(&f.db, "user").unwrap();
    binding["base"] = source.clone();
    binding["needsCopy"] = json!(false);
    db::upsert(
        &f.db,
        "bindings",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &binding,
    )
    .unwrap();
    let mut uploaded = source.clone();
    uploaded["revision"] = json!(8);
    let input = json!({"resource":source});
    let receipt =
        json!({"event":{"resource":uploaded,"conflicts":[],"activity":null},"conflict":false});
    let mut latest = uploaded.clone();
    latest["revision"] = json!(9);
    latest["files"] = json!([]);
    sync::apply_event(
        &f.db,
        &json!({"resource":latest,"conflicts":[],"activity":null}),
    )
    .unwrap();
    sync::apply_event(&f.db, &receipt["event"]).unwrap();
    sync::acknowledge_session(
        &f.db,
        f.project["id"].as_str().unwrap(),
        "/v2/sync/push",
        &input,
        &receipt,
    )
    .unwrap();
    let retained = indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap();
    assert_eq!(retained["base"], uploaded);
    assert_eq!(retained["previous"], source);
    assert_eq!(f.resources()[0]["revision"], 9);
    assert_eq!(
        fs::read(path).unwrap(),
        db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap()
    );
}

#[test]
fn session_copy_command_freezes_a_cached_selection_without_a_native_binding() {
    let f = Fixture::new();
    let (source, _, path) = cached_session(&f, "claude");
    f.db.execute("DELETE FROM bindings", []).unwrap();
    crate::commands::session_action(
        source["resourceId"].as_str().unwrap().into(),
        "copy".into(),
        None,
        None,
    )
    .unwrap();
    let queued = f.outbox()[0].clone();
    assert_eq!(queued["expectedRevision"], source["revision"]);
    assert_eq!(queued["sourceSnapshot"]["files"], source["files"]);
    let legacy = sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    let mut latest = source.clone();
    latest["revision"] = json!(8);
    latest["files"] = json!([]);
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &latest,
    )
    .unwrap();
    assert_eq!(
        sync::prepare_session_copy(&f.db, &legacy, true).unwrap(),
        legacy
    );
    assert!(sync::replace_unavailable_session_copy(&f.db, &legacy, "device").unwrap());
    let replacement = f.outbox()[0].clone();
    assert_ne!(replacement["id"], queued["id"]);
    assert_eq!(replacement["expectedRevision"], source["revision"]);
    assert_eq!(replacement["sourceSnapshot"]["files"], source["files"]);
    assert!(db::rows(&f.db, "SELECT value FROM bindings", &[])
        .unwrap()
        .is_empty());
    assert_eq!(
        fs::read(path).unwrap(),
        db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap()
    );
}

#[test]
fn session_copy_command_uses_selected_revision_and_does_not_rebind_a_continuation() {
    let f = Fixture::new();
    let (source, mut binding, path) = cached_session(&f, "claude");
    binding["copyRequest"] = json!(uuid::Uuid::new_v4().to_string());
    db::upsert(
        &f.db,
        "bindings",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &binding,
    )
    .unwrap();
    let mut selected = source.clone();
    selected["revision"] = json!(8);
    let bytes = b"A different complete selected snapshot\n";
    selected["files"][0]["hash"] = json!(db::blob(bytes).unwrap());
    selected["files"][0]["size"] = json!(bytes.len());
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &selected,
    )
    .unwrap();
    crate::commands::session_action(
        source["resourceId"].as_str().unwrap().into(),
        "copy".into(),
        None,
        None,
    )
    .unwrap();
    let queued = f.outbox()[0].clone();
    assert_eq!(queued["expectedRevision"], selected["revision"]);
    assert_eq!(queued["sourceSnapshot"]["files"], selected["files"]);
    assert_ne!(queued["sourceSnapshot"]["files"], binding["base"]["files"]);
    let mut copy = selected.clone();
    copy["resourceId"] = queued["id"].clone();
    copy["owner"] = db::get(&f.db, "user").unwrap();
    copy["revision"] = json!(9);
    let receipt =
        json!({"event":{"resource":copy,"conflicts":[],"activity":null},"conflict":false});
    sync::apply_event(&f.db, &receipt["event"]).unwrap();
    sync::acknowledge_session(
        &f.db,
        f.project["id"].as_str().unwrap(),
        "/v2/sessions/copy",
        &queued,
        &receipt,
    )
    .unwrap();
    assert_eq!(
        indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap(),
        binding
    );
    assert_eq!(
        db::get(
            &f.db,
            &format!("sessionCopy:{}", queued["id"].as_str().unwrap())
        )
        .unwrap(),
        Value::Null
    );
    assert_eq!(
        fs::read(path).unwrap(),
        db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap()
    );
}

#[test]
fn session_copy_permission_reset_preserves_the_selected_snapshot_as_a_private_draft() {
    let f = Fixture::new();
    let (source, _, _) = cached_session(&f, "claude");
    f.db.execute("DELETE FROM bindings", []).unwrap();
    crate::commands::session_action(
        source["resourceId"].as_str().unwrap().into(),
        "copy".into(),
        None,
        None,
    )
    .unwrap();
    let queued = f.outbox()[0].clone();
    sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    let mut latest = source.clone();
    latest["revision"] = json!(8);
    latest["files"] = json!([]);
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &latest,
    )
    .unwrap();
    crate::governance::reset(&f.db, f.project["id"].as_str().unwrap(), &json!([])).unwrap();
    let drafts = db::rows(&f.db, "SELECT value FROM drafts", &[]).unwrap();
    assert!(drafts
        .iter()
        .any(|draft| draft["resource"]["files"] == source["files"] && draft["status"] == "local"));
    assert!(f.outbox().is_empty());
    assert_eq!(
        db::get(
            &f.db,
            &format!("sessionCopy:{}", queued["id"].as_str().unwrap())
        )
        .unwrap(),
        Value::Null
    );
    assert!(db::blob_read(source["files"][0]["hash"].as_str().unwrap()).is_ok());
}

#[test]
fn session_copy_source_removal_preserves_the_selected_snapshot_before_clearing_its_queue() {
    let f = Fixture::new();
    let (mut source, _, _) = cached_session(&f, "claude");
    source["sourceId"] = json!(uuid::Uuid::new_v4().to_string());
    f.db.execute("DELETE FROM bindings", []).unwrap();
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &source,
    )
    .unwrap();
    crate::commands::session_action(
        source["resourceId"].as_str().unwrap().into(),
        "copy".into(),
        None,
        None,
    )
    .unwrap();
    let queued = f.outbox()[0].clone();
    sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    let mut latest = source.clone();
    latest["revision"] = json!(8);
    latest["files"] = json!([]);
    db::upsert(
        &f.db,
        "resources",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &latest,
    )
    .unwrap();
    crate::sources::preserve_removed_queue(
        &f.db,
        f.project["id"].as_str().unwrap(),
        &json!({"id":source["sourceId"],"removedAt":"2026-11-17T00:00:00Z"}),
    )
    .unwrap();
    let drafts = db::rows(&f.db, "SELECT value FROM drafts", &[]).unwrap();
    assert!(drafts
        .iter()
        .any(|draft| draft["resource"]["files"] == source["files"]
            && draft["sourceRemoval"]["queued"]["value"]["expectedRevision"]
                == source["revision"]));
    assert!(f.outbox().is_empty());
    assert_eq!(
        db::get(
            &f.db,
            &format!("sessionCopy:{}", queued["id"].as_str().unwrap())
        )
        .unwrap(),
        Value::Null
    );
}

#[test]
fn session_copy_conflict_resolution_still_adopts_the_selected_copy() {
    let f = Fixture::new();
    let (source, mut binding, path) = cached_session(&f, "claude");
    binding["needsCopy"] = json!(false);
    binding["copyRequest"] = Value::Null;
    db::upsert(
        &f.db,
        "bindings",
        source["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &binding,
    )
    .unwrap();
    let request = json!({"id":uuid::Uuid::new_v4().to_string(),"resourceId":source["resourceId"],"action":"copy","selected":"candidate"});
    let mut copied = source.clone();
    copied["resourceId"] = request["id"].clone();
    copied["owner"] = db::get(&f.db, "user").unwrap();
    copied["revision"] = json!(8);
    let receipt =
        json!({"event":{"resource":copied,"conflicts":[],"activity":null},"conflict":false});
    sync::acknowledge_session(
        &f.db,
        f.project["id"].as_str().unwrap(),
        "/v2/sessions/resolve",
        &request,
        &receipt,
    )
    .unwrap();
    let adopted = indexer::binding(&f.db, copied["resourceId"].as_str().unwrap()).unwrap();
    assert_eq!(adopted["base"], copied);
    assert_eq!(adopted["needsCopy"], false);
    assert_eq!(adopted["paths"], binding["paths"]);
    assert_eq!(
        fs::read(path).unwrap(),
        db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap()
    );
}

#[test]
fn session_recovery_copy_preserves_local_binding_and_never_materializes_a_remote_candidate() {
    for bound in [true, false] {
        let f = Fixture::new();
        let (mut current, binding, path) = cached_session(&f, "codex");
        let project = f.project["id"].as_str().unwrap();
        let original = current["resourceId"].as_str().unwrap().to_string();
        let user = db::get(&f.db, "user").unwrap();
        let local_bytes = fs::read(&path).unwrap();
        if !bound {
            f.db.execute("DELETE FROM bindings WHERE id=?", [&original])
                .unwrap();
        }
        current["owner"] = user.clone();
        current["deleted"] = json!(true);
        current["files"] = json!([]);
        db::upsert(&f.db, "resources", &original, project, &current).unwrap();

        let cid = uuid::Uuid::new_v4().to_string();
        let (remote, _) = paginated_chain(&f);
        let mut candidate = current.clone();
        candidate["deleted"] = json!(false);
        candidate["files"] = remote["files"].clone();
        let conflict = json!({"id":cid,"resourceId":original,"author":user,"deviceId":"other-device","revision":7,"candidate":candidate});
        db::upsert(&f.db, "conflicts", &cid, project, &conflict).unwrap();
        crate::commands::resolve_session_recovery(
            project.into(),
            original.clone(),
            7,
            cid,
            "copy".into(),
            false,
        )
        .unwrap();
        let request = &f.outbox()[0];
        let copy = request["id"].as_str().unwrap();
        let key = format!("sessionCopy:{copy}");
        let reopened = db::open().unwrap();
        let frozen = db::get(&reopened, &key).unwrap();
        assert_eq!(frozen["preserveOriginalBinding"], true);
        assert_eq!(frozen["source"]["files"], candidate["files"]);
        let history = History::resource(&frozen["source"]).unwrap();
        let transcript = native::transcript(&history.records());
        assert!(transcript.contains("Ancestor α 🌊"));
        assert!(transcript.contains("Leaf γ"));
        assert!(request.get("preserveOriginalBinding").is_none());

        candidate["resourceId"] = json!(copy);
        candidate["revision"] = json!(8);
        let receipt = json!({"event":{"resource":candidate,"conflicts":[]},"conflict":false});
        sync::acknowledge_session(
            &reopened,
            project,
            "/v2/sessions/resolve",
            request,
            &receipt,
        )
        .unwrap();
        assert_eq!(
            indexer::binding(&reopened, &original).unwrap(),
            if bound { binding } else { json!({}) }
        );
        assert_eq!(indexer::binding(&reopened, copy).unwrap(), json!({}));
        assert_eq!(fs::read(path).unwrap(), local_bytes);
        assert!(db::get(&reopened, &key).unwrap().is_null());
    }
}

const LEAKED: &str = "sk-abcdefghijklmnopqrstuvwx";

fn leaked_session(f: &Fixture, provider: &str) -> (Value, Value) {
    let (mut source, mut binding, _) = cached_session(f, provider);
    let bytes = db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap();
    let bytes = String::from_utf8(bytes)
        .unwrap()
        .replace("Complete cached conversation", &format!("Use {LEAKED}"));
    source["title"] = json!(format!("Use {LEAKED}"));
    source["files"][0]["hash"] = json!(db::blob(bytes.as_bytes()).unwrap());
    source["files"][0]["size"] = json!(bytes.len());
    binding["base"] = source.clone();
    (source, binding)
}

fn assert_redacted(snapshot: &Value) {
    assert!(!snapshot["title"].as_str().unwrap().contains(LEAKED));
    for file in snapshot["files"].as_array().unwrap() {
        let bytes = db::blob_read(file["hash"].as_str().unwrap()).unwrap();
        crate::session_redaction::SessionRedactor::check_upload(&bytes).unwrap();
        assert_eq!(file["size"], bytes.len());
    }
}

fn outbox_order(f: &Fixture) -> Vec<Value> {
    db::rows(
        &f.db,
        "SELECT json_quote(rowid) FROM outbox ORDER BY rowid",
        &[],
    )
    .unwrap()
}

fn cancelled_outbox_replacement(f: &Fixture, id: &Value) -> bool {
    let mut row = db::rows(&f.db,
        "SELECT json_object('id',id,'project',project,'path',path,'value',json(value),'error',error) FROM outbox WHERE id=?",
        &[&id.as_str().unwrap()]).unwrap().remove(0);
    sync::replace_redacted_outbox(&f.db, &mut row).unwrap()
}

#[test]
fn outbox_rows_from_before_redaction_are_rebuilt_once_in_queue_order() {
    for provider in ["claude", "codex"] {
        let f = Fixture::new();
        let (source, binding) = leaked_session(&f, provider);
        let copy = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
        let push = json!({"version":2,"id":uuid::Uuid::new_v4().to_string(),"projectId":f.project["id"],"deviceId":"device","baseRevision":7,"resource":copy["sourceSnapshot"]});
        indexer::queue(
            &f.db,
            f.project["id"].as_str().unwrap(),
            "/v2/sync/push",
            &push,
        )
        .unwrap();
        f.db.execute(
            "UPDATE outbox SET error='422: Session upload blocked because the snapshot still contains a recognized secret' WHERE id=?",
            [copy["id"].as_str()],
        )
        .unwrap();
        assert!(crate::session_redaction::SessionRedactor::check_upload(
            &db::blob_read(source["files"][0]["hash"].as_str().unwrap()).unwrap()
        )
        .is_err());
        let order = outbox_order(&f);

        sync::rebuild_unredacted_outbox(&f.db).unwrap();

        assert_eq!(f.outbox(), vec![copy.clone(), push.clone()]);
        assert_eq!(outbox_order(&f), order);
        let original_state = db::get(
            &f.db,
            &format!("sessionCopy:{}", copy["id"].as_str().unwrap()),
        )
        .unwrap();
        assert_eq!(original_state["source"], source);
        assert!(cancelled_outbox_replacement(&f, &copy["id"]));
        assert!(cancelled_outbox_replacement(&f, &push["id"]));
        assert_eq!(outbox_order(&f), order);
        let rows = f.outbox();
        assert_ne!(rows[0]["id"], copy["id"]);
        assert_ne!(rows[1]["id"], push["id"]);
        assert_eq!(
            indexer::binding(&f.db, source["resourceId"].as_str().unwrap()).unwrap()["copyRequest"],
            rows[0]["id"]
        );
        assert_eq!(
            db::get(
                &f.db,
                &format!("sessionCopy:{}", copy["id"].as_str().unwrap())
            )
            .unwrap(),
            Value::Null
        );
        assert_redacted(&rows[0]["sourceSnapshot"]);
        assert_redacted(&rows[1]["resource"]);
        assert_eq!(rows[0]["expectedRevision"], copy["expectedRevision"]);
        assert_eq!(rows[1]["baseRevision"], 7);
        let state = db::get(
            &f.db,
            &format!("sessionCopy:{}", rows[0]["id"].as_str().unwrap()),
        )
        .unwrap();
        assert_redacted(&state["source"]);
        assert_eq!(state["source"]["files"], rows[0]["sourceSnapshot"]["files"]);
        assert_eq!(state["negotiate"], false);
        if provider == "codex" {
            History::resource(&rows[0]["sourceSnapshot"]).unwrap();
        }
        let errors = db::rows(&f.db, "SELECT json_quote(error) FROM outbox", &[]).unwrap();
        assert_eq!(errors, vec![Value::Null, Value::Null]);

        let mut raw = copy.clone();
        raw["id"] = rows[0]["id"].clone();
        f.db.execute(
            "UPDATE outbox SET value=? WHERE id=?",
            rusqlite::params![raw.to_string(), rows[0]["id"].as_str()],
        )
        .unwrap();
        let before = f.outbox();
        sync::rebuild_unredacted_outbox(&f.db).unwrap();
        assert_eq!(f.outbox(), before);
    }
}

#[test]
fn outbox_rows_without_a_readable_source_are_dropped_before_upload() {
    let f = Fixture::new();
    let (mut source, mut binding) = leaked_session(&f, "claude");
    source["files"][0]["hash"] = json!("0".repeat(64));
    binding["base"] = source.clone();
    let copy = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    let id = source["resourceId"].as_str().unwrap();
    assert_eq!(
        indexer::binding(&f.db, id).unwrap()["copyRequest"],
        copy["id"]
    );

    sync::rebuild_unredacted_outbox(&f.db).unwrap();
    assert_eq!(f.outbox(), vec![copy.clone()]);
    assert!(!cancelled_outbox_replacement(&f, &copy["id"]));

    assert!(f.outbox().is_empty());
    assert_eq!(
        db::get(
            &f.db,
            &format!("sessionCopy:{}", copy["id"].as_str().unwrap())
        )
        .unwrap(),
        Value::Null
    );
    let binding = indexer::binding(&f.db, id).unwrap();
    assert_eq!(binding["needsCopy"], true);
    assert_eq!(binding["copyRequest"], Value::Null);
}

#[test]
fn dropped_push_row_is_requeued_redacted_by_the_next_scan() {
    let f = Fixture::new();
    let session = uuid::Uuid::new_v4();
    let path = native::claude_home()
        .unwrap()
        .join("projects/test")
        .join(format!("{session}.jsonl"));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(
        &path,
        native::encode(&[
            json!({"type":"user","sessionId":session,"cwd":f.root,"message":{"role":"user","content":format!("Use {LEAKED}")}}),
        ]),
    )
    .unwrap();
    indexer::scan(&f.db, &f.project).unwrap();
    let queued = f.outbox().remove(0);
    let resource = queued["resource"]["resourceId"].as_str().unwrap();
    let mut legacy = queued.clone();
    legacy["resource"]["title"] = json!(format!("Use {LEAKED}"));
    legacy["resource"]["files"][0]["hash"] = json!("0".repeat(64));
    f.db.execute(
        "UPDATE outbox SET value=? WHERE id=?",
        rusqlite::params![legacy.to_string(), queued["id"].as_str()],
    )
    .unwrap();

    sync::rebuild_unredacted_outbox(&f.db).unwrap();
    assert_eq!(f.outbox(), vec![legacy]);
    assert!(!cancelled_outbox_replacement(&f, &queued["id"]));
    assert!(f.outbox().is_empty());
    assert_eq!(
        indexer::binding(&f.db, resource).unwrap()["lastSeenHash"],
        ""
    );

    indexer::scan(&f.db, &f.project).unwrap();
    let requeued = f.outbox();
    assert_eq!(requeued.len(), 1);
    assert_ne!(requeued[0]["id"], queued["id"]);
    assert_eq!(requeued[0]["resource"]["resourceId"], resource);
    assert_redacted(&requeued[0]["resource"]);
    assert_eq!(
        requeued[0]["resource"]["files"],
        queued["resource"]["files"]
    );
}

#[test]
fn legacy_copy_stays_frozen_until_reconciled_then_rebuilds_with_a_new_identity() {
    let f = Fixture::new();
    let (_, binding) = leaked_session(&f, "claude");
    let queued = sync::queue_session_copy(&f.db, &binding, "device").unwrap();
    let legacy = sync::prepare_session_copy(&f.db, &queued, false).unwrap();
    sync::rebuild_unredacted_outbox(&f.db).unwrap();
    assert_eq!(f.outbox(), vec![legacy.clone()]);
    let reopened = db::open().unwrap();
    assert_eq!(
        sync::prepare_session_copy(&reopened, &legacy, true).unwrap(),
        legacy
    );
    assert!(cancelled_outbox_replacement(&f, &legacy["id"]));
    let replacement = f.outbox().remove(0);
    assert_ne!(replacement["id"], legacy["id"]);
    assert_redacted(&replacement["sourceSnapshot"]);
    assert_eq!(replacement["expectedRevision"], legacy["expectedRevision"]);
}

#[test]
fn previously_rebuilt_request_is_reconciled_before_its_first_retry() {
    let f = Fixture::new();
    let (source, _, _) = cached_session(&f, "claude");
    let queued = sync::queue_session_snapshot(&f.db, &source, "device").unwrap();
    db::set(&f.db, "sessionOutboxRedacted", &json!(true)).unwrap();
    sync::rebuild_unredacted_outbox(&f.db).unwrap();
    assert_eq!(f.outbox(), vec![queued.clone()]);
    let staged = db::get(
        &f.db,
        &format!("sessionOutboxRedaction:{}", queued["id"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(staged["value"], queued);
    assert!(cancelled_outbox_replacement(&f, &queued["id"]));
    assert_ne!(f.outbox()[0]["id"], queued["id"]);
}

fn bound_session(f: &Fixture, provider: &str) -> (Value, PathBuf) {
    let (resource, mut binding, path) = cached_session(f, provider);
    let dir = if provider == "codex" {
        native::codex_home().unwrap().join("sessions")
    } else {
        native::claude_home().unwrap().join("projects/test")
    };
    fs::create_dir_all(&dir).unwrap();
    let dest = dir.join(path.file_name().unwrap());
    fs::rename(path, &dest).unwrap();
    binding["paths"] = json!([dest]);
    db::upsert(
        &f.db,
        "bindings",
        resource["resourceId"].as_str().unwrap(),
        f.project["id"].as_str().unwrap(),
        &binding,
    )
    .unwrap();
    (resource, dest)
}

#[test]
fn session_draft_reset_skips_an_unchanged_selected_share() {
    let f = Fixture::new();
    let (mut resource, path) = bound_session(&f, "claude");
    let project = &f.project["id"];
    let id = uuid::Uuid::new_v4().to_string();
    let resource_id = resource["resourceId"].as_str().unwrap().to_owned();
    let binding = indexer::binding(&f.db, &resource_id).unwrap();
    let native_hash = indexer::manifest_hash(&resource["files"]);
    db::set(
        &f.db,
        &format!("selected-share:{id}"),
        &json!({"projectId":project,"localResourceId":resource_id,"path":f.root,
            "paths":binding["paths"],"nativeId":binding["nativeId"],"nativeManifest":native_hash}),
    )
    .unwrap();
    let records = native::complete_records(&fs::read(path).unwrap()).unwrap();
    crate::team_compact_session::prepare(&mut resource, &records, false, None).unwrap();
    crate::selective_sharing::complete(
        &f.db,
        &json!({"id":id,"project":project,"value":{"id":id,"projectId":project,"resource":resource}}),
        &json!({"status":"published","receipt":{"conflict":false,"event":{"resource":resource,"conflicts":[]}}}),
    )
    .unwrap();
    let published = indexer::binding(&f.db, &resource_id).unwrap();
    assert_eq!(published["base"]["files"], resource["files"]);
    assert_eq!(
        published["writeGuard"],
        indexer::manifest_hash(&resource["files"])
    );
    crate::governance::reset(&f.db, project.as_str().unwrap(), &json!([])).unwrap();
    assert!(db::rows(&f.db, "SELECT value FROM drafts", &[])
        .unwrap()
        .is_empty());
}

#[test]
fn session_draft_reset_compares_native_snapshots_and_keeps_edits() {
    let f = Fixture::new();
    let (unchanged, _) = bound_session(&f, "claude");
    let (mut changed, path) = bound_session(&f, "claude");
    let project = f.project["id"].as_str().unwrap();
    let (mut acknowledged, previous) = bound_session(&f, "claude");
    let previous = native::complete_records(&fs::read(previous).unwrap()).unwrap();
    crate::team_compact_session::prepare(&mut acknowledged, &previous, false, None).unwrap();
    sync::acknowledge_session(
        &f.db,
        project,
        "/v2/sync/push",
        &json!({"resource":acknowledged}),
        &json!({"conflict":false,"event":{"resource":acknowledged}}),
    )
    .unwrap();
    let mut records = native::complete_records(&fs::read(&path).unwrap()).unwrap();
    crate::team_compact_session::prepare(&mut changed, &records, false, None).unwrap();
    db::upsert(
        &f.db,
        "resources",
        changed["resourceId"].as_str().unwrap(),
        project,
        &changed,
    )
    .unwrap();
    records.push(json!({"type":"assistant","message":{"role":"assistant","content":format!("Saved edit {LEAKED}")}}));
    let mut bytes = native::encode(&records);
    bytes.extend_from_slice(b"{\"incomplete\":");
    fs::write(&path, &bytes).unwrap();

    crate::governance::reset(&f.db, project, &json!([])).unwrap();
    let saved = db::rows(&f.db, "SELECT value FROM drafts", &[]).unwrap();
    assert!(saved
        .iter()
        .all(|d| d["resource"]["resourceId"] != unchanged["resourceId"]));
    assert_eq!(saved.len(), 1);
    let snapshot = &saved[0]["resource"];
    assert_eq!(snapshot["resourceId"], changed["resourceId"]);
    assert_eq!(snapshot["files"][0]["path"], "session.jsonl");
    assert!(!crate::team_compact_session::compact(snapshot));
    assert_redacted(snapshot);
    let text = native::transcript(&crate::history::resource_records(snapshot).unwrap());
    assert!(text.contains("Saved edit"));
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[cfg(feature = "desktop")]
#[test]
fn session_draft_reset_resolves_linked_checkout_and_leaves_unreadable_history_in_place() {
    let f = Fixture::new();
    let linked = f.linked_worktree();
    let (resource, path) = bound_session(&f, "codex");
    let mut records = native::complete_records(&fs::read(&path).unwrap()).unwrap();
    records[0]["payload"]["cwd"] = json!(linked);
    let edited = native::encode(&records);
    fs::write(&path, &edited).unwrap();
    let (_, unreadable) = bound_session(&f, "codex");
    fs::write(&unreadable, b"unreadable\n").unwrap();
    crate::governance::reset(&f.db, f.project["id"].as_str().unwrap(), &json!([])).unwrap();
    let saved = db::rows(&f.db, "SELECT value FROM drafts", &[]).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0]["resource"]["resourceId"], resource["resourceId"]);
    for table in ["bindings", "resources"] {
        assert!(db::rows(&f.db, &format!("SELECT value FROM {table}"), &[])
            .unwrap()
            .is_empty());
    }
    assert_eq!(fs::read(path).unwrap(), edited);
    assert_eq!(fs::read(unreadable).unwrap(), b"unreadable\n");
}

#[tokio::test]
async fn session_draft_recovers_saved_compressed_history_without_reading_new_turns() {
    let mut f = Fixture::new();
    let origin = "https://example.invalid";
    super::handoff_tests::signed_in(&mut f, origin);
    crate::agent_sessions::remember_service(&f.db, origin, &json!({"teamCompactSessions":1}))
        .unwrap();
    let (mut r, _, path) = cached_session(&f, "codex");
    let bytes = zstd::encode_all(fs::read(&path).unwrap().as_slice(), 1).unwrap();
    fs::write(&path, &bytes).unwrap();
    r["files"] = json!([packages::file(&path, "content.md").unwrap()]);
    let id = crate::governance::capture(&f.db, &f.project, &r, &json!([path])).unwrap();
    fs::remove_file(&path).unwrap();
    let detail = crate::governance::governance_command(
        "draft".into(),
        json!({"projectId":f.project["id"],"id":id}),
    )
    .await
    .unwrap();
    assert!(detail["files"][orka_sync::compact_session::PATH]
        .as_str()
        .unwrap()
        .contains("Complete cached conversation"));
}

#[tokio::test]
async fn session_draft_review_repairs_a_rejected_snapshot_and_retries_the_reviewed_bytes() {
    retry_session_review("pending").await;
}

#[tokio::test]
async fn session_draft_retry_recognizes_a_decision_after_a_lost_response() {
    retry_session_review("rejected").await;
    retry_session_review("stale").await;
}

async fn retry_session_review(decision: &'static str) {
    use crate::{
        governance::governance_command,
        test_http::{read_request, respond},
    };
    use tokio::io::BufReader;

    let mut f = Fixture::new();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let account = super::handoff_tests::signed_in(&mut f, &origin);
    let caps = json!({"teamCompactSessions":1});
    crate::agent_sessions::remember_service(&f.db, &origin, &caps).unwrap();
    let (mut resource, binding) = leaked_session(&f, "claude");
    resource["owner"] = account["accountId"].clone();
    resource["files"][0]["path"] = json!("content.md");
    let project = f.project["id"].as_str().unwrap();
    let id = crate::governance::capture(&f.db, &f.project, &resource, &binding["paths"]).unwrap();
    let old_id = uuid::Uuid::new_v4().to_string();
    let saved = || {
        db::rows(&f.db, "SELECT value FROM drafts WHERE id=?", &[&id])
            .unwrap()
            .remove(0)
    };
    let mut old = saved();
    old["requestId"] = json!(old_id);
    old["submission"] = json!({"id":old_id,"baseRevision":7,"resource":resource});
    db::upsert(&f.db, "drafts", &id, project, &old).unwrap();
    let input = json!({"projectId":project,"id":id});
    let preview = governance_command("draft".into(), input.clone())
        .await
        .unwrap();
    let reviewed = &preview["draft"]["resource"];
    assert!(crate::team_compact_session::compact(reviewed));
    let transcript = &preview["files"][orka_sync::compact_session::PATH];
    assert!(transcript.as_str().unwrap().contains("Use [REDACTED]"));
    assert_eq!(preview["manifest"][0]["binary"], false);
    assert!(!preview["files"].to_string().contains(LEAKED));
    assert_eq!(saved(), old);
    let mut submit = input.clone();
    submit["reviewedRevision"] = preview["baseRevision"].clone();
    submit["reviewedFiles"] = resource["files"].clone();
    assert!(governance_command("submit-draft".into(), submit.clone())
        .await
        .unwrap_err()
        .contains("changed"));
    assert_eq!(saved(), old);
    submit["reviewedFiles"] = reviewed["files"].clone();
    fs::write(binding["paths"][0].as_str().unwrap(), "later turns").unwrap();

    let expected = reviewed["files"][0].clone();
    let server = tokio::spawn(async move {
        let mut first = None;
        for status in [503, 200] {
            let mut io = BufReader::new(listener.accept().await.unwrap().0);
            let (route, _) = read_request(&mut io).await;
            assert_eq!(route, "GET /v2/projects/capabilities");
            respond(io, 200, &caps).await;
            let mut io = BufReader::new(listener.accept().await.unwrap().0);
            let (route, stage) = read_request(&mut io).await;
            assert_eq!(route, "POST /v2/cloud/team-session-blobs");
            assert!(stage.get("toolDetailsConsent").is_none());
            respond(
                io,
                200,
                &json!({"sessionFormat":orka_sync::compact_session::FORMAT,"file":expected}),
            )
            .await;
            let mut io = BufReader::new(listener.accept().await.unwrap().0);
            let (route, body) = read_request(&mut io).await;
            assert_eq!(route, "POST /v2/governance/action");
            assert_eq!(body["action"], "submit");
            let change = &body["input"]["change"];
            assert_eq!(change["id"], stage["requestId"]);
            assert_ne!(change["id"], old_id);
            assert_eq!(change["baseRevision"], 7);
            assert_eq!(change["resource"]["files"][0], expected);
            assert!(crate::team_compact_session::compact(&change["resource"]));
            assert_eq!(first.get_or_insert_with(|| change.clone()), change);
            respond(
                io,
                status,
                &json!({"id":change["id"],"status":decision,
                "projectId":change["projectId"],"resourceId":change["resource"]["resourceId"],
                "author":account["accountId"]}),
            )
            .await;
        }
        if decision != "pending" {
            return;
        }
        let mut io = BufReader::new(listener.accept().await.unwrap().0);
        let (route, body) = read_request(&mut io).await;
        assert_eq!(route, "POST /v2/governance/action");
        assert_eq!(body["action"], "request");
        let change = first.unwrap();
        assert_eq!(body["input"]["id"], change["id"]);
        respond(
            io,
            200,
            &json!({
                "request":{"id":change["id"]},
                "content":{"resource":change["resource"]},
            }),
        )
        .await;
    });
    assert!(governance_command("submit-draft".into(), submit.clone())
        .await
        .unwrap_err()
        .starts_with("503:"));
    assert_eq!(saved()["status"], "local");
    let retry = governance_command("draft".into(), input).await.unwrap();
    assert_eq!(retry["files"], preview["files"]);
    let result = governance_command("submit-draft".into(), submit).await;
    if decision != "pending" {
        server.await.unwrap();
        assert!(result.unwrap_err().contains("closed"));
        assert_eq!(saved()["status"], decision);
        assert_eq!(saved()["request"]["status"], decision);
        let reopened = governance_command("draft".into(), json!({"projectId":project,"id":id}))
            .await
            .unwrap();
        assert_eq!(reopened["files"], preview["files"]);
        assert_eq!(reopened["draft"]["resource"]["title"], reviewed["title"]);
        assert!(!reopened["files"].to_string().contains(LEAKED));
        assert_eq!(saved()["resource"]["files"], resource["files"]);
        return;
    }
    let receipt = result.unwrap();
    assert_eq!(receipt["status"], "pending");
    assert_eq!(saved()["status"], "proposed");
    assert_eq!(saved()["resource"]["files"], resource["files"]);
    let request = governance_command(
        "request".into(),
        json!({"projectId":project,"id":receipt["id"]}),
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(request["files"], preview["files"]);
    assert_eq!(request["manifest"], preview["manifest"]);
}

#[tokio::test]
async fn session_draft_requires_another_preview_when_the_service_switches_to_compact_transcripts() {
    use crate::governance::governance_command;
    let mut f = Fixture::new();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    super::handoff_tests::signed_in(&mut f, &origin);
    let (resource, binding, _) = cached_session(&f, "claude");
    let id = crate::governance::capture(&f.db, &f.project, &resource, &binding["paths"]).unwrap();
    let input = json!({"projectId":f.project["id"],"id":id});
    let before = governance_command("draft".into(), input.clone())
        .await
        .unwrap();
    assert_eq!(before["draft"]["resource"]["files"], resource["files"]);
    let server = tokio::spawn(crate::test_http::serve(
        listener,
        vec![(
            "GET /v2/projects/capabilities",
            Value::Null,
            200,
            json!({"teamCompactSessions":1}),
        )],
    ));
    let mut submit = input.clone();
    submit["reviewedRevision"] = before["baseRevision"].clone();
    submit["reviewedFiles"] = resource["files"].clone();
    let error = governance_command("submit-draft".into(), submit)
        .await
        .unwrap_err();
    server.await.unwrap();
    assert!(error.contains("review the session again"));
    let after = governance_command("draft".into(), input).await.unwrap();
    assert!(crate::team_compact_session::compact(
        &after["draft"]["resource"]
    ));
    assert!(after["draft"]["submission"].is_null());
}

#[tokio::test]
async fn session_draft_reconciles_frozen_requests_before_changing_the_format_or_revision() {
    use crate::governance::governance_command;
    for (upgrade, pending) in [(true, false), (true, true), (false, false)] {
        let mut f = Fixture::new();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let account = super::handoff_tests::signed_in(&mut f, &origin);
        let (r, b, _) = cached_session(&f, "claude");
        let project = f.project["id"].as_str().unwrap();
        let id = crate::governance::capture(&f.db, &f.project, &r, &b["paths"]).unwrap();
        let input = json!({"id":id,"projectId":project});
        let request_id = uuid::Uuid::new_v4().to_string();
        let mut draft = governance_command("draft".into(), input.clone())
            .await
            .unwrap()["draft"]
            .clone();
        let mut change = json!({
            "version":2,"id":request_id,"projectId":project,"deviceId":db::device(&f.db).unwrap(),
            "baseRevision":if upgrade {7} else {6},
            "resource":{"kind":"session","resourceId":r["resourceId"],"source":r["source"],"title":r["title"],
                "logicalPath":r["logicalPath"],"deleted":false,"files":r["files"]}
        });
        change.sort_all_objects();
        draft["requestId"] = json!(request_id);
        draft["submission"] = change.clone();
        db::upsert(&f.db, "drafts", &id, project, &draft).unwrap();
        let result = if pending {
            json!({"status":"approval_required","request":{"id":request_id,"author":account["accountId"],
                "projectId":project,"resourceId":r["resourceId"],"status":"pending"}})
        } else {
            json!({"status":"cancelled"})
        };
        let server = tokio::spawn(crate::test_http::serve(
            listener,
            vec![
                (
                    "GET /v2/projects/capabilities",
                    Value::Null,
                    200,
                    json!({"selectedSessionReconcile":1,"teamCompactSessions":u8::from(upgrade)}),
                ),
                (
                    "POST /v2/sharing/selected/reconcile",
                    json!({
                        "projectId":project,"id":request_id,"resourceId":r["resourceId"],"deviceId":change["deviceId"],
                        "changeHash":db::digest(change.to_string().as_bytes()),
                        "reviewHash":db::digest(format!(r#"{{"change":{change},"projectId":"{project}"}}"#).as_bytes())
                    }),
                    200,
                    result,
                ),
            ],
        ));
        let outcome = governance_command(
            "submit-draft".into(),
            json!({"id":id,"projectId":project,"reviewedFiles":r["files"],"reviewedRevision":7}),
        )
        .await;
        server.await.unwrap();
        let next = governance_command("draft".into(), input).await.unwrap();
        if pending {
            assert_eq!(outcome.unwrap()["id"], request_id);
            assert_eq!(next["draft"]["status"], "proposed");
            assert_eq!(next["draft"]["submission"], change);
        } else {
            assert!(outcome.unwrap_err().contains("Reopen"));
            assert!(next["draft"]["submission"].is_null());
            assert_eq!(
                crate::team_compact_session::compact(&next["draft"]["resource"]),
                upgrade
            );
            assert_eq!(next["baseRevision"], 7);
        }
    }
}

#[tokio::test]
async fn session_draft_missing_parent_history_stays_private() {
    let f = Fixture::new();
    let (mut r, _, path) = cached_session(&f, "codex");
    let mut records = native::complete_records(&fs::read(&path).unwrap()).unwrap();
    records[0]["ordinal"] = json!(1);
    records[1]["ordinal"] = json!(2);
    records[0]["payload"]["history_mode"] = json!("paginated");
    records[0]["payload"]["history_base"] = json!({"thread_id":uuid::Uuid::new_v4().to_string(),"end_ordinal_exclusive":1,"end_byte_offset":20});
    fs::write(&path, native::encode(&records)).unwrap();
    r["files"] = json!([packages::file(&path, "content.md").unwrap()]);
    let id = crate::governance::capture(&f.db, &f.project, &r, &json!([path])).unwrap();
    let input = json!({"projectId":f.project["id"],"id":id,"reviewedRevision":7,"reviewedFiles":r["files"]});
    let detail = crate::governance::governance_command("draft".into(), input.clone())
        .await
        .unwrap();
    assert_eq!(detail["sessionReviewIssue"], "incomplete");
    assert_eq!(detail["files"], json!({}));
    assert_eq!(detail["before"], json!({}));
    assert_eq!(
        crate::governance::governance_command("submit-draft".into(), input)
            .await
            .unwrap_err(),
        crate::history::ANCESTOR_MISSING
    );
}

#[tokio::test]
async fn session_draft_with_only_setup_records_stays_private() {
    let mut f = Fixture::new();
    let origin = "https://example.invalid";
    super::handoff_tests::signed_in(&mut f, origin);
    crate::agent_sessions::remember_service(&f.db, origin, &json!({"teamCompactSessions":1}))
        .unwrap();
    let (mut resource, _, path) = cached_session(&f, "claude");
    fs::write(
        &path,
        native::encode(&[json!({"type":"mode","mode":"default","token":LEAKED})]),
    )
    .unwrap();
    resource["files"] = json!([packages::file(&path, "content.md").unwrap()]);
    let id = crate::governance::capture(&f.db, &f.project, &resource, &json!([path])).unwrap();
    let mut input = json!({"projectId":f.project["id"],"id":id});
    let detail = crate::governance::governance_command("draft".into(), input.clone())
        .await
        .unwrap();
    assert_eq!(detail["sessionReviewIssue"], "empty");
    assert!(!detail.to_string().contains(LEAKED));
    assert_eq!(detail["files"], json!({}));
    input["reviewedRevision"] = detail["baseRevision"].clone();
    input["reviewedFiles"] = detail["draft"]["resource"]["files"].clone();
    let error = crate::governance::governance_command("submit-draft".into(), input)
        .await
        .unwrap_err();
    assert_eq!(error, crate::private_cloud::NO_CONVERSATION);
    let saved = &db::rows(&f.db, "SELECT value FROM drafts WHERE id=?", &[&id]).unwrap()[0];
    assert!(saved["submission"].is_null());
    assert_eq!(saved["resource"]["files"], resource["files"]);

    // A previously interrupted native request must pass the same check.
    let mut frozen = saved.clone();
    resource["files"][0]["path"] = json!("session.jsonl");
    frozen["resource"] = resource.clone();
    frozen["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    frozen["submission"] = json!({"id":frozen["requestId"],"baseRevision":7,"resource":resource});
    db::upsert(
        &f.db,
        "drafts",
        &id,
        f.project["id"].as_str().unwrap(),
        &frozen,
    )
    .unwrap();
    let input = json!({"projectId":f.project["id"],"id":id,"reviewedRevision":7,"reviewedFiles":resource["files"]});
    let detail = crate::governance::governance_command("draft".into(), input.clone())
        .await
        .unwrap();
    assert_eq!(detail["sessionReviewIssue"], "empty");
    assert!(!detail.to_string().contains(LEAKED));
    let error = crate::governance::governance_command("submit-draft".into(), input)
        .await
        .unwrap_err();
    assert_eq!(error, crate::private_cloud::NO_CONVERSATION);
}
