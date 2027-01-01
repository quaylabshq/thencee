use super::*;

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

#[tokio::test]
async fn local_full_revision_is_checked_at_pickup_and_before_results_or_questions() {
    let (_home, scope, project) = fixture();
    let grant = scope.change(true, &selection(project, "claude")).unwrap();
    let root = &grant.folder.root;
    let first = repository(root);
    let mut work: Assignment = serde_json::from_value(claim(project, "review")).unwrap();
    work.revision = Some(first.to_uppercase());
    revision::check_local_revision(&grant, &work).await.unwrap();
    let before = worker::revision(&grant).await.unwrap();
    let second = repository(root);
    assert_ne!(first, second);
    assert_eq!(before, worker::revision(&grant).await.unwrap());
    assert!(revision::check_local_revision(&grant, &work).await.is_err());
    for mode in ["finished", "waiting"] {
        for snapshot in [None, Some(before.clone())] {
            let outcome =
                worker::local_outcome(&grant, &work, snapshot, status(mode, "Done")).await;
            assert_eq!(outcome, status("blocked", snapshot::CHANGED));
        }
    }
    work.revision = Some("f".repeat(64));
    assert!(revision::check_local_revision(&grant, &work).await.is_err());
    for label in [None, Some(second), Some("current draft".into())] {
        work.revision = label;
        revision::check_local_revision(&grant, &work).await.unwrap();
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

#[cfg(unix)]
#[test]
fn continuation_requires_the_exact_local_binding_and_never_repeats_the_brief() {
    let (home, scope, project) = fixture();
    std::os::unix::fs::symlink("/usr/bin/true", home.path().join(".local/bin/codex")).unwrap();
    let grant = scope.change(true, &selection(project, "codex")).unwrap();
    let session = Uuid::new_v4().to_string();
    let mut original = claim(project, "task");
    original["inboxThread"] = json!(true);
    original["coordinated"] = json!(true);
    original["approvedOperations"] = json!(["test", "implement"]);
    let work: Assignment = serde_json::from_value(original.clone()).unwrap();
    work.bind(&grant, &scope, &session).unwrap();
    let packet = json!({
        "assignmentId":work.assignment_id,"attemptId":Uuid::new_v4(),"previousAttemptId":work.attempt_id,
        "workId":work.work_id,"version":6,"fence":2,"sessionId":session,
        "operation":"task","projectId":project,"coordinated":true,"inboxThread":true,
        "approvedOperations":["implement","test"],"resumeOnly":true
    });
    let db = scope.db().unwrap();
    let resume: Assignment = serde_json::from_value(packet.clone()).unwrap();
    resume.validate(&grant, &db).unwrap();
    let prompt = resume.prompt().unwrap();
    assert_eq!(prompt, assignment::CONTINUE);
    assert!(!prompt.contains("probe-one") && !prompt.contains("A bounded change"));
    for (name, value) in [
        ("attemptId", json!(work.attempt_id)),
        ("previousAttemptId", Value::Null),
        ("workId", json!(Uuid::new_v4())),
        ("sessionId", json!(Uuid::new_v4())),
        ("assignmentId", json!(Uuid::new_v4())),
        ("projectId", json!(Uuid::new_v4())),
        ("fence", json!(1)),
        ("goal", json!("Repeat the tests")),
        ("answer", json!("Approved")),
        ("workerInstruction", json!("Start over")),
        ("coordinated", json!(false)),
        ("resumeOnly", json!(false)),
    ] {
        let mut bad = packet.clone();
        bad[name] = value;
        let attempt: Assignment = serde_json::from_value(bad).unwrap();
        assert!(attempt.validate(&grant, &db).is_err(), "{name}");
    }
    work.pending_decision(&db, true).unwrap();
    drop(db);
    let reopened = scope.db().unwrap();
    assert_eq!(
        resume.validate(&grant, &reopened).unwrap_err(),
        crate::live_runtime::inbox_recovery::DECISION
    );
    work.pending_decision(&reopened, false).unwrap();
    resume.validate(&grant, &reopened).unwrap();
}
