use super::*;
use std::{fs, os::unix::fs::PermissionsExt};

#[tokio::test]
async fn opt_in_lanes_have_separate_receipts_and_detached_pinned_checkouts() {
    let (_home, scope, project) = fixture();
    let mut grant = scope.change(true, &selection(project, "claude")).unwrap();
    let root = grant.folder.root.clone();
    let revision = runner::repository(&root);
    let task = || {
        let mut data = claim(project, "implement");
        data["isolated"] = json!(true);
        data["dispatchVersion"] = json!(1);
        data["baseRevision"] = json!(revision);
        serde_json::from_value::<Assignment>(data).unwrap()
    };
    let mut first = task();
    let second = task();
    assert!(worktree::prepare(&scope, &grant, &first).await.is_err());
    assert!(worktree::poll(&grant, true)
        .await
        .unwrap()
        .get("supportsWorktree")
        .is_none());
    grant.allow_worktree = true;
    grant.save(&scope, Value::Null).unwrap();
    let mut other = grant.clone();
    other.secondary = true;
    assert!(worktree::poll(&grant, false).await.is_err());
    for worker in [&mut grant, &mut other] {
        let poll = worktree::poll(worker, true).await.unwrap();
        assert_eq!(poll["baseRevision"], revision);
        assert_eq!(poll["isolatedOnly"] == true, worker.secondary);
        worker.save(&scope, poll).unwrap();
    }
    assert_ne!(grant.pending["requestId"], other.pending["requestId"]);
    let db = scope.db().unwrap();
    assert_eq!(scope.grants().unwrap()[0].pending, grant.pending);
    assert_eq!(other.journal(&db).unwrap().1, other.pending);
    let (a, b) = tokio::join!(
        worktree::prepare(&scope, &grant, &first),
        worktree::prepare(&scope, &other, &second)
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert!(a.folder != b.folder && a.folder.root != root && b.folder.root != root);
    let _write_a = assignment::reserve(&a.folder, Operation::Implement).unwrap();
    let _write_b = assignment::reserve(&b.folder, Operation::Implement).unwrap();
    assert!(assignment::reserve(&a.folder, Operation::Test).is_err());
    fs::write(a.folder.root.join("draft"), "first").unwrap();
    fs::write(b.folder.root.join("draft"), "second").unwrap();
    assert!(!root.join("draft").exists());
    first.session_id = Some(Uuid::new_v4().to_string());
    let resume = worktree::prepare(&scope, &other, &first).await.unwrap();
    assert_eq!(
        fs::read_to_string(resume.folder.root.join("draft")).unwrap(),
        "first"
    );
    first.base_revision = Some("2".repeat(40));
    assert!(worktree::prepare(&scope, &other, &first).await.is_err());
    fs::write(root.join("user-edit"), "keep").unwrap();
    for lane in [&grant, &other] {
        let request = worktree::poll(lane, true).await.unwrap();
        assert_eq!(request["continuationsOnly"], true);
        assert_eq!(request["supportsWorktree"], true);
        assert_eq!(request["isolatedOnly"] == true, lane.secondary);
        assert_eq!(request["baseRevision"], revision);
    }
    assert!(worktree::prepare(&scope, &grant, &task()).await.is_err());
    first.base_revision = Some(revision.clone());
    let resumed = worktree::prepare(&scope, &other, &first).await.unwrap();
    assert_eq!(resumed.folder.root, a.folder.root);
    assert!(!resumed.folder.root.join("user-edit").exists());
    let mut shared = task();
    shared.isolated = false;
    shared.base_revision = None;
    assert!(worktree::prepare(&scope, &grant, &shared).await.is_err());
    shared.coordinated = true;
    shared.session_id = Some(Uuid::new_v4().to_string());
    assert_eq!(
        worktree::prepare(&scope, &grant, &shared)
            .await
            .unwrap()
            .folder
            .root,
        root
    );
    shared.operation = Operation::Review;
    shared.session_id = None;
    assert_eq!(
        worktree::prepare(&scope, &grant, &shared)
            .await
            .unwrap()
            .folder
            .root,
        root
    );
    assert!(worktree::prepare(&scope, &other, &shared).await.is_err());
    assert_eq!(fs::read_to_string(root.join("user-edit")).unwrap(), "keep");
    scope
        .change(false, &json!({"executorId":grant.id}))
        .unwrap();
    assert!(other.save(&scope, Value::Null).is_err());
}

// A private app-server process with a real writer lock. The fixture refuses
// duplicate inputs. Session history and queued inputs survive process restarts.
fn provider(home: &Path) {
    let path = home.join(".local/bin/codex");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::create_dir_all(home.join(".codex/thread-writer-locks")).unwrap();
    let script = r#"#!/usr/bin/python3
import fcntl,json,os,pathlib,sys
home=pathlib.Path(os.environ['CODEX_HOME'])
def emit(body): print(json.dumps(body),flush=True)
def event(method,params): emit(dict(method=method,params=dict(threadId=thread,turnId='turn',**params)))
for line in sys.stdin:
    msg=json.loads(line)
    method=msg['method']
    params=msg.get('params',{})
    if method=='initialized': continue
    if method=='initialize': result=dict(codexHome=str(home))
    elif method=='model/list': result=dict(data=[])
    elif method=='mcpServerStatus/list':
        result=dict(data=[dict(tools=dict(hidden={}))] if (home/'integrations').exists() else [])
    elif method=='account/read': result=dict(requiresOpenaiAuth=False)
    elif method=='config/read':
        result=dict(origins={},config=dict(features=dict(hooks=False,plugins=False,apps=False,computer_use=False)))
    elif method=='thread/resume':
        assert all(params['config']['features'][f] is False for f in ('apps','plugins','hooks','computer_use'))
        thread=params['threadId']
        lock=open(home/'thread-writer-locks'/(thread+'.lock'),'w')
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        ledger=home/thread
        row=dict(id=thread,cwd=os.getcwd(),status=dict(type='idle'))
        result=dict(thread=row,approvalPolicy='on-request',approvalsReviewer='user',
                    sandbox=dict(type='workspaceWrite',writableRoots=[],networkAccess=False))
    elif method=='thread/read':
        result=dict(thread=dict(**row,turns=[{}] if ledger.exists() else []))
    elif method=='thread/queue/list':
        result=dict(data=[{}] if (home/'queued').exists() else [],nextCursor=None)
    elif method=='turn/start':
        command=params['clientUserMessageId']
        previous=ledger.read_text().splitlines() if ledger.exists() else []
        assert command not in previous
        assert ('"answer":"Proceed"' in params['input'][0]['text']) == bool(previous)
        with ledger.open("a") as out: print(command,file=out)
        emit(dict(id=msg['id'],result=dict(turn=dict(id='turn'))))
        event('item/completed',dict(item=dict(type='userMessage',clientId=command,content=params['input'])))
        report=dict(mode='waiting',summary='Inspected',question='Proceed?')
        if previous:
            report=dict(mode='finished',summary='Done',result='Result',evidence='Proof',
                        steps=[dict(id='first',status='done',evidence='Proof')])
        event('item/completed',dict(item=dict(type='agentMessage',text=json.dumps(report))))
        event('turn/completed',dict(turn=dict(id='turn',status='completed')))
        continue
    else: sys.exit(2)
    emit(dict(id=msg['id'],result=result))
"#;
    fs::write(&path, script).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn queued_input_and_exposed_tools_each_block_recovery() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    provider(home.path());
    let project = home.create_project();
    let id = Uuid::new_v4().to_string();
    let launch = || Runtime::assignment("codex", Some(&id), &project, AssignmentAccess::Edit, None);
    fs::write(home.path().join(".codex/queued"), "queued").unwrap();
    assert!(launch().unwrap().verify_empty_assignment().is_err());
    fs::write(home.path().join(".codex/integrations"), "unsafe").unwrap();
    assert_eq!(
        launch().err().unwrap(),
        crate::live_runtime::ASSIGNMENT_TOOLS
    );
    assert!(!home.path().join(".codex").join(id).exists());
}

#[tokio::test]
async fn legacy_session_link_rejects_forged_ids_and_inactive_service_grants() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    provider(home.path());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(
        &home.create_project(),
        &format!("http://{}", listener.local_addr().unwrap()),
    );
    let scope = Arc::new(scope);
    let grant = scope.change(true, &selection(project, "codex")).unwrap();
    let work: Assignment = serde_json::from_value(claim(project, "implement")).unwrap();
    let session = Uuid::new_v4();
    work.bind(&grant, &scope, &session.to_string()).unwrap();
    let input = json!({"executorId":grant.id,"assignmentId":work.assignment_id,"projectId":project,"sessionId":session});
    for key in ["executorId", "assignmentId", "projectId", "sessionId"] {
        let mut forged = input.clone();
        forged[key] = json!(Uuid::new_v4());
        assert_eq!(
            scope.clone().open_session(&forged).await.unwrap_err(),
            STALE
        );
    }
    let server = tokio::spawn(crate::test_http::serve(
        listener,
        vec![(
            "GET /v2/inbox-workers",
            Value::Null,
            200,
            json!({"experimental":true,"orchestrationVersion":1,"dispatchVersion":1,
                "executors":[{"id":grant.id,"projectId":project,"provider":"codex","status":"paused"}]}),
        )],
    ));
    assert_eq!(scope.open_session(&input).await.unwrap_err(), STALE);
    server.await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn recover_preparation_then_resume_one_decision_and_never_replay_existing_input() {
    use tokio::io::AsyncWriteExt;
    let home = TestHome::new(tempfile::tempdir().unwrap());
    provider(home.path());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(
        &home.create_project(),
        &format!("http://{}", listener.local_addr().unwrap()),
    );
    let scope = Arc::new(scope);
    let mut grant = scope.change(true, &selection(project, "codex")).unwrap();
    let _key = auth::executor_key(&format!("{}-{}", grant.profile, grant.id), true).unwrap();
    let mut packet = claim(project, "implement");
    packet["dispatchVersion"] = json!(1);
    packet["phase"] = json!("preparing");
    let work: Assignment = serde_json::from_value(packet.clone()).unwrap();
    let session = Uuid::new_v4().to_string();
    work.bind(&grant, &scope, &session).unwrap();
    // Reproduce an interruption after the provider returned a session but
    // before the service had a session ID or the provider saw a prompt.
    grant
        .save(
            &scope,
            work.report(None, json!({"mode":"running","phase":"preparing"})),
        )
        .unwrap();
    let first_request = grant.pending["requestId"].clone();
    start(scope.clone(), scope.grants().unwrap().pop().unwrap()).unwrap();
    let mut sends = vec![];
    let mut phases = vec![];
    let mut pass = 0;
    let mut lost_receipt = None;
    tokio::time::timeout(Duration::from_secs(18),async {
        let mut streams=vec![];
        loop {
            let (stream,_) = listener.accept().await.unwrap();
            let mut socket=BufReader::new(stream);
            let (route,request) = read_request(&mut socket).await;
            if route=="GET /v2/inbox-workers" {
                respond(socket,200,&json!({"experimental":true,"orchestrationVersion":1,"dispatchVersion":1})).await;
                continue;
            }
            if route.ends_with("/events") {
                socket.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: ready\n\ndata: ready\n\n").await.unwrap();
                streams.push(socket);
                continue;
            }
            assert_eq!(request["dispatchVersion"],1);
            if request["action"]=="pollExecutor" {
                if pass==4 {respond(socket,200,&json!({"status":"empty"})).await;break;}
                assert!(pass>0);
                packet["attemptId"]=json!(Uuid::new_v4());
                packet["phase"]=json!("claimed");
                packet["fence"]=json!(pass+1);
                packet["answer"]=if pass==1 {json!("Proceed")} else {Value::Null};
                packet["sessionId"]=if pass==1 {json!(session)} else {Value::Null};
                packet["legacyRecovery"]=json!(pass>=2);
                if pass==3 {
                    let rejected = format!("inbox-assignment:{}:{}", work.work_id, work.assignment_id);
                    db::set(&scope.db().unwrap(), &rejected,
                        &json!({"executor":grant.id,"session":Uuid::new_v4()})).unwrap();
                }
                respond(socket,200,&packet).await;
                continue;
            }
            assert_eq!(request["action"],"reportExecutor");
            assert_eq!(request["attemptId"],packet["attemptId"]);
            let version=request["version"].as_u64().unwrap()+1;
            packet["version"]=json!(version);
            let mut response=json!({"status":request["mode"],"version":version});
            if request["requestId"]==first_request {
                response["packet"]=packet.clone();
            } else if request["mode"]=="running" {
                let phase=request["phase"].as_str().unwrap();
                if phase!="preparing" {assert_eq!(request["sessionId"],session);}
                if phase=="sending" {
                    if pass == 0 {
                        if let Some(lost) = &lost_receipt {
                            assert_eq!(lost,&request);
                        } else {
                            lost_receipt=Some(request);
                            drop(socket);
                            continue;
                        }
                    }
                    sends.push(request["attemptId"].as_str().unwrap().to_owned());
                }
                phases.push(phase.to_owned());
            } else {
                assert_eq!(request["mode"],["waiting","finished","blocked","blocked"][pass],"{}",request["summary"]);
                if pass>=2 {
                    assert_eq!(phases,["preparing"]);
                    assert_eq!(request["summary"],if pass==2 {assignment::AMBIGUOUS} else {assignment::BINDING});
                } else {
                    assert_eq!(phases,["preparing","sending","accepted","working"]);
                }
                if pass==3 {
                    assert!(request.get("sessionId").is_none());
                } else {
                    assert_eq!(request["sessionId"],session);
                }
                phases.clear();
                pass+=1;
            }
            respond(socket,200,&response).await;
        }
    }).await.unwrap();
    disconnect();
    assert_eq!(sends.len(), 2);
    assert_eq!(
        fs::read_to_string(home.path().join(".codex").join(&session))
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        sends
    );
}

#[test]
fn submission_proof_is_single_use_and_fenced_by_current_attempt() {
    let (_home, scope, project) = fixture();
    let mut grant = scope.change(true, &selection(project, "claude")).unwrap();
    let session = Uuid::new_v4().to_string();
    let mut packet = claim(project, "implement");
    packet["dispatchVersion"] = json!(1);
    packet["sessionId"] = json!(session);
    let work: Assignment = serde_json::from_value(packet).unwrap();
    work.bind(&grant, &scope, &session).unwrap();
    let db = scope.db().unwrap();
    assert!(work.awaiting_submission(&grant, &db).unwrap());
    let mut other = work.clone();
    other.attempt_id = Uuid::new_v4();
    assert!(!other.awaiting_submission(&grant, &db).unwrap());
    assert!(work.before_submission(&grant, &scope, &session).is_err());
    let pending = work.report(Some(&session), json!({"mode":"running","phase":"sending"}));
    grant.save(&scope, pending).unwrap();
    assert!(other.before_submission(&grant, &scope, &session).is_err());
    work.before_submission(&grant, &scope, &session).unwrap();
    assert!(!work.awaiting_submission(&grant, &db).unwrap());
    assert!(work.before_submission(&grant, &scope, &session).is_err());
    assert!(work.bind(&grant, &scope, &session).is_err());
}

#[test]
fn parallel_device_approvals_are_independent_even_when_provider_ids_collide() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let mut receivers = vec![];
    for lane in [false, true] {
        let (approval, receiver) = mpsc::channel(1);
        let (stop, _) = watch::channel(false);
        let assignment = Uuid::new_v4();
        let state = json!({"state":"approval","assignmentId":assignment,"sessionId":Uuid::new_v4(),"approval":{"id":"same"}});
        let worker = Arc::new(Worker {
            generation: grant.generation,
            stop,
            approval,
            runtime: Mutex::default(),
            state: Mutex::new(state),
        });
        WORKERS.lock().unwrap().insert((grant.id, lane), worker);
        receivers.push((assignment, receiver));
    }
    let row = &scope.view().unwrap()["executors"][0];
    assert_eq!(row["approval"]["id"], "same");
    let approvals = row["approvals"].as_array().unwrap();
    assert_eq!(approvals.len(), 2);
    let mut input = json!({"approvalId":"same"});
    assert!(approval_channel(&grant, &input).is_err());
    for i in [1, 0] {
        input["assignmentId"] = approvals[i]["assignmentId"].clone();
        let (reply, _) = oneshot::channel();
        approval_channel(&grant, &input)
            .unwrap()
            .try_send(Approval {
                input: input.clone(),
                reply,
            })
            .ok()
            .unwrap();
        let (id, receiver) = &mut receivers[i];
        assert_eq!(
            receiver.try_recv().unwrap().input["assignmentId"],
            json!(id)
        );
        assert!(receivers[1 - i].1.try_recv().is_err());
    }
    disconnect();
}

#[test]
fn a_missing_cli_can_return_but_stale_approval_cannot() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let (approval, _) = mpsc::channel(1);
    let (stop, _) = watch::channel(false);
    let worker = Worker {
        generation: grant.generation,
        stop,
        approval,
        runtime: Mutex::default(),
        state: Mutex::default(),
    };
    // Simulate a missing executable even if the host also has a system install.
    assert!(!worker.available(Err(assignment::CLI.into())).unwrap());
    assert_eq!(worker.state.lock().unwrap()["retrying"], true);
    assert_eq!(worker.state.lock().unwrap()["summary"], assignment::CLI);
    assert!(worker.available(grant.checkout(&scope)).unwrap());
    scope
        .change(false, &json!({"executorId":grant.id}))
        .unwrap();
    assert!(worker.available(grant.checkout(&scope)).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unmounted_folder_retries_without_a_manual_start() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    provider(home.path());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(
        &home.create_project(),
        &format!("http://{}", listener.local_addr().unwrap()),
    );
    let scope = Arc::new(scope);
    let grant = scope.change(true, &selection(project, "codex")).unwrap();
    let root = grant.folder.root.clone();
    let hidden = root.with_file_name("unavailable");
    fs::rename(&root, &hidden).unwrap();
    start(scope.clone(), grant.clone()).unwrap();
    tokio::time::timeout(Duration::from_secs(12), async {
        let mut restored = false;
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(stream);
            let (route, request) = read_request(&mut socket).await;
            if route == "GET /v2/inbox-workers" {
                respond(
                    socket,
                    200,
                    &json!({"experimental":true,"orchestrationVersion":1,"dispatchVersion":1}),
                )
                .await;
                if !restored {
                    while scope.view().unwrap()["executors"][0]["retrying"] != true {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    assert_eq!(
                        scope.view().unwrap()["executors"][0]["summary"],
                        assignment::UNMOUNTED
                    );
                    fs::rename(&hidden, &root).unwrap();
                    restored = true;
                }
                continue;
            }
            assert!(restored);
            if route.ends_with("/events") {
                continue;
            }
            if request["action"] == "registerExecutor" {
                respond(socket, 200, &json!({"ok":true,"id":grant.id})).await;
                continue;
            }
            assert_eq!(request["action"], "pollExecutor");
            respond(socket, 200, &json!({"status":"empty"})).await;
            break;
        }
    })
    .await
    .unwrap();
    disconnect();
}

#[tokio::test]
async fn atomic_dispatch_requires_a_signed_in_desktop_and_explicit_service_support() {
    use super::super::super::{run, task_dispatch, work_action};
    let id = Uuid::new_v4();
    let executor = Uuid::new_v4();
    let mut input = json!({"id":id,"dispatch":{"workerId":executor,"goal":"Read label","routing":"local",
        "operation":"investigate","executorIds":[executor],"deviceKey":"never-forward","hold":"After review"}});
    let body = task_dispatch(&input).unwrap();
    assert_eq!(
        body,
        json!({"workerId":executor,"goal":"Read label","routing":"local","operation":"investigate","executorIds":[executor],
        "hold":"After review","agentVersion":1,"dispatchVersion":1,"orchestrationVersion":1})
    );
    let mut start = body.clone();
    start["action"] = json!("start");
    start["messageId"] = json!(id);
    start["requestId"] = json!(Uuid::new_v4());
    assert_eq!(work_action(&start).unwrap()["dispatchVersion"], 1);
    input["dispatch"]["dispatchVersion"] = json!(2);
    assert!(task_dispatch(&input).is_err());
    input["dispatch"]["dispatchVersion"] = json!(1);
    assert!(run(
        "send",
        "untrusted",
        "http://127.0.0.1:1",
        &input,
        InboxClient::Connector(None)
    )
    .await
    .is_err());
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
            json!({"experimental":true,"orchestrationVersion":1,"agentVersion":1}),
        )],
    ));
    let before = std::env::var_os("THENCEE_EXPERIMENTAL");
    std::env::set_var("THENCEE_EXPERIMENTAL", "true");
    let result = run(
        "send",
        &scope.account,
        &scope.origin,
        &input,
        InboxClient::Desktop,
    )
    .await;
    if let Some(value) = before {
        std::env::set_var("THENCEE_EXPERIMENTAL", value)
    } else {
        std::env::remove_var("THENCEE_EXPERIMENTAL")
    }
    assert_eq!(result.unwrap_err(), "404: Automatic assignment unavailable");
    server.await.unwrap();
}
