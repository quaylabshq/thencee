use super::*;
use std::{fs, os::unix::fs::PermissionsExt};

fn repository(root: &Path) -> String {
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .current_dir(root)
            .env_clear()
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success());
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q"]);
    git(&["commit", "--allow-empty", "-qm", "Fixture"]);
    git(&["rev-parse", "HEAD"])
}

fn executable(home: &Path, id: Uuid, revision: &str) {
    fs::create_dir_all(home.join(".codex")).unwrap();
    let path = home.join(".local/bin/codex");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let waiting = json!({"mode":"waiting","summary":"Checked","question":"Continue?"});
    let finished = json!({"mode":"finished","summary":"Checked","result":"Complete","evidence":"Inspected","verdict":"approved",
        "steps":[{"id":"first","status":"done","evidence":"One check"}]});
    let message = |report: Value| {
        json!({"type":"item.completed","item":{"type":"agent_message","text":report.to_string()}})
            .to_string()
    };
    let script=r#"#!/bin/sh
set -eu
test -z "${OPENAI_API_KEY:-}${CODEX_API_KEY:-}${ANTHROPIC_API_KEY:-}"
case "$*" in
  'app-server --stdio '*)
    who=original-profile
    if test -f "$HOME/different-account"; then who=another-profile; fi
    while IFS= read -r line; do
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      case "$line" in
        *'"method":"initialize"'*) printf '{"id":"%s","result":{"codexHome":"%s"}}\n' "$id" "$CODEX_HOME" ;;
        *'"method":"initialized"'*) ;;
        *'"method":"account/read"'*'"refreshToken":false'*) printf '{"id":"%s","result":{"userId":"%s","account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}\n' "$id" "$who" ;;
        *) exit 2 ;;
      esac
    done
    exit 0 ;;
  '--version') echo 'codex-cli 0.178.0'; exit 0 ;;
  'exec --help'|'exec resume --help') echo '--cloud --env <ID> --json'; exit 0 ;;
  'exec --cloud --env env_123~opaque-A_B --json -') result='WAITING' ;;
  'exec resume --cloud SESSION --json -') result='FINISHED' ;;
  *) exit 2 ;;
esac
echo "$*" >> "$HOME/dispatches"
cat >> "$HOME/tasks"
echo '{"type":"thread.started","thread_id":"SESSION"}'
echo '{"type":"turn.started"}'
echo '{"type":"item.completed","item":{"type":"command_execution","command":"git rev-parse HEAD && git status --porcelain","aggregated_output":"REVISION","exit_code":0}}'
printf '%s\n' "$result"
echo '{"type":"turn.completed"}'
"#.replace("SESSION",&id.to_string()).replace("REVISION",revision)
        .replace("WAITING",&message(waiting)).replace("FINISHED",&message(finished));
    fs::write(&path, script).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(native::binary("codex").unwrap(), path);
}

#[tokio::test(flavor = "multi_thread")]
async fn verified_cloud_grant_resumes_exactly_once_and_reconciles_lost_reports() {
    use tokio::io::AsyncWriteExt;
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let root = home.create_project();
    let revision = repository(&root);
    let session = Uuid::new_v4();
    executable(home.path(), session, &revision);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(&root, &format!("http://{}", listener.local_addr().unwrap()));
    let scope = Arc::new(scope);
    let agent = Uuid::new_v4();
    let environment = Uuid::new_v4();
    let executor = Uuid::new_v4();
    let api = scope.clone();
    let dispatch_switch = home.path().join("different-account");
    let server = tokio::spawn(async move {
        let mut connected = false;
        let mut verified = false;
        let mut approved = false;
        let mut key = Value::Null;
        let mut streams = vec![];
        let mut turn = 0;
        let mut handshakes = 0;
        let mut lost = Value::Null;
        let mut blocked = false;
        let mut work = claim(project, "review");
        work["revision"] = json!(revision);
        work["coordinated"] = json!(true);
        let snapshot = String::new();
        work["snapshot"] = json!(snapshot);
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(stream);
            let (route, request) = read_request(&mut socket).await;
            if route.starts_with("GET ") {
                let mut info =
                    json!({"experimental":true,"orchestrationVersion":1,"agentVersion":1});
                if route == "GET /v2/inbox-workers?agentVersion=1" {
                    info["agents"] = if connected {
                        json!([{"id":agent,"provider":"codex","name":"Owner","environments":[{
                            "id":environment,"name":"Cloud","kind":"cloud","role":"executor","mode":"runner",
                            "status":if verified{"verified"}else{"pending"},"operations":["investigate","review"],"grants":[]
                        }]}])
                    } else {
                        json!([])
                    };
                } else {
                    assert_eq!(route, "GET /v2/inbox-workers");
                }
                respond(socket, 200, &info).await;
                continue;
            }
            assert_eq!(request["agentVersion"], 1);
            assert!(!request.to_string().contains("env_123"));
            assert!(!request.to_string().contains("original-profile"));
            assert!(request.get("subscription").is_none());
            assert!(request.get("sourceId").is_none() && request.get("routineKey").is_none());
            if route == "POST /v2/inbox-workers/events" {
                assert!(approved && request["deviceKey"] == key);
                socket.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: ready\n\n").await.unwrap();
                streams.push(socket);
                continue;
            }
            assert_eq!(route, "POST /v2/inbox-workers");
            let response = match request["action"].as_str().unwrap() {
                "connectAgent" => {
                    assert!(!connected);
                    connected = true;
                    key = request["deviceKey"].clone();
                    assert!(key.is_string());
                    json!({"ok":true,"id":environment})
                }
                "verifyAgent" => {
                    assert!(connected && request["deviceKey"] == key);
                    assert_eq!(request["operations"], json!(["investigate", "review"]));
                    verified = true;
                    json!({"ok":true,"id":environment})
                }
                "grantAgent" => {
                    assert!(verified && request["deviceKey"].is_null());
                    assert_eq!(request["projectId"], json!(project));
                    assert_eq!(request["operations"], json!(["review"]));
                    json!({"ok":true,"id":executor,"approvalRevision":1})
                }
                "approveAgent" => {
                    assert_eq!(request["approvalRevision"], 1);
                    assert!(request["deviceKey"] == key && !approved);
                    approved = true;
                    json!({"ok":true,"id":executor})
                }
                "pollExecutor" => {
                    assert!(approved && request["deviceKey"] == key);
                    if turn >= 3 {
                        assert!(blocked);
                        respond(socket, 200, &json!({"status":"empty"})).await;
                        break;
                    }
                    if turn == 1 {
                        work["answer"] = json!("approved-answer");
                        work["sessionId"] = json!(session);
                    } else if turn == 2 {
                        work = claim(project, "review");
                        work["revision"] = json!(revision);
                    }
                    turn += 1;
                    handshakes = 0;
                    work["attemptId"] = json!(Uuid::new_v4());
                    work["fence"] = json!(turn);
                    work["version"] = json!(10 * turn);
                    work.clone()
                }
                "reportExecutor" => {
                    assert!(request["deviceKey"] == key);
                    assert_eq!(request["attemptId"], work["attemptId"]);
                    let mode = request["mode"].as_str().unwrap();
                    if turn == 3 {
                        assert!(request["sessionId"].is_null());
                        if handshakes == 0 {
                            assert_eq!(mode, "running");
                            fs::write(&dispatch_switch, b"").unwrap();
                        } else {
                            assert_eq!(mode, "blocked");
                            assert_eq!(request["summary"], PROVIDER_CHANGED);
                            blocked = true;
                        }
                    } else {
                        assert_eq!(request["snapshot"].as_str().unwrap().len(), 64);
                    }
                    if turn == 3 || turn == 1 && handshakes == 0 {
                        assert!(request["sessionId"].is_null());
                    } else {
                        assert_eq!(request["sessionId"], json!(session));
                    }
                    match mode {
                        "running" => handshakes += 1,
                        "blocked" if blocked => (),
                        "waiting" => {
                            assert_eq!(turn, 1);
                            assert_eq!(handshakes, 2);
                            assert_eq!(request["question"], "Continue?");
                        }
                        "finished" => {
                            assert_eq!(turn, 2);
                            assert_eq!(handshakes, 2);
                            assert_eq!(request["verdict"], "approved");
                            if lost.is_null() {
                                lost = request;
                                continue;
                            }
                            assert!(lost == request);
                        }
                        _ => panic!("Unexpected report {mode}"),
                    }
                    json!({"status":mode,"version":request["version"].as_u64().unwrap()+1})
                }
                _ => panic!("Unexpected registry action"),
            };
            respond(socket, 200, &response).await;
        }
        assert!(!lost.is_null());
        api.grants().unwrap().pop().unwrap()
    });
    let mut input = json!({"action":"connectAgent","requestId":Uuid::new_v4(),"agentId":agent,"environmentId":environment,
        "kind":"cloud","provider":"codex","mode":"runner","name":"Owner","environmentName":"Cloud","cloudEnvironment":"env_123~opaque-A_B",
        "routineKey":"not-for-service","confirmed":true});
    let probe = registry::command(scope.clone(), "probeAgent", &input)
        .await
        .unwrap();
    assert_eq!(probe["cliVersion"], "0.178.0");
    assert_eq!(probe["runner"], "thisDevice");
    assert_eq!(probe["requiresDevice"], true);
    assert_eq!(probe["readOnly"], true);
    assert_eq!(probe["launch"], "cloud");
    assert_eq!(probe["resumeSupported"], true);
    registry::command(scope.clone(), "agent", &input)
        .await
        .unwrap();
    input["action"] = json!("verifyAgent");
    input["requestId"] = json!(Uuid::new_v4());
    registry::command(scope.clone(), "agent", &input)
        .await
        .unwrap();
    let view = registry::command(scope.clone(), "agents", &Value::Null)
        .await
        .unwrap();
    assert_eq!(view["localEnvironments"][0]["id"], json!(environment));
    assert_eq!(
        view["localEnvironments"][0]["cloudEnvironment"],
        input["cloudEnvironment"]
    );
    assert!(!view.to_string().contains("deviceKey"));
    assert!(!view.to_string().contains("original-profile"));
    let switch = home.path().join("different-account");
    fs::write(&switch, b"").unwrap();
    for action in ["verifyAgent", "grantAgent", "reauthorizeAgent"] {
        input["action"] = json!(action);
        input["requestId"] = json!(Uuid::new_v4());
        let result = registry::command(scope.clone(), "agent", &input).await;
        assert_eq!(result.unwrap_err(), PROVIDER_CHANGED);
    }
    fs::remove_file(&switch).unwrap();
    input["action"] = json!("grantAgent");
    input["executorId"] = json!(executor);
    input["projectId"] = json!(project);
    input["requestId"] = json!(Uuid::new_v4());
    input["operations"] = json!(["implement"]);
    assert!(registry::command(scope.clone(), "agent", &input)
        .await
        .is_err());
    input["operations"] = json!(["review"]);
    input["confirmed"] = json!(false);
    assert!(registry::command(scope.clone(), "agent", &input)
        .await
        .is_err());
    input["confirmed"] = json!(true);
    registry::command(scope.clone(), "agent", &input)
        .await
        .unwrap();
    let grant = tokio::time::timeout(Duration::from_secs(25), server)
        .await
        .unwrap()
        .unwrap();
    disconnect();
    assert_eq!(grant.id, executor);
    assert!(scope
        .change(false, &json!({"executorId":executor}))
        .is_err());
    let commands = fs::read_to_string(home.path().join("dispatches")).unwrap();
    assert_eq!(
        commands,
        format!("exec --cloud --env env_123~opaque-A_B --json -\nexec resume --cloud {session} --json -\n")
    );
    let tasks = fs::read_to_string(home.path().join("tasks")).unwrap();
    assert_eq!(tasks.matches("approved-answer").count(), 1);
    assert!(grant.checkout(&scope).is_ok());
    let restored = scope.grants().unwrap().pop().unwrap().environment.unwrap();
    assert!(!json!(restored).to_string().contains("original-profile"));
    assert!(!view.to_string().contains(&restored.subscription));
    assert_eq!(
        restored.check_account().await.unwrap_err(),
        PROVIDER_CHANGED
    );
    fs::remove_file(&switch).unwrap();
    assert!(restored.check_account().await.is_ok());
    let mut wrong = claim(project, "review");
    wrong["revision"] = json!("b".repeat(40));
    let work = serde_json::from_value(wrong).unwrap();
    assert!(cloud::check_revision(&grant, &work).await.is_err());
    input["action"] = json!("pauseAgent");
    input["requestId"] = json!(Uuid::new_v4());
    assert!(registry::command(scope.clone(), "agent", &input)
        .await
        .is_err());
    assert!(grant.checkout(&scope).is_err());
    assert!(!scope.grants().unwrap()[0].enabled);
}

#[tokio::test]
async fn local_full_revision_is_checked_at_pickup_and_before_results_or_questions() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let root = &grant.folder.root;
    let first = repository(root);
    let mut work: Assignment = serde_json::from_value(claim(project, "review")).unwrap();
    work.revision = Some(first.to_uppercase());
    cloud::check_local_revision(&grant, &work).await.unwrap();
    let before = worker::revision(&grant).await.unwrap();
    let second = repository(root);
    assert_ne!(first, second);
    assert_eq!(before, worker::revision(&grant).await.unwrap());
    assert!(cloud::check_local_revision(&grant, &work).await.is_err());
    for mode in ["finished", "waiting"] {
        for snapshot in [None, Some(before.clone())] {
            let outcome =
                worker::local_outcome(&grant, &work, snapshot, status(mode, "Done")).await;
            assert_eq!(outcome, status("blocked", snapshot::CHANGED));
        }
    }
    work.revision = Some("f".repeat(64));
    assert!(cloud::check_local_revision(&grant, &work).await.is_err());
    for label in [None, Some(second), Some("current draft".into())] {
        work.revision = label;
        cloud::check_local_revision(&grant, &work).await.unwrap();
        let result = worker::local_outcome(
            &grant,
            &work,
            Some(before.clone()),
            status("finished", "Done"),
        )
        .await;
        assert_eq!(result["snapshot"], before);
    }
}
