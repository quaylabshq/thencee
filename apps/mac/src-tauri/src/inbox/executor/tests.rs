use super::*;
use crate::{
    auth,
    test_home::TestHome,
    test_http::{read_request, respond},
};
use assignment::{status, Assignment, AssignmentOperation};
use std::{path::Path, time::Duration};
use tokio::{io::BufReader, net::TcpListener};

pub(super) fn claim(project: Uuid, operation: &str) -> Value {
    json!({"status":"acquired","workId":Uuid::new_v4(),"assignmentId":Uuid::new_v4(),
        "attemptId":Uuid::new_v4(),"version":1,"fence":1,"projectId":project,
        "operation":operation,"instructions":"probe-one","goal":"A bounded change",
        "steps":[{"id":"first","label":"Check this step"}]})
}

fn answer(work: &Assignment, body: &Value) -> Value {
    response(work, &body.to_string())
}

fn response(work: &Assignment, text: &str) -> Value {
    work.result(
        &json!({"messages":[{"role":"user","text":"never share prompt"},
        {"role":"assistant","text":"private progress"},{"role":"assistant","text":text}],
        "tools":[{"detail":"private tool input"}]}),
    )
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
fn only_thread_delegation_routes_clarifications_to_the_coordinator() {
    let mut packet = claim(Uuid::new_v4(), "investigate");
    packet["coordinated"] = json!(true);
    let legacy: Assignment = serde_json::from_value(packet.clone()).unwrap();
    assert!(!legacy.inbox_thread);
    assert!(!legacy.prompt().unwrap().contains("ask the coordinator"));
    assert!(legacy
        .prompt()
        .unwrap()
        .contains("Return one final JSON object"));
    assert_eq!(response(&legacy, "Which format?")["mode"], "blocked");

    packet["inboxThread"] = json!(true);
    let with_checklist: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let context = with_checklist.prompt().unwrap();
    assert!(context.contains(r#""checklist":["Check this step"]"#));
    assert!(!context.contains("first") && !context.contains("evidence"));
    packet.as_object_mut().unwrap().remove("steps");
    let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let prompt = work.prompt().unwrap();
    assert!(work.inbox_thread && work.access() == AssignmentAccess::Read);
    assert!(prompt.contains("[QUESTION]") && prompt.contains("[BLOCKED]"));
    assert!(!prompt.contains("checklist"));
    assert!(!prompt.contains("evidence") && !prompt.contains("steps"));
    let reply = work.report(Some("session"), response(&work, "Which format?"));
    assert_eq!(reply["result"], "Which format?");
    assert!(reply.get("prompt").is_none());
    packet["sessionId"] = reply["sessionId"].clone();
    packet["answer"] = json!("plain text");
    let resumed: Assignment = serde_json::from_value(packet).unwrap();
    assert_eq!(resumed.session_id.as_deref(), Some("session"));
    assert!(resumed
        .prompt()
        .unwrap()
        .contains(r#""answer":"plain text""#));
}

#[test]
fn inbox_thread_replies_keep_text_and_leave_classification_to_the_service() {
    let mut packet = claim(Uuid::new_v4(), "review");
    packet["inboxThread"] = json!(true);
    packet.as_object_mut().unwrap().remove("steps");
    let work: Assignment = serde_json::from_value(packet).unwrap();
    for text in [
        "    indented code\n\n**Summary**\n* item\n",
        "Which version should I use?",
        "[QUESTION] Which data source?",
        "[BLOCKED] Missing input.",
        "I cannot continue without the file.",
        "```json\n{bad\n```",
        r#"{"example":"valid data"}"#,
        r#"{"mode":"waiting","prompt":"Which folder?"}"#,
        r#"{"mode":"waiting","prompt":{"kind":"question","text":"Which folder?"}}"#,
    ] {
        assert_eq!(
            response(&work, text),
            json!({"mode":"finished","summary":text.trim(),"result":text})
        );
    }
    for text in ["", "   ", "[REDACTED]", "token=private"] {
        assert_eq!(response(&work, text)["mode"], "blocked");
    }
    let max = "界".repeat(65_536);
    let report = response(&work, &max);
    assert_eq!(report["result"], max);
    assert_eq!(report["summary"], "界".repeat(2000));
    let long = work.report(Some("same"), response(&work, &(max + "!")));
    let result = long["result"].as_str().unwrap();
    assert!(result.starts_with(&"界".repeat(65_500)));
    assert!(result.ends_with("[Truncated. See worker session.]"));
    assert!(result.chars().count() <= 65_536);
    assert_eq!(long["sessionId"], "same");
    let decision = json!({"mode":"waiting","summary":"Needs a choice","prompt":{
        "kind":"decision","title":"Choose one","options":["a","b"]}});
    let waiting = answer(&work, &decision);
    assert_eq!(waiting["mode"], "waiting");
    assert_eq!(waiting["prompt"], decision["prompt"]);
    assert!(waiting.get("result").is_none());
    let malformed =
        json!({"mode":"waiting","prompt":{"kind":"decision","title":"Private details"}});
    let rejected = answer(&work, &malformed);
    assert_eq!(rejected["mode"], "blocked");
    assert!(!rejected.to_string().contains("Private details"));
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
    fixture_at("http://127.0.0.1:1")
}

#[cfg(unix)]
fn fixture_at(origin: &str) -> (TestHome, Scope, Uuid) {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let bin = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink("/usr/bin/true", bin.join("claude")).unwrap();
    let root = home.create_project();
    let (scope, project) = signed_in(&root, origin);
    (home, scope, project)
}

#[cfg(unix)]
#[test]
fn inbox_tasks_use_existing_permissions_and_resume_after_a_normal_reply() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let db = scope.db().unwrap();
    let mut packet = claim(project, "task");
    packet.as_object_mut().unwrap().remove("steps");
    packet["instructions"] = json!("Draft the launch announcement.");
    packet["inboxThread"] = json!(true);
    for (approved, expected) in [
        (json!(["implement"]), AssignmentAccess::Edit),
        (json!(["review"]), AssignmentAccess::Read),
        (json!(["test"]), AssignmentAccess::Test),
        (json!(["correct", "test"]), AssignmentAccess::EditAndTest),
    ] {
        packet["approvedOperations"] = approved;
        let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
        work.validate(&grant, &db).unwrap();
        assert!(work.access() == expected);
    }
    let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let prompt = work.prompt().unwrap();
    assert!(prompt.contains("Draft the launch announcement."));
    for term in [
        "Never delegate",
        "Inspect only",
        "evidence",
        "steps",
        "JSON",
    ] {
        assert!(!prompt.contains(term));
    }
    for (input, suffix) in [
        (" ", ""),
        ("  Use British English.  ", "\n\nUse British English."),
    ] {
        packet["workerInstruction"] = json!(input);
        let customized: Assignment = serde_json::from_value(packet.clone()).unwrap();
        assert_eq!(customized.prompt().unwrap(), format!("{prompt}{suffix}"));
    }
    let id = Uuid::new_v4().to_string();
    work.bind(&grant, &scope, &id).unwrap();
    let reply = work.report(Some(&id), response(&work, "Already done."));
    assert_eq!(reply["mode"], "finished");
    assert_eq!(reply["result"], "Already done.");
    packet["sessionId"] = reply["sessionId"].clone();
    packet["assignmentId"] = json!(Uuid::new_v4());
    packet["answer"] = json!("Include tomorrow's date.");
    let resumed: Assignment = serde_json::from_value(packet.clone()).unwrap();
    resumed.validate(&grant, &db).unwrap();
    assert!(resumed.prompt().unwrap().ends_with("Use British English."));
    assert!(resumed
        .prompt()
        .unwrap()
        .contains("Include tomorrow's date."));
    for (key, value) in [
        ("sessionId", json!(Uuid::new_v4())),
        ("workId", json!(Uuid::new_v4())),
        ("projectId", json!(Uuid::new_v4())),
        ("inboxThread", json!(false)),
        ("approvedOperations", Value::Null),
        ("approvedOperations", json!([])),
        ("approvedOperations", json!(["review", "investigate"])),
    ] {
        let mut invalid = packet.clone();
        invalid[key] = value;
        let invalid: Assignment = serde_json::from_value(invalid).unwrap();
        assert!(invalid.validate(&grant, &db).is_err(), "{key}");
    }
    let mut invalid = selection(project, "claude");
    invalid["operations"] = json!(["task"]);
    assert!(scope.change(true, &invalid).is_err());
}

#[cfg(unix)]
#[test]
fn private_general_work_uses_approved_access_and_custom_instruction() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let db = scope.db().unwrap();
    let mut packet = claim(project, "task");
    packet["steps"] = json!([]);
    packet["approvedOperations"] = json!(["implement", "test"]);
    packet["workerInstruction"] = json!("Use short sentences.");
    let assignment: Assignment = serde_json::from_value(packet.clone()).unwrap();
    assignment.validate(&grant, &db).unwrap();
    assert!(assignment.access() == AssignmentAccess::EditAndTest);
    assert!(assignment
        .prompt()
        .unwrap()
        .ends_with("Use short sentences."));
    packet["approvedOperations"] = json!(["review", "investigate"]);
    let invalid: Assignment = serde_json::from_value(packet).unwrap();
    assert!(invalid.validate(&grant, &db).is_err());
}

#[cfg(unix)]
#[test]
fn versioned_general_work_uses_one_request_and_only_approved_capabilities() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let db = scope.db().unwrap();
    let mut packet = claim(project, "task");
    packet["generalWorkVersion"] = json!(2);
    packet["coordinated"] = json!(true);
    packet.as_object_mut().unwrap().remove("steps");
    packet["workerInstruction"] = json!("Use short sentences.");
    for (approved, expected) in [
        (json!(["review"]), AssignmentAccess::Read),
        (json!(["implement"]), AssignmentAccess::Edit),
        (json!(["test"]), AssignmentAccess::Test),
        (json!(["correct", "test"]), AssignmentAccess::EditAndTest),
    ] {
        packet["approvedOperations"] = approved;
        let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
        work.validate(&grant, &db).unwrap();
        assert!(work.access() == expected);
    }
    let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let prompt = work.prompt().unwrap();
    assert!(prompt.contains("A bounded change"));
    assert!(prompt.ends_with("Use short sentences."));
    for category in ["checklist", "steps", "verdict", "evidence", "operation"] {
        assert!(!prompt.contains(category));
    }
    let finished = response(&work, "Reviewed, changed and tested the project.");
    assert_eq!(
        finished,
        json!({"mode":"finished","summary":"Reviewed, changed and tested the project.",
        "result":"Reviewed, changed and tested the project."})
    );
    assert_eq!(response(&work, "[REDACTED]")["mode"], "blocked");
    assert_eq!(
        response(&work, &"界".repeat(5000))["result"]
            .as_str()
            .unwrap()
            .chars()
            .count()
            <= 4000,
        true
    );
    assert_eq!(
        answer(
            &work,
            &json!({"mode":"waiting","summary":"Paused","question":"Continue?"})
        )["mode"],
        "waiting"
    );
    assert_eq!(
        answer(&work, &json!({"mode":"blocked","summary":"Need access"}))["mode"],
        "blocked"
    );
    for (key, invalid) in [
        ("generalWorkVersion", Value::Null),
        ("generalWorkVersion", json!(1)),
        ("operation", json!("review")),
        ("approvedOperations", Value::Null),
        ("approvedOperations", json!([])),
        ("approvedOperations", json!(["investigate"])),
        ("steps", json!([{"id":"injected","label":"Review"}])),
        ("fence", json!(0)),
        ("projectId", json!(Uuid::new_v4())),
        ("sessionId", json!(Uuid::new_v4())),
    ] {
        let mut forged = packet.clone();
        forged[key] = invalid;
        let assignment: Assignment = serde_json::from_value(forged).unwrap();
        assert!(assignment.validate(&grant, &db).is_err(), "{key}");
    }
    let id = Uuid::new_v4().to_string();
    work.bind(&grant, &scope, &id).unwrap();
    packet["sessionId"] = json!(id);
    packet["answer"] = json!("Continue.");
    let resumed: Assignment = serde_json::from_value(packet).unwrap();
    resumed.validate(&grant, &db).unwrap();
    assert!(resumed.prompt().unwrap().contains("Continue."));
}

#[cfg(unix)]
#[test]
fn inbox_threads_use_only_granted_access_and_the_bound_session() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let db = scope.db().unwrap();
    for (operation, expected) in [
        ("implement", AssignmentAccess::Edit),
        ("correct", AssignmentAccess::Edit),
        ("test", AssignmentAccess::Test),
        ("review", AssignmentAccess::Read),
    ] {
        let mut packet = claim(project, operation);
        packet["inboxThread"] = json!(true);
        packet.as_object_mut().unwrap().remove("steps");
        let work: Assignment = serde_json::from_value(packet).unwrap();
        work.validate(&grant, &db).unwrap();
        assert!(work.access() == expected);
    }
    let mut packet = claim(project, "implement");
    packet["approvedOperations"] = json!(["implement", "review", "correct", "test"]);
    let legacy: Assignment = serde_json::from_value(packet.clone()).unwrap();
    assert!(legacy.validate(&grant, &db).is_err());
    packet["inboxThread"] = json!(true);
    packet["steps"] = json!([]);
    let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
    work.validate(&grant, &db).unwrap();
    assert!(work.access() == AssignmentAccess::EditAndTest);
    let id = Uuid::new_v4().to_string();
    work.bind(&grant, &scope, &id).unwrap();
    packet["sessionId"] = json!(id);
    packet["answer"] = json!("Fix the failing check.");
    let resumed: Assignment = serde_json::from_value(packet.clone()).unwrap();
    resumed.validate(&grant, &db).unwrap();
    assert!(resumed.prompt().unwrap().contains("Fix the failing check."));
    for (key, value) in [
        ("sessionId", json!(Uuid::new_v4())),
        ("approvedOperations", json!(["implement", "investigate"])),
        ("approvedOperations", json!(["test"])),
    ] {
        let mut invalid = packet.clone();
        invalid[key] = value;
        let invalid: Assignment = serde_json::from_value(invalid).unwrap();
        assert!(invalid.validate(&grant, &db).is_err());
    }
}

#[cfg(unix)]
#[test]
fn connected_inbox_workers_can_share_a_folder_with_independent_reservations() {
    let (home, scope, project) = fixture();
    std::os::unix::fs::symlink("/usr/bin/true", home.path().join(".local/bin/codex")).unwrap();
    let claude = scope.change(true, &selection(project, "claude")).unwrap();
    let codex = scope.change(true, &selection(project, "codex")).unwrap();
    assert!(claude.folder == codex.folder);
    let mut packet = claim(project, "task");
    packet["inboxThread"] = json!(true);
    packet["approvedOperations"] = json!(["implement", "test"]);
    let work: Assignment = serde_json::from_value(packet).unwrap();
    let first = work.reserve(&claude).unwrap();
    let second = work.reserve(&codex).unwrap();
    assert!(work.reserve(&claude).is_err());
    assert!(work.reserve(&codex).is_err());
    drop(first);
    assert!(work.reserve(&claude).is_ok());
    assert!(work.reserve(&codex).is_err());
    drop(second);
    assert!(work.reserve(&codex).is_ok());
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
    let owner = assignment::reserve(&grant.folder, Operation::Implement.access()).unwrap();
    assert!(assignment::reserve(&grant.folder, Operation::Correct.access()).is_err());
    assert!(assignment::reserve(&grant.folder, Operation::Review.access()).is_err());
    drop(owner);
    let _review = assignment::reserve(&grant.folder, Operation::Review.access()).unwrap();
    assert!(assignment::reserve(&grant.folder, Operation::Investigate.access()).is_ok());
    assert!(assignment::reserve(&grant.folder, Operation::Implement.access()).is_err());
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
fn only_thread_prose_can_be_acknowledged_as_waiting_after_classification() {
    let (_home, scope, project) = fixture();
    let mut grant = scope.change(true, &selection(project, "claude")).unwrap();
    let mut packet = claim(project, "implement");
    let legacy: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let proof = json!({"mode":"finished","summary":"Done","result":"Done","evidence":"Checked",
        "steps":[{"id":"first","status":"done","evidence":"Checked"}]});
    grant
        .save(
            &scope,
            legacy.report(Some("session"), answer(&legacy, &proof)),
        )
        .unwrap();
    let waiting = json!({"status":"waiting","version":2});
    assert!(grant.acknowledge(&scope, &waiting).is_err());
    grant
        .acknowledge(&scope, &json!({"status":"finished","version":2}))
        .unwrap();
    packet["inboxThread"] = json!(true);
    let work: Assignment = serde_json::from_value(packet).unwrap();
    for text in ["Which format?", "[BLOCKED] Missing input."] {
        grant
            .save(&scope, work.report(Some("session"), response(&work, text)))
            .unwrap();
        assert_eq!(grant.pending["mode"], "finished");
        assert!(grant
            .acknowledge(&scope, &json!({"status":"running"}))
            .is_err());
        grant.acknowledge(&scope, &waiting).unwrap();
        assert!(scope.grants().unwrap()[0].pending.is_null());
    }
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
    work.operation = AssignmentOperation::Scoped(Operation::Correct);
    work.assignment_id = Uuid::new_v4();
    work.validate(&grant, &db).unwrap();
    work.operation = AssignmentOperation::Scoped(Operation::Review);
    assert!(work.validate(&grant, &db).is_err());
    work.operation = AssignmentOperation::Scoped(Operation::Implement);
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

#[tokio::test]
#[ignore = "uses a signed-in subscription for one writing task and its follow-up"]
async fn subscription_writing_task() {
    let provider = std::env::var("LIVE_INBOX_SUBSCRIPTION").unwrap();
    assert!(matches!(provider.as_str(), "codex" | "claude"));
    for key in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "ORKA_TEST_HOME",
    ] {
        assert!(std::env::var_os(key).is_none());
    }
    let workspace = tempfile::tempdir().unwrap();
    let account = probe::account(&provider).await.unwrap();
    let venue = format!("Cedar{:08x}", Uuid::new_v4().as_u128() as u32);
    let instruction = "Write in plain text. End the invitation with See you there!";
    let mut packet = claim(Uuid::new_v4(), "task");
    packet["coordinated"] = json!(true);
    packet["inboxThread"] = json!(true);
    packet["approvedOperations"] = json!(["review"]);
    packet["goal"] = json!("Draft a short invitation for a fictional picnic using only this conversation. Do not call tools, access files, send anything or use integrations.");
    packet["workerInstruction"] = json!(instruction);
    packet.as_object_mut().unwrap().remove("steps");
    packet["instructions"] = json!(format!("Invite our friends to a picnic on Monday at {venue}. Include the exact venue name and weekday. Reply only with the invitation."));
    let mut session = None;
    for resumed in [false, true] {
        if resumed {
            packet["attemptId"] = json!(Uuid::new_v4());
            packet["assignmentId"] = json!(Uuid::new_v4());
            packet["sessionId"] = json!(session);
            packet["instructions"] = json!("Rewrite the invitation for Tuesday. Reuse the exact venue name from your previous invitation. Reply only with the updated invitation.");
        }
        let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
        let prompt = work.prompt().unwrap();
        assert!(prompt.ends_with(instruction));
        assert_eq!(prompt.matches(instruction).count(), 1);
        assert_eq!(prompt.contains(&venue), !resumed);
        let runtime = Runtime::assignment(
            &provider,
            work.session_id.as_deref(),
            workspace.path(),
            work.access(),
            work.inbox_thread,
            Some(account.clone()),
            Default::default(),
        )
        .unwrap();
        if resumed {
            assert!(session.as_deref() == Some(runtime.native_id()));
        } else {
            session = Some(runtime.native_id().to_owned());
        }
        let id = work.attempt_id.to_string();
        let mut changes = runtime.changes();
        runtime
            .submit_claim(&prompt, &id, None, &Default::default())
            .unwrap();
        let report = tokio::time::timeout(Duration::from_secs(120), async {
            loop {
                runtime.drain().unwrap();
                let view = runtime.snapshot();
                assert!(view["error"].is_null() && view["approval"].is_null());
                assert!(!runtime.used_tools());
                if view["state"] == "idle" && runtime.confirmed(&id) {
                    break work.result(&view);
                }
                changes.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        assert_eq!(report["mode"], "finished");
        let text = report["result"].as_str().unwrap().trim();
        assert!(text.contains(&venue));
        assert!(text.contains(if resumed { "Tuesday" } else { "Monday" }));
        assert!(text.ends_with("See you there!"));
        assert!(std::fs::read_dir(workspace.path())
            .unwrap()
            .next()
            .is_none());
        eprintln!(
            "{provider} {} verified, resumed={resumed}, no tools or workspace files",
            report["mode"]
        );
    }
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
#[ignore = "requires a disposable service, isolated test home and loopback inference"]
async fn installed_general_service() {
    let root = isolated_workspace();
    let origin = std::env::var("TEST_API").unwrap();
    assert!(origin.starts_with("http://127.0.0.1:"));
    let uuid = |key: &str| Uuid::parse_str(&std::env::var(key).unwrap()).unwrap();
    let expected = std::env::var("TEST_EXPECTED_ASSIGNMENTS")
        .map(|value| value.parse::<usize>().unwrap())
        .unwrap_or(2);
    let (scope, project) =
        guest_project(&root, &origin, uuid("TEST_ACCOUNT"), uuid("TEST_PROJECT"));
    let scope = Arc::new(scope);
    assert_eq!(scope.supported().await.unwrap()["generalWorkVersion"], 2);
    for provider in ["codex", "claude"] {
        let mut input = selection(project, provider);
        input["name"] = json!(provider);
        input["operations"] = json!(["investigate", "implement", "test", "correct", "review"]);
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
        let parent = root.parent().unwrap();
        while !parent.join("done").exists() {
            tokio::time::sleep(Duration::from_millis(150)).await;
            let view = scope.view().unwrap();
            for row in view["executors"].as_array().unwrap() {
                assert_ne!(row["state"], "blocked");
                if row["state"] == "approval" {
                    let approval = &row["approval"];
                    assert!(approval["description"]
                        .as_str()
                        .unwrap()
                        .contains("fixture.txt"));
                    command(
                        "executorApproval",
                        &scope.account,
                        &scope.origin,
                        &json!({"executorId":row["id"],"approvalId":approval["id"],"allow":true}),
                    )
                    .await
                    .unwrap();
                }
            }
        }
    })
    .await
    .unwrap();
    disconnect();
    let state = sync::api_at(
        &scope.account,
        &origin,
        "GET",
        &format!("{WORKERS_PATH}?agentVersion=1"),
        None,
    )
    .await
    .unwrap();
    let requests = state["requests"].as_array().unwrap();
    let assignments: Vec<_> = requests
        .iter()
        .filter(|work| work["projectId"] == json!(project))
        .flat_map(|work| work["assignments"].as_array().into_iter().flatten())
        .collect();
    assert_eq!(assignments.len(), expected);
    for assignment in &assignments {
        assert_eq!(assignment["operation"], "task");
        assert_eq!(assignment["status"], "finished");
        assert!(assignment["result"]
            .as_str()
            .is_some_and(|value| !value.trim().is_empty()));
    }
    let db = scope.db().unwrap();
    let entries = indexer::discover(
        &db,
        &crate::governance::project(&db, &project.to_string()).unwrap(),
        "session",
    )
    .unwrap();
    let bindings = db::rows(&db,
        "SELECT json_object('id', substr(key, -36),'grant',value) FROM meta WHERE key GLOB 'inbox-assignment:*'",
        &[]).unwrap();
    assert_eq!(bindings.len(), expected);
    for row in bindings {
        let grant: Value = serde_json::from_str(row["grant"].as_str().unwrap()).unwrap();
        let assignment = assignments
            .iter()
            .find(|item| item["id"] == row["id"])
            .unwrap();
        assert_eq!(assignment["sessionId"], grant["session"]);
        let link = scope
            .session(&json!({"projectId":project,"executorId":grant["executor"],
            "assignmentId":row["id"],"sessionId":grant["session"]}))
            .unwrap();
        assert!(entries
            .iter()
            .any(|entry| entry["resource"]["resourceId"] == link["resourceId"]));
    }
    println!("{expected} completed generic assignments with native session links");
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
            assert_eq!(
                route,
                if request["action"] == "pollExecutor" && provider == "codex" {
                    "POST /v2/inbox-workers?inboxThread=2&parallelWorker=1&generalWork=1&resumeWorker=1"
                } else if request["action"] == "pollExecutor" {
                    "POST /v2/inbox-workers?inboxThread=2&parallelWorker=1&generalWork=1"
                } else {
                    "POST /v2/inbox-workers"
                }
            );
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
async fn only_local_polls_advertise_inbox_thread_support() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (_home, scope, project) = fixture_at(&format!("http://{}", listener.local_addr().unwrap()));
    let scope = Arc::new(scope);
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let executor = grant.id;
    start(scope, grant).unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut streams = vec![];
        loop {
            let mut socket = BufReader::new(listener.accept().await.unwrap().0);
            let (route, request) = read_request(&mut socket).await;
            assert!(request.get("inboxThread").is_none());
            let reply = match route.as_str() {
                "GET /v2/inbox-workers" => json!({"experimental":true,"orchestrationVersion":1}),
                "POST /v2/inbox-workers" => {
                    assert_eq!(request["action"], "registerExecutor");
                    json!({"ok":true,"id":executor})
                }
                "POST /v2/inbox-workers/events" => {
                    streams.push(socket);
                    continue;
                }
                "POST /v2/inbox-workers?inboxThread=2&parallelWorker=1&generalWork=1" => {
                    assert_eq!(request["action"], "pollExecutor");
                    assert_eq!(request["executorId"], json!(executor));
                    respond(socket, 200, &json!({"status":"empty"})).await;
                    break;
                }
                _ => panic!("Unexpected request {route}"),
            };
            respond(socket, 200, &reply).await;
        }
    })
    .await
    .unwrap();
    disconnect();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn offline_pause_preserves_identity_and_replays_only_unconfirmed_mutations() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (_home, scope, project) = fixture_at(&format!("http://{}", listener.local_addr().unwrap()));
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
mod runner;
