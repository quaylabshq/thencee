use super::*;
use crate::live_runtime::{Delivery, Pending};

fn joined(root: &Path) -> Session {
    let mut s = Session::new(Protocol::Server, root.to_owned(), Some("same-thread"));
    s.joined = true;
    s
}

fn user(turn: &str, id: Value, text: &str) -> Value {
    json!({"method":"item/completed","params":{
        "threadId":"same-thread","turnId":turn,"item":{
            "type":"userMessage","clientId":id,"content":[{"type":"text","text":text}]
        }
    }})
}

#[test]
fn attach_during_reply_restores_work_in_progress_only() {
    let mut s = joined(Path::new("."));
    let mut response = json!({
        "thread":{"status":{"type":"active"}},
        "initialTurnsPage":{"data":[{"id":"current","status":"inProgress","items":[
            {"type":"userMessage","content":[{"type":"text","text":"question"}]},
            {"type":"agentMessage","startedAtMs":0,"completedAtMs":1,"text":"saved answer"},
            {"type":"agentMessage","startedAtMs":2,"completedAtMs":null,"text":"partial"}
        ]}]}
    });
    restore_turn(&mut s, &response).unwrap();
    assert_eq!(s.turn.as_deref(), Some("current"));
    assert_eq!(s.partial, "partial");
    assert!(s.messages.is_empty());
    event(
        &mut s,
        &json!({"method":"item/completed","params":{"threadId":"same-thread",
        "turnId":"current","item":{"type":"agentMessage","text":"partial answer"}}}),
    )
    .unwrap();
    event(
        &mut s,
        &json!({"method":"turn/completed","params":{
        "threadId":"same-thread","turn":{"id":"current","status":"completed"}}}),
    )
    .unwrap();
    assert_eq!(s.snapshot()["state"], "idle");
    assert_eq!(s.messages.len(), 1);
    assert_eq!(s.messages[0]["text"], "partial answer");
    response["initialTurnsPage"]["data"] = json!([]);
    assert!(restore_turn(&mut s, &response).is_err());
}

#[test]
fn native_input_has_no_queued_identity_even_during_dispatch() {
    let mut s = joined(Path::new("."));
    event(
        &mut s,
        &json!({"method":"turn/started","params":{
        "threadId":"same-thread","turn":{"id":"current"}}}),
    )
    .unwrap();
    let mut prompt = user("current", Value::Null, "from original");
    prompt["params"]["item"]["content"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"localImage","path":"private"}));
    event(&mut s, &prompt).unwrap();
    assert_eq!(s.messages, [json!({"role":"user","text":"from original"})]);
    s.pending = Some(Pending {
        delivery: Delivery::Turn,
        id: "live".into(),
        text: "expected".into(),
        images: Images::default(),
    });
    event(&mut s, &user("current", json!("other"), "expected")).unwrap();
    assert!(s.pending.is_some());
    assert!(s.messages[1].get("commandId").is_none());
    assert!(event(&mut s, &user("current", json!("live"), "altered")).is_err());
    assert!(s.pending.is_some());
    event(&mut s, &user("current", json!("live"), "expected")).unwrap();
    assert!(s.pending.is_none());
    assert_eq!(s.messages.len(), 3);
    assert_eq!(s.messages[2]["commandId"], "live");
    event(&mut s, &user("earlier", json!("live"), "stale")).unwrap();
    assert_eq!(s.messages.len(), 3);
}

#[test]
fn another_client_can_resolve_an_approval_without_stale_local_actions() {
    let mut s = joined(Path::new("."));
    s.turn = Some("current".into());
    let mut request = json!({"method":"item/commandExecution/requestApproval","id":0,
        "params":{"threadId":"other","turnId":"current","command":"pwd","cwd":"/tmp"}});
    assert!(event(&mut s, &request).unwrap().is_none());
    assert!(s.approvals.is_empty());
    request["params"]["threadId"] = json!("same-thread");
    assert!(event(&mut s, &request).unwrap().is_none());
    assert_eq!(s.snapshot()["state"], "approval");
    let mut resolved =
        json!({"method":"serverRequest/resolved","params":{"threadId":"other","requestId":0}});
    event(&mut s, &resolved).unwrap();
    assert_eq!(s.approvals.len(), 1);
    resolved["params"]["threadId"] = json!("same-thread");
    event(&mut s, &resolved).unwrap();
    assert_eq!(s.snapshot()["state"], "working");
    request["method"] = json!("item/unsupported/request");
    assert!(event(&mut s, &request).unwrap().is_none());
    assert!(s.approvals.is_empty());
}

#[test]
fn matching_id_alone_cannot_authorize_another_session_or_folder() {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let s = joined(root.path());
    let thread = json!({
        "id":"same-thread","canAcceptDirectInput":true,"cwd":root.path(),
        "ephemeral":false,"status":{"type":"idle"},
        "environments":[{"environmentId":"local","cwd":root.path(),"runtimeWorkspaceRoots":[root.path()]}]
    });
    assert!(matches_thread(&s, &thread));
    for (pointer, value) in [
        ("/id", json!("different")),
        ("/canAcceptDirectInput", json!(false)),
        ("/status/type", json!("notLoaded")),
        ("/cwd", json!(other.path())),
        ("/environments/0/environmentId", json!("remote")),
        (
            "/environments/0/runtimeWorkspaceRoots",
            json!([root.path(), other.path()]),
        ),
    ] {
        let mut changed = thread.clone();
        *changed.pointer_mut(pointer).unwrap() = value;
        assert!(!matches_thread(&s, &changed));
    }
}

#[test]
fn changes_to_permissions_or_selected_environment_stop_control() {
    let root = tempfile::tempdir().unwrap();
    let mut s = joined(root.path());
    let settings = json!({
        "cwd":root.path(),"modelProvider":"local","model":"test","effort":"medium",
        "environments":[{"environmentId":"local","cwd":root.path(),"runtimeWorkspaceRoots":[root.path()]}],
        "sandboxPolicy":{"type":"readOnly","networkAccess":false},
        "approvalPolicy":"on-request","approvalsReviewer":"user","collaborationMode":{"mode":"plan"}
    });
    s.policy = policy(&settings, &settings["sandboxPolicy"]);
    let mut update = json!({"method":"thread/settings/updated","params":{"threadId":"same-thread","threadSettings":settings}});
    event(&mut s, &update).unwrap();
    assert!(s.plan);
    assert!(s.permission_mode.starts_with("Plan mode"));
    assert_eq!(s.effort, "medium");
    update["params"]["threadSettings"]["sandboxPolicy"]["networkAccess"] = json!(true);
    assert!(event(&mut s, &update).is_err());
    update["params"]["threadSettings"] = settings;
    update["params"]["threadSettings"]["environments"] = json!([]);
    assert!(event(&mut s, &update).is_err());
}

#[test]
fn completion_without_an_echo_never_confirms_delivery() {
    for (shared, queued) in [(false, false), (true, false), (true, true)] {
        let mut s = joined(Path::new("."));
        s.joined = shared;
        s.turn = Some("current".into());
        s.pending = Some(Pending {
            id: "waiting".into(),
            delivery: if queued {
                Delivery::Enqueuing
            } else {
                Delivery::Turn
            },
            text: "test".into(),
            images: Images::default(),
        });
        s.complete(false);
        assert!(!s.confirmed("waiting"));
        assert_eq!(s.pending.is_some(), queued);
    }
}

#[cfg(unix)]
impl crate::live_runtime::Runtime {
    // Hold the input echo until the test releases it, independently of the
    // successful turn/start reply. A second submission fails the fixture.
    pub(crate) fn held_input(root: &Path) -> (Self, std::fs::File) {
        use std::process::{Command, Stdio};
        let id = Uuid::new_v4().to_string();
        let locks = native::codex_home().unwrap().join("thread-writer-locks");
        std::fs::create_dir_all(&locks).unwrap();
        let writer = std::fs::File::create(locks.join(format!("{id}.lock"))).unwrap();
        fs2::FileExt::lock_exclusive(&writer).unwrap();
        let mut session = Session::new(Protocol::Server, root.to_owned(), Some(&id));
        session.auth = auth_fingerprint(&json!({"requiresOpenaiAuth":false}));
        let mut cmd = Command::new("node");
        cmd.stdout(Stdio::piped()).args([
            "-e",
            r#"
            let echo, queued;
            const emit = event => console.log(JSON.stringify(event));
            require('readline').createInterface({input:process.stdin}).on('line', line => {
                const {id,method,params} = JSON.parse(line);
                if (method === 'account/read') return emit({id,result:{requiresOpenaiAuth:false}});
                if (method === 'release') return emit(echo);
                if (method === 'complete') return emit({method:'turn/completed',params:{
                    threadId:echo.params.threadId,turn:{id:'current',status:'completed'}}});
                if (method === 'thread/queue/add' && !queued) {
                    queued = {...params,id:require('crypto').randomUUID()};
                    return emit({id,result:{queuedSubmission:queued}});
                }
                if (method === 'thread/queue/list')
                    return emit({id,result:{data:queued ? [{id:'older'},queued] : []}});
                if (method === 'thread/queue/delete' && queued?.id === params.queuedSubmissionId) {
                    queued = undefined;
                    return emit({id,result:{deleted:true}});
                }
                if (method === 'remove') {
                    queued = undefined;
                    return emit({id,result:{}});
                }
                if (method !== 'turn/start' || echo) process.exit(1);
                const {threadId, clientUserMessageId:clientId, input:content} = params;
                echo = {method:'item/completed',params:{threadId,turnId:'current',
                    item:{type:'userMessage',clientId,content}}};
                emit({id,result:{turn:{id:'current'}}});
            });
        "#,
        ]);
        let pipe = Pipe::start(&mut cmd).unwrap();
        (
            Self::connected(Connection { pipe, session }).unwrap(),
            writer,
        )
    }

    pub(crate) fn held_queue(root: &Path) -> (Self, std::fs::File) {
        let (runtime, writer) = Self::held_input(root);
        runtime.connection.lock().unwrap().session.joined = true;
        (runtime, writer)
    }

    pub(crate) async fn release_input(&self) {
        let mut changes = self.changes();
        self.connection
            .lock()
            .unwrap()
            .write(json!({"method":"release"}))
            .unwrap();
        changes.changed().await.unwrap();
    }
}

#[cfg(unix)]
#[test]
fn removal_in_the_original_window_releases_only_an_idle_queue() {
    let fixture = crate::tests::Fixture::new();
    let (runtime, _writer) = crate::live_runtime::Runtime::held_queue(&fixture.root);
    let id = Uuid::new_v4().to_string();
    runtime
        .submit_claim("test", &id, None, &Images::default())
        .unwrap();
    let next = Uuid::new_v4().to_string();
    assert!(runtime
        .submit_claim("next", &next, None, &Images::default())
        .is_err());
    assert!(runtime.pending_input().unwrap());
    {
        let mut c = runtime.connection.lock().unwrap();
        c.session.turn = Some("other".into());
        rpc(&mut c, "remove", json!({})).unwrap();
    }
    assert!(runtime.pending_input().unwrap());
    runtime.connection.lock().unwrap().session.complete(false);
    assert_eq!(runtime.snapshot()["state"], "idle");
    runtime
        .submit_claim("next", &next, None, &Images::default())
        .unwrap();
    assert!(!runtime.confirmed(&id));
    assert!(runtime.shareable());
}

#[cfg(unix)]
#[test]
fn private_confirmation_requires_the_matching_input_before_completion() {
    let fixture = crate::tests::Fixture::new();
    let (runtime, _writer) = crate::live_runtime::Runtime::held_input(&fixture.root);
    let id = Uuid::new_v4().to_string();
    runtime
        .submit_claim("test", &id, None, &Images::default())
        .unwrap();
    let mut c = runtime.connection.lock().unwrap();
    c.write(json!({"method":"complete"})).unwrap();
    assert_eq!(
        c.confirm_input(&id).unwrap_err(),
        crate::live_runtime::UNKNOWN
    );
    assert!(c.session.offline);
    assert!(!c.session.confirmed(&id));
}
