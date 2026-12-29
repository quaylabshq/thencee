use super::*;
use crate::{
    auth,
    test_home::TestHome,
    test_http::{read_request, respond},
};
use assignment::{status, Assignment};
use std::{path::Path, time::Duration};
use tokio::{io::BufReader, net::TcpListener};

pub(super) fn claim(project: Uuid, operation: &str) -> Value {
    json!({"status":"acquired","workId":Uuid::new_v4(),"assignmentId":Uuid::new_v4(),
        "attemptId":Uuid::new_v4(),"version":1,"fence":1,"projectId":project,
        "operation":operation,"instructions":"probe-one","goal":"A bounded change",
        "steps":[{"id":"first","label":"Check this step"}]})
}

fn answer(work: &Assignment, body: &Value) -> Value {
    work.result(&json!({"messages":[{"role":"user","text":"never share prompt"},
        {"role":"assistant","text":"private progress"},{"role":"assistant","text":body.to_string()}],
        "tools":[{"detail":"private tool input"}]}))
}

#[test]
fn only_the_terminal_agent_report_and_exact_step_proof_can_leave_the_device() {
    let work: Assignment = serde_json::from_value(claim(Uuid::new_v4(), "review")).unwrap();
    let mut data = json!({"mode":"finished","summary":"Checked","evidence":"Observed","result":"Ready",
        "verdict":"approved","steps":[{"id":"first","status":"done","evidence":"One pass","detail":"private"}],
        "tool":"private","sessionId":"forged"});
    let approved = answer(&work, &data);
    assert_eq!(approved["verdict"], "approved");
    assert_eq!(approved["mode"], "finished");
    assert!(!approved.to_string().contains("private"));
    assert!(approved.get("sessionId").is_none());
    for (key, bad) in [
        ("steps", json!([])),
        (
            "steps",
            json!([{"id":"another","status":"done","evidence":"ok"}]),
        ),
        (
            "steps",
            json!([{"id":"first","status":"done","evidence":""}]),
        ),
        ("verdict", Value::Null),
        ("summary", json!("x".repeat(2001))),
        ("evidence", json!("[REDACTED]")),
        ("mode", json!("running")),
    ] {
        let mut forged = data.clone();
        forged[key] = bad;
        assert_eq!(answer(&work, &forged)["mode"], "blocked");
    }
    data["mode"] = json!("waiting");
    assert_eq!(answer(&work, &data)["mode"], "blocked");
    data["question"] = json!("Proceed?");
    assert_eq!(
        answer(&work, &data),
        json!({"summary":"Checked","mode":"waiting","question":"Proceed?"})
    );
}

#[test]
fn direct_requests_are_unchanged_and_local_routes_cannot_forward_device_fields() {
    let id = Uuid::new_v4();
    let mut start = json!({"action":"start","messageId":Uuid::new_v4(),"workerId":id,
        "requestId":Uuid::new_v4(),"goal":"Check","expectedRevision":1});
    assert_eq!(super::super::work_action(&start).unwrap(), start);
    start["routing"] = json!("local");
    assert!(super::super::work_action(&start).is_err());
    start["operation"] = json!("test");
    start["executorIds"] = json!([id]);
    assert!(super::super::work_action(&start).is_err());
    start["orchestrationVersion"] = json!(1);
    start["deviceKey"] = json!("forged");
    let route = super::super::work_action(&start).unwrap();
    assert_eq!(route["orchestrationVersion"], 1);
    assert_eq!(route["operation"], "test");
    assert!(route.get("deviceKey").is_none());
    start["operation"] = json!("publish");
    assert!(super::super::work_action(&start).is_err());
}

pub(super) fn signed_in(root: &Path, origin: &str) -> (Scope, Uuid) {
    guest_project(root, origin, Uuid::new_v4(), Uuid::new_v4())
}

fn guest_project(root: &Path, origin: &str, owner: Uuid, id: Uuid) -> (Scope, Uuid) {
    crate::test_support::install_memory_keychain();
    let account = owner.to_string();
    db::set(&db::open().unwrap(), "config", &json!({"apiUrl":origin})).unwrap();
    auth::test_session(&json!({"user":{"id":account},"access_token":account,"refresh_token":"unused","expires_in":3600})).unwrap();
    let cache = db::CacheScope::current().unwrap();
    let db = cache.open().unwrap();
    db::upsert(&db,"projects",&id.to_string(),&id.to_string(),
        &json!({"id":id,"name":"Loopback","path":root,"folderIdentity":indexer::folder_identity(root).unwrap(),"role":"owner"})).unwrap();
    (
        Scope {
            account,
            origin: origin.into(),
            profile: cache.account_scope_digest().unwrap(),
        },
        id,
    )
}

fn selection(project: Uuid, provider: &str) -> Value {
    json!({"confirmed":true,"provider":provider,"name":"Local agent","projectId":project,
        "operations":["implement","review","correct","test"]})
}

#[cfg(unix)]
fn fixture() -> (TestHome, Scope, Uuid) {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let bin = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink("/usr/bin/true", bin.join("claude")).unwrap();
    let root = home.create_project();
    let (scope, project) = signed_in(&root, "http://127.0.0.1:1");
    (home, scope, project)
}

#[cfg(unix)]
#[test]
fn owner_scope_checkout_consent_and_writer_lock_are_required_for_execution() {
    let (_home, scope, project) = fixture();
    for (field, value) in [
        ("confirmed", json!(false)),
        ("provider", json!("coordinator")),
        ("operations", json!(["publish"])),
        ("sourceId", json!("unrelated")),
        ("projectId", json!(Uuid::new_v4())),
    ] {
        let mut input = selection(project, "claude");
        input[field] = value;
        assert!(scope.change(true, &input).is_err());
    }
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    assert!(grant.checkout(&scope).is_ok());
    let owner = assignment::reserve(&grant.folder, Operation::Implement).unwrap();
    assert!(assignment::reserve(&grant.folder, Operation::Correct).is_err());
    assert!(assignment::reserve(&grant.folder, Operation::Review).is_err());
    drop(owner);
    let _review = assignment::reserve(&grant.folder, Operation::Review).unwrap();
    assert!(assignment::reserve(&grant.folder, Operation::Investigate).is_ok());
    assert!(assignment::reserve(&grant.folder, Operation::Implement).is_err());
    let view = scope.view().unwrap().to_string();
    assert!(
        !view.contains("deviceKey") && !view.contains("profile") && !view.contains("requestId")
    );
    std::fs::rename(&grant.folder.root, grant.folder.root.with_file_name("old")).unwrap();
    std::fs::create_dir(&grant.folder.root).unwrap();
    assert!(grant.checkout(&scope).is_err());
    let disabled = scope
        .change(false, &json!({"executorId":grant.id}))
        .unwrap();
    assert!(!disabled.enabled);
    assert!(grant.check(&scope).is_err());
    db::guest().unwrap();
    assert!(scope.view().is_err());
}

#[cfg(unix)]
#[test]
fn only_bound_sessions_resume_and_uncertain_turns_reconcile_without_resending() {
    let (_home, scope, project) = fixture();
    let mut grant = scope.change(true, &selection(project, "claude")).unwrap();
    let db = scope.db().unwrap();
    let mut work: Assignment = serde_json::from_value(claim(project, "implement")).unwrap();
    let id = Uuid::new_v4().to_string();
    work.session_id = Some(id.clone());
    assert!(work.validate(&grant, &db).is_err());
    work.bind(&grant, &scope, &id).unwrap();
    work.validate(&grant, &db).unwrap();
    work.operation = Operation::Correct;
    work.assignment_id = Uuid::new_v4();
    work.validate(&grant, &db).unwrap();
    work.operation = Operation::Review;
    assert!(work.validate(&grant, &db).is_err());
    work.operation = Operation::Implement;
    work.work_id = Uuid::new_v4();
    assert!(work.validate(&grant, &db).is_err());
    grant
        .save(
            &scope,
            work.report(Some(&id), status("running", "Working.")),
        )
        .unwrap();
    let mut recovered = scope.grants().unwrap().pop().unwrap();
    assert_eq!(grant.pending, recovered.pending);
    recovered
        .acknowledge(&scope, &json!({"status":"running","version":3}))
        .unwrap();
    assert_eq!(recovered.pending["mode"], "blocked");
    assert_eq!(recovered.pending["version"], 3);
    assert_ne!(grant.pending["requestId"], recovered.pending["requestId"]);
    assert!(grant.save(&scope, Value::Null).is_err());
    recovered
        .acknowledge(&scope, &json!({"status":"stale"}))
        .unwrap();
    assert!(scope.grants().unwrap()[0].pending.is_null());
}

#[tokio::test]
async fn an_older_service_gets_no_new_commands() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, _) = signed_in(
        &home.create_project(),
        &format!("http://{}", listener.local_addr().unwrap()),
    );
    let server = tokio::spawn(crate::test_http::serve(
        listener,
        vec![(
            "GET /v2/inbox-workers",
            Value::Null,
            200,
            json!({"experimental":true,"workers":[]}),
        )],
    ));
    assert!(scope.supported().await.is_err());
    server.await.unwrap();
}

fn isolated_workspace() -> PathBuf {
    let root = std::env::current_dir().unwrap();
    let home = db::home().unwrap();
    assert_eq!(home, root.parent().unwrap().join("home"));
    assert!(root.starts_with(Path::new("/tmp").canonicalize().unwrap()));
    assert!(native::codex_home().unwrap().starts_with(&home));
    assert!(native::claude_home().unwrap().starts_with(&home));
    assert_eq!(std::env::var("ANTHROPIC_API_KEY").unwrap(), "local-fixture");
    assert!(std::env::var("ANTHROPIC_BASE_URL")
        .unwrap()
        .starts_with("http://127.0.0.1:"));
    let config =
        std::fs::read_to_string(native::codex_home().unwrap().join("config.toml")).unwrap();
    assert!(config.contains("base_url = \"http://127.0.0.1:"));
    root
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires a disposable service, isolated test home and loopback inference"]
async fn installed_service() {
    let root = isolated_workspace();
    let origin = std::env::var("TEST_API").unwrap();
    assert!(origin.starts_with("http://127.0.0.1:"));
    let uuid = |key: &str| Uuid::parse_str(&std::env::var(key).unwrap()).unwrap();
    let (scope, project) =
        guest_project(&root, &origin, uuid("TEST_ACCOUNT"), uuid("TEST_PROJECT"));
    let scope = Arc::new(scope);
    for provider in ["codex", "claude"] {
        let mut input = selection(project, provider);
        input["name"] = json!(provider);
        input["operations"] = json!(if provider == "claude" {
            vec!["investigate", "review"]
        } else {
            vec!["investigate", "implement", "test", "correct", "review"]
        });
        super::super::run(
            "enableExecutor",
            &scope.account,
            &origin,
            &input,
            InboxClient::Desktop,
        )
        .await
        .unwrap();
    }
    tokio::time::timeout(Duration::from_secs(225), async {
        let parent=root.parent().unwrap();
        while !parent.join("done").exists() {
            if parent.join("restart").exists() && !parent.join("restarted").exists() {
                disconnect();
                for saved in scope.grants().unwrap() {
                    start(scope.clone(), saved).unwrap();
                }
                std::fs::write(parent.join("restarted"),"ok").unwrap();
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
            let view = scope.view().unwrap();
            for row in view["executors"].as_array().unwrap() {
                assert_ne!(row["state"], "blocked");
                if row["state"] == "approval" {
                    assert!(row["approval"]["description"].as_str().unwrap().contains("fixture.txt"));
                    command("executorApproval",&scope.account,&scope.origin,&json!({"executorId":row["id"],"approvalId":row["approval"]["id"],"allow":true})).await.unwrap();
                }
            }
        }
    }).await.unwrap();
    disconnect();
    let db = scope.db().unwrap();
    let entries = indexer::discover(
        &db,
        &crate::governance::project(&db, &project.to_string()).unwrap(),
        "session",
    )
    .unwrap();
    let bindings=db::rows(&db,"SELECT json_object('id', substr(key, -36),'grant',value) FROM meta WHERE key GLOB 'inbox-assignment:*'",&[]).unwrap();
    println!(
        "{} indexed owner sessions for {} assignment links",
        entries.len(),
        bindings.len()
    );
    assert_eq!(bindings.len(), 8);
    for row in bindings {
        let grant: Value = serde_json::from_str(row["grant"].as_str().unwrap()).unwrap();
        let link=scope.session(&json!({"projectId":project,"executorId":grant["executor"],"assignmentId":row["id"],"sessionId":grant["session"]})).unwrap();
        assert!(entries
            .iter()
            .any(|e| e["resource"]["resourceId"] == link["resourceId"]));
    }
    assert_eq!(
        std::fs::read_to_string(root.join("fixture.txt")).unwrap(),
        "corrected change"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires installed native providers, an isolated test home and loopback inference"]
async fn installed_executor() {
    let root = isolated_workspace();
    let provider = std::env::var("TEST_PROVIDER").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(&root, &format!("http://{}", listener.local_addr().unwrap()));
    let scope = Arc::new(scope);
    let grant = scope.change(true, &selection(project, &provider)).unwrap();
    let executor_id = grant.id;
    let mut data = claim(project, "implement");
    let mut session = Value::Null;
    let mut seen = 0usize;
    let mut completed = 0;
    let mut device = Value::Null;
    start(scope.clone(), grant).unwrap();
    let exercise = async {
        let mut streams = vec![];
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(stream);
            let (route, request) = read_request(&mut socket).await;
            if route == "GET /v2/inbox-workers" {
                respond(
                    socket,
                    200,
                    &json!({"experimental":true,"orchestrationVersion":1}),
                )
                .await;
                continue;
            }
            if route == "POST /v2/inbox-workers/events" {
                use tokio::io::AsyncWriteExt;
                assert_eq!(request["executorId"], json!(executor_id));
                assert!(request["deviceKey"] == device);
                socket.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: ready\n\n").await.unwrap();
                streams.push(socket);
                continue;
            }
            assert_eq!(route, "POST /v2/inbox-workers");
            assert_eq!(request["executorId"], json!(executor_id));
            if device.is_null() {
                device = request["deviceKey"].clone();
            }
            assert!(device.is_string() && request["deviceKey"] == device);
            let response = match request["action"].as_str().unwrap() {
                "registerExecutor" => json!({"ok":true,"id":executor_id}),
                "pollExecutor" => {
                    assert_eq!(seen, completed);
                    seen += 1;
                    data["attemptId"] = json!(Uuid::new_v4());
                    data["fence"] = json!(seen);
                    data["version"] = json!(seen * 4);
                    match seen {
                        1 => (),
                        2 => {
                            data["answer"] = json!("probe-approved");
                            data["sessionId"] = session.clone();
                        }
                        3 => {
                            data["assignmentId"] = json!(Uuid::new_v4());
                            data["operation"] = json!("correct");
                            data["answer"] = Value::Null;
                        }
                        4 | 5 => {
                            data["assignmentId"] = json!(Uuid::new_v4());
                            data["operation"] = json!(if seen == 4 { "test" } else { "review" });
                            data["sessionId"] = Value::Null;
                        }
                        _ => panic!("A session ran twice"),
                    }
                    data.clone()
                }
                "reportExecutor" => {
                    let mode = request["mode"].as_str().unwrap();
                    assert_eq!(request["attemptId"], data["attemptId"]);
                    assert_ne!(mode, "failed", "Native start failed at turn {seen}");
                    assert_ne!(
                        mode, "blocked",
                        "Native turn {seen} blocked: {}",
                        request["summary"]
                    );
                    assert!(request["sessionId"].is_string());
                    if seen == 1 {
                        session = request["sessionId"].clone();
                    }
                    if seen <= 3 {
                        assert_eq!(request["sessionId"], session);
                    } else {
                        assert_ne!(request["sessionId"], session);
                    }
                    if mode != "running" {
                        completed += 1;
                        assert_eq!(mode, if seen == 1 { "waiting" } else { "finished" });
                        if seen == 5 {
                            assert_eq!(request["verdict"], "approved");
                        }
                    }
                    json!({"status":mode,"version":request["version"].as_u64().unwrap()+1})
                }
                _ => panic!("Unknown executor action"),
            };
            respond(socket, 200, &response).await;
            if completed == 5 {
                break;
            }
        }
    };
    let approve = async {
        loop {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let view = scope.view().unwrap();
            let row = &view["executors"][0];
            assert_ne!(row["state"], "blocked");
            if row["state"] == "approval" {
                let id = &row["approval"]["id"];
                assert!(row["approval"]["description"]
                    .as_str()
                    .unwrap()
                    .contains("fixture.txt"));
                command(
                    "executorApproval",
                    &scope.account,
                    &scope.origin,
                    &json!({"executorId":executor_id,"approvalId":id,"allow":true}),
                )
                .await
                .unwrap();
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(60), async {
        tokio::select! {_ = exercise =>(),_ = approve=>unreachable!()}
    })
    .await
    .unwrap();
    disconnect();
    assert_eq!(
        std::fs::read_to_string(root.join("fixture.txt")).unwrap(),
        "reviewed change"
    );
}

#[test]
fn decisions_accept_optional_distinct_choices_and_known_recommendations() {
    let work: Assignment = serde_json::from_value(claim(Uuid::new_v4(), "implement")).unwrap();
    let mut result = json!({"mode":"waiting","summary":"Waiting for a decision",
        "prompt":{"kind":"decision","title":"Proceed?","options":["Go","Hold"],"recommended":"Go","hidden":"private"}});
    let approved = answer(&work, &result);
    assert_eq!(approved["prompt"]["options"], json!(["Go", "Hold"]));
    assert_eq!(approved["question"], "Proceed?");
    assert!(!approved.to_string().contains("private"));
    for (key, bad) in [
        ("kind", json!("access")),
        ("title", json!("x".repeat(201))),
        ("recommended", json!("Unknown")),
        ("options", json!(["Go", " Go "])),
        (
            "options",
            json!(["Go", "1", "2", "3", "4", "5", "6", "7", "8"]),
        ),
    ] {
        let mut invalid = result.clone();
        invalid["prompt"][key] = bad;
        assert_eq!(answer(&work, &invalid)["mode"], "blocked");
    }
    result["prompt"]["recommended"] = Value::Null;
    assert_eq!(answer(&work, &result)["mode"], "waiting");
}

#[cfg(unix)]
#[test]
fn only_the_bound_owner_can_resolve_an_indexed_session_even_after_disable() {
    let (_home, scope, project) = fixture();
    let mut grant = scope.change(true, &selection(project, "claude")).unwrap();
    let work: Assignment = serde_json::from_value(claim(project, "implement")).unwrap();
    let session = Uuid::new_v4().to_string();
    work.bind(&grant, &scope, &session).unwrap();
    let db = scope.db().unwrap();
    let input = json!({"executorId":grant.id,"assignmentId":work.assignment_id,"sessionId":session,"projectId":project});
    assert!(scope.session(&input).is_err());
    let mut source = crate::governance::project(&db, &project.to_string()).unwrap();
    assert!(!indexer::session_eligible(&db, &source, "claude", &session).unwrap());
    source["catalogOnly"] = json!(true);
    assert!(indexer::session_eligible(&db, &source, "claude", &session).unwrap());
    let id = indexer::agent_session_id(
        &db,
        &source,
        "claude",
        &session,
        &format!("claude/{session}"),
    )
    .unwrap();
    let mut entry = json!({"resource":{"resourceId":id,"kind":"session","nativeSession":true,"source":"claude",
        "logicalPath":format!("claude/{session}"),"files":[]},"nativeId":session,"owner":scope.account,
        "path":source["path"],"folderIdentity":source["folderIdentity"]});
    let publish = |entry: &Value| {
        db::upsert(&db, "local_resources", &id, &project.to_string(), entry).unwrap()
    };
    publish(&entry);
    assert_eq!(scope.session(&input).unwrap(), json!({"resourceId":id}));
    for key in ["executorId", "assignmentId", "sessionId", "projectId"] {
        let mut forged = input.clone();
        forged[key] = json!(Uuid::new_v4());
        assert!(scope.session(&forged).is_err());
    }
    grant.save(&scope, Value::Null).unwrap();
    let mut old = scope.change(false, &input).unwrap();
    old.save(&scope, Value::Null).unwrap();
    let new = scope.change(true, &selection(project, "claude")).unwrap();
    assert_ne!(new.id, old.id);
    assert_eq!(scope.session(&input).unwrap()["resourceId"], id);
    entry["resource"]["source"] = json!("codex");
    publish(&entry);
    assert!(scope.session(&input).is_err());
    entry["resource"]["source"] = json!("claude");
    entry["owner"] = json!(Uuid::new_v4());
    publish(&entry);
    assert!(scope.session(&input).is_err());
    db::set(&db, "user", &json!(Uuid::new_v4())).unwrap();
    assert!(!indexer::session_eligible(&db, &source, "claude", &session).unwrap());
    assert!(scope.session(&input).is_err());
}

#[cfg(unix)]
#[test]
fn snapshot_compares_untracked_contents_across_roots_and_rejects_oversized_inputs() {
    use std::fs;
    let home = tempfile::tempdir().unwrap();
    let checkout = |name: &str| {
        let root = home.path().join(name);
        fs::create_dir_all(root.join("src")).unwrap();
        let root = root.canonicalize().unwrap();
        fs::write(root.join(".gitignore"), "ignored/\nnode_modules/\n").unwrap();
        fs::write(root.join("src/main.rs"), "one").unwrap();
        Folder {
            identity: indexer::folder_identity(&root).unwrap(),
            root,
        }
    };
    let original = checkout("first");
    let other = checkout("second");
    let digest = snapshot::capture(&original).unwrap();
    assert_eq!(digest.len(), 64);
    assert_eq!(digest, snapshot::capture(&other).unwrap());
    for dir in [".git", "ignored", "node_modules"] {
        fs::create_dir_all(other.root.join(dir)).unwrap();
        fs::write(other.root.join(dir).join("data"), "ignored").unwrap();
    }
    for secret in [
        ".env",
        "credentials.json",
        ".credentials",
        "secrets.prod.json",
        "app.secrets.yaml",
        "password.txt",
        "database-password.txt",
        "private.key",
    ] {
        fs::write(other.root.join(secret), "private").unwrap();
    }
    std::os::unix::fs::symlink(&original.root, other.root.join("link")).unwrap();
    assert_eq!(digest, snapshot::capture(&other).unwrap());
    for name in [
        "auth/credentials.rs",
        "internal/server/handoff_secrets.go",
        "secrets/config.rs",
        "src/credentials/index.ts",
        "src/password/validate.rs",
        "password.ts",
        "deploy/build/compose.yml",
    ] {
        let path = other.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let before = snapshot::capture(&other).unwrap();
        fs::write(&path, "source").unwrap();
        assert_ne!(before, snapshot::capture(&other).unwrap());
    }
    use std::os::unix::fs::PermissionsExt;
    let path = other.root.join("src/main.rs");
    let before = snapshot::capture(&other).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    assert_ne!(before, snapshot::capture(&other).unwrap());
    fs::write(other.root.join("src/added.rs"), "untracked").unwrap();
    assert_ne!(digest, snapshot::capture(&other).unwrap());
    fs::write(original.root.join("src/main.rs"), "two").unwrap();
    assert_ne!(digest, snapshot::capture(&original).unwrap());
    fs::File::create(other.root.join("large.bin"))
        .unwrap()
        .set_len(65 * 1024 * 1024)
        .unwrap();
    assert!(snapshot::capture(&other).is_err());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn offline_pause_preserves_identity_and_replays_only_unconfirmed_mutations() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let bin = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink("/usr/bin/true", bin.join("claude")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(
        &home.create_project(),
        &format!("http://{}", listener.local_addr().unwrap()),
    );
    let scope = Arc::new(scope);
    let input = selection(project, "claude");
    let grant = scope.change(true, &input).unwrap();
    let disabled = scope
        .change(false, &json!({"executorId":grant.id}))
        .unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.pending, grant.pending);
    assert!(scope.change(true, &input).is_err());
    start(scope.clone(), disabled).unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut previous = None;
        let mut registered = false;
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(stream);
            let (route, request) = read_request(&mut socket).await;
            if route == "GET /v2/inbox-workers" {
                respond(
                    socket,
                    200,
                    &json!({"experimental":true,"orchestrationVersion":1}),
                )
                .await;
                continue;
            }
            assert_eq!(route, "POST /v2/inbox-workers");
            assert_eq!(request["executorId"], json!(grant.id));
            let reply = json!({"ok":true,"id":grant.id});
            if !registered {
                assert_eq!(request["action"], "registerExecutor");
                assert_eq!(request["requestId"], grant.pending["requestId"]);
                registered = true;
            } else {
                assert_eq!(request["action"], "pauseExecutor");
                assert!(scope.change(true, &input).is_err());
                if let Some(last) = previous {
                    assert!(last == request);
                    respond(socket, 200, &reply).await;
                    break;
                }
                previous = Some(request);
                continue;
            }
            respond(socket, 200, &reply).await;
        }
        while !scope.grants().unwrap()[0].pending.is_null() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_ne!(scope.change(true, &input).unwrap().id, grant.id);
    disconnect();
}

#[cfg(unix)]
mod dispatch;
#[cfg(unix)]
mod runner;

struct Interruption {
    executor: Uuid,
    saved: Option<(Uuid, Uuid, String)>,
}

static INTERRUPTION: Mutex<Option<Interruption>> = Mutex::new(None);

// Exercise the durable preparing journal after the provider has created a
// session and before the first input. Only the opt-in loopback test arms it.
pub(super) fn interrupt_once(executor: Uuid, work: &Assignment, runtime: Option<&Runtime>) -> bool {
    let mut guard = INTERRUPTION.lock().unwrap();
    let Some(state) = guard.as_mut().filter(|s| s.executor == executor) else {
        return false;
    };
    let session = runtime.unwrap().native_id();
    if let Some((assignment, attempt, original)) = &state.saved {
        if *assignment == work.assignment_id {
            assert_eq!(work.attempt_id, *attempt);
            if session == original {
                eprintln!("Recovered the original empty session and attempt before delivery.");
            } else {
                eprintln!("Restored the original unsubmitted attempt on a fresh thread.");
            }
            *guard = None;
        }
        return false;
    }
    state.saved = Some((work.assignment_id, work.attempt_id, session.to_owned()));
    eprintln!("Simulating an interruption after binding and before delivery.");
    true
}

/// Opt-in integration harness. Each invocation needs a new disposable account
/// on the local test service, an isolated app profile and a signed-in CLI.
/// Never approve a permission prompt or open a user project from this test.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires explicit subscription approval and a disposable loopback service"]
async fn installed_dispatch() {
    assert_eq!(std::env::var("TEST_INBOX_SUBSCRIPTION").as_deref(), Ok("1"));
    let root = std::env::current_dir().unwrap();
    let parent = root.parent().unwrap();
    assert!(root.starts_with(Path::new("/tmp").canonicalize().unwrap()));
    assert_eq!(db::home().unwrap(), parent.join("home"));
    assert_eq!(root, parent.join("workspace"));
    assert!(!parent.join("done").exists());
    assert!(std::env::var_os("CODEX_HOME").is_some());
    let origin = std::env::var("TEST_API").unwrap();
    let port: u16 = origin
        .strip_prefix("http://127.0.0.1:")
        .unwrap()
        .parse()
        .unwrap();
    assert_ne!(port, 0);
    let uuid = |key: &str| Uuid::parse_str(&std::env::var(key).unwrap()).unwrap();
    let (scope, project) =
        guest_project(&root, &origin, uuid("TEST_ACCOUNT"), uuid("TEST_PROJECT"));
    let scope = Arc::new(scope);
    let mut request = json!({"agentId":Uuid::new_v4(),"environmentId":Uuid::new_v4(),
        "kind":"local","provider":"codex","mode":"runner","name":"Local runner",
        "environmentName":"Test device","confirmed":true,"agentVersion":1});
    let executor = Uuid::new_v4();
    if std::env::var("TEST_INTERRUPT_PREPARE").as_deref() == Ok("1") {
        *INTERRUPTION.lock().unwrap() = Some(Interruption {
            executor,
            saved: None,
        });
    }
    for action in ["connectAgent", "verifyAgent", "grantAgent"] {
        request["action"] = json!(action);
        request["requestId"] = json!(Uuid::new_v4());
        if action == "grantAgent" {
            request["executorId"] = json!(executor);
            request["projectId"] = json!(project);
            request["operations"] =
                json!(["implement", "investigate", "review", "test", "correct"]);
            request["allowWorktree"] = json!(std::env::var("TEST_WORKTREES").as_deref() == Ok("1"));
        }
        super::super::run(
            "agent",
            &scope.account,
            &origin,
            &request,
            InboxClient::Desktop,
        )
        .await
        .unwrap();
    }
    let mut open = std::env::var("TEST_OPEN_SESSION").as_deref() == Ok("1");
    tokio::time::timeout(Duration::from_secs(600), async {
        while !parent.join("done").exists() {
            if open && parent.join("open").is_file() {
                let selected: Value = serde_json::from_slice(&std::fs::read(parent.join("open")).unwrap()).unwrap();
                let link = json!({"agentVersion":1,"assignmentId":selected["assignmentId"],"sessionId":selected["sessionId"],
                    "projectId":project,"executorId":executor});
                let mut forged = link.clone();
                forged["sessionId"] = json!(Uuid::new_v4());
                assert!(super::super::run("openExecutorSession",&scope.account,&origin,&forged,InboxClient::Desktop).await.is_err());
                let result = super::super::run("openExecutorSession",&scope.account,&origin,&link,InboxClient::Desktop).await.unwrap();
                assert_eq!(result["opened"], true);
                open=false;
                std::fs::write(parent.join("opened"),"ok").unwrap();
            }
            if parent.join("restart").exists() && !parent.join("restarted").exists() {
                disconnect();
                for saved in scope.grants().unwrap() {
                    start(scope.clone(), saved).unwrap();
                }
                std::fs::write(parent.join("restarted"), "ok").unwrap();
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
            let view = scope.view().unwrap();
            let row = &view["executors"][0];
            assert_ne!(row["state"], "approval", "Test task requested permission");
            assert_ne!(
                row["state"], "blocked",
                "Runner unavailable: {}",
                row["summary"]
            );
            if row["state"] == "ready" && !parent.join("ready").exists() {
                std::fs::write(parent.join("ready"), executor.to_string()).unwrap();
            }
        }
    })
    .await
    .unwrap();
    assert!(INTERRUPTION.lock().unwrap().is_none());
    disconnect();
}
