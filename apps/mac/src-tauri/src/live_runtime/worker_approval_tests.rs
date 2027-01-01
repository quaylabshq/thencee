//! Installed providers, disposable homes and a synthetic pull request on loopback.
use super::*;

#[test]
fn worker_options_require_the_current_native_catalog() {
    let catalog = [
        json!({"id":"fast","efforts":["low","high"]}),
        json!({"id":"basic","efforts":[]}),
    ];
    let mut worker: WorkerSettings = serde_json::from_value(json!({})).unwrap();
    assert_eq!(worker, WorkerSettings::default());
    worker.validate(&[]).unwrap();
    worker.effort = "low".into();
    assert!(worker.validate(&catalog).is_err());
    worker.model = "fast".into();
    worker.validate(&catalog).unwrap();
    assert!(worker.validate(&[]).is_err());
    worker.effort = "unknown".into();
    assert!(worker.validate(&catalog).is_err());
    worker.model = "basic".into();
    worker.effort = "high".into();
    assert!(worker.validate(&catalog).is_err());
    worker.effort.clear();
    worker.validate(&catalog).unwrap();
    worker.model = "missing".into();
    assert!(worker.validate(&catalog).is_err());
    assert!(
        serde_json::from_value::<WorkerSettings>(json!({"runWithoutApprovalPrompts":1})).is_err()
    );
}

#[test]
fn model_echo_does_not_start_a_turn_or_acknowledge_a_prompt() {
    let mut session = Session::new(Protocol::Stream, PathBuf::new(), Some("one"));
    let mut echo = json!({"type":"user","session_id":"one","isReplay":true,
        "local_command_run":{"command":"model"}});
    stream::event(&mut session, &echo).unwrap();
    assert!(session.turn.is_none() && session.messages.is_empty());
    echo["local_command_run"] = Value::Null;
    assert!(stream::event(&mut session, &echo).is_err());
}

fn isolated_workspace() -> PathBuf {
    let root = std::env::current_dir().unwrap();
    let base = root.parent().unwrap();
    assert_eq!(
        base.parent().unwrap(),
        Path::new("/tmp").canonicalize().unwrap()
    );
    let home = base.join("home");
    assert_eq!(crate::db::home().unwrap(), home);
    assert_eq!(crate::native::codex_home().unwrap(), home.join("rpc"));
    assert_eq!(crate::native::claude_home().unwrap(), home.join("stream"));
    assert_eq!(std::env::var("ANTHROPIC_API_KEY").unwrap(), "local-fixture");
    let origin = std::env::var("ANTHROPIC_BASE_URL").unwrap();
    assert!(origin.starts_with("http://127.0.0.1:"));
    let config = std::fs::read_to_string(home.join("rpc/config.toml")).unwrap();
    assert!(config.contains(&format!(r#"base_url = "{origin}/v1""#)));
    root
}

#[tokio::test]
#[ignore = "requires isolated installed providers and loopback inference"]
async fn installed_worker_approval_modes() {
    let cwd = isolated_workspace();
    let tool = std::env::var("TEST_PROVIDER").unwrap();
    let catalog = worker_models(&tool).unwrap();
    let chosen = catalog
        .iter()
        .find(|m| {
            (if tool == "claude" {
                m["id"] == "sonnet"
            } else {
                m["id"] != "gpt-5.4"
            }) && m["efforts"].as_array().is_some_and(|options| {
                ["high", "low"]
                    .iter()
                    .all(|level| options.iter().any(|v| v == level))
            })
        })
        .expect("selectable model with reasoning levels");
    let mut defaults = None;
    let mut original = None;
    // First save a normal reply. Every subsequent turn requests the same
    // read-only command. A pending permission is never answered.
    for (step, (resume, enabled)) in [
        (false, false),
        (true, true),
        (true, true),
        (true, false),
        (false, true),
        (false, false),
    ]
    .into_iter()
    .enumerate()
    {
        let id = if resume { original.as_deref() } else { None };
        let mut worker = WorkerSettings {
            run_without_approval_prompts: enabled,
            ..Default::default()
        };
        if enabled {
            worker.model = chosen["id"].as_str().unwrap().to_owned();
            worker.effort = if step == 2 { "low" } else { "high" }.into();
        }
        let runtime = Runtime::assignment(
            &tool,
            id,
            &cwd,
            AssignmentAccess::EditAndTest,
            true,
            None,
            worker.clone(),
        )
        .unwrap();
        if step == 0 {
            original = Some(runtime.native_id().to_owned());
        } else {
            assert_eq!(original.as_deref() == Some(runtime.native_id()), resume);
        }
        let expected = match (tool.as_str(), enabled) {
            ("claude", true) => "Bypass permissions",
            ("claude", false) => "Default",
            ("codex", true) => "Full access · Never ask",
            ("codex", false) => "Default · Ask when needed",
            _ => panic!("unexpected provider"),
        };
        {
            let conn = runtime.connection.lock().unwrap();
            let session = &conn.session;
            assert_eq!(session.permission_mode, expected);
            let current = (session.model.clone(), session.effort.clone());
            eprintln!("{tool} step {step} native model and reasoning {current:?}");
            if enabled {
                assert_eq!(current, (worker.model, worker.effort));
            } else {
                assert!(!current.0.is_empty());
                assert_eq!(&current, defaults.get_or_insert_with(|| current.clone()));
            }
        }
        let command = Uuid::new_v4().to_string();
        let mut changes = runtime.changes();
        runtime
            .submit_claim(
                &format!("probe-worker-{step}"),
                &command,
                None,
                &Images::default(),
            )
            .unwrap();
        let view = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                runtime.drain().unwrap();
                let view = runtime.snapshot();
                assert!(view["error"].is_null());
                if view["state"] == "approval"
                    || view["state"] == "idle" && runtime.confirmed(&command)
                {
                    break view;
                }
                changes.changed().await.unwrap();
            }
        })
        .await
        .expect("native reply or owner request");
        if step > 0 && !enabled {
            assert_eq!(view["state"], "approval");
            assert!(view["approval"]["description"]
                .as_str()
                .unwrap()
                .contains("/pulls/631"));
            // Cancel the turn without ever answering the permission request.
            runtime.interrupt().unwrap();
        } else {
            assert_eq!(view["state"], "idle");
            assert!(view["approval"].is_null());
            assert_eq!(runtime.used_tools(), enabled);
            assert!(view["messages"][0]["text"]
                .as_str()
                .unwrap()
                .contains("from local fixture"));
        }
        eprintln!(
            "{tool} step {step} resumed={resume} mode={expected} state={}",
            view["state"]
        );
    }
    if tool == "codex" {
        interrupted_turn(&cwd).await;
    }
}

async fn interrupted_turn(cwd: &Path) {
    use inbox_recovery::Recovery;
    let initial = Uuid::new_v4();
    let followup = Uuid::new_v4();
    let resume = |id: &str| {
        Runtime::assignment(
            "codex",
            Some(id),
            cwd,
            AssignmentAccess::Conclude,
            true,
            None,
            WorkerSettings {
                run_without_approval_prompts: true,
                ..Default::default()
            },
        )
        .unwrap()
    };
    let first = Runtime::assignment(
        "codex",
        None,
        cwd,
        AssignmentAccess::EditAndTest,
        true,
        None,
        WorkerSettings {
            run_without_approval_prompts: true,
            ..Default::default()
        },
    )
    .unwrap();
    let id = first.native_id().to_owned();
    first
        .submit_claim(
            "probe-recovery",
            &initial.to_string(),
            None,
            &Images::default(),
        )
        .unwrap();
    // The loopback service holds the reply after the command has returned.
    tokio::time::timeout(Duration::from_secs(15), async {
        while !cwd.join("received-result").exists() {
            first.drain().unwrap();
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    first.interrupt().unwrap();
    drop(first);

    let next = resume(&id);
    assert_eq!(next.native_id(), id);
    assert!(matches!(
        next.recover_inbox(initial),
        Ok(Recovery::Interrupted)
    ));
    assert!(next.recover_inbox(Uuid::new_v4()).is_err());
    next.submit_claim(
        "probe-conclude",
        &followup.to_string(),
        None,
        &Images::default(),
    )
    .unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            next.drain().unwrap();
            if next.snapshot()["state"] == "idle" && next.confirmed(&followup.to_string()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    assert!(!next.used_tools());
    drop(next);

    let last = resume(&id);
    assert!(last.recover_inbox(initial).is_err());
    for _ in 0..2 {
        assert!(
            matches!(last.recover_inbox(followup),Ok(Recovery::Completed(reply)) if reply.contains("from local fixture"))
        );
    }
}

#[test]
fn the_same_worker_keeps_narrow_project_grants_restricted() {
    let settings = WorkerSettings {
        run_without_approval_prompts: true,
        model: "fast".into(),
        effort: "low".into(),
    };
    for access in [
        AssignmentAccess::Conclude,
        AssignmentAccess::Read,
        AssignmentAccess::Edit,
        AssignmentAccess::Test,
    ] {
        let scoped = access.worker_settings(settings.clone());
        assert!(!scoped.run_without_approval_prompts);
        assert_eq!(scoped.model, settings.model);
        assert_eq!(scoped.effort, settings.effort);
    }
    assert!(
        AssignmentAccess::EditAndTest
            .worker_settings(settings)
            .run_without_approval_prompts
    );
    assert!(
        !AssignmentAccess::EditAndTest
            .worker_settings(WorkerSettings::default())
            .run_without_approval_prompts
    );
}
