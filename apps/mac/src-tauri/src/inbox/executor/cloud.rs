//! A subscription-backed desktop runner for a saved cloud environment.
//! Only the provider's JSONL stream can supply a session and terminal result.
//! The journaled running receipt precedes the subprocess, even on first use.
use super::*;
use assignment::{status, Assignment};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const REVISION_COMMAND: &str = "git rev-parse HEAD && git status --porcelain";
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;

pub(super) async fn git(grant: &Grant, args: &[&str]) -> Result<std::process::Output> {
    let mut cmd = Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/git"
    } else {
        "git"
    });
    cmd.current_dir(&grant.folder.root)
        .env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_NO_LAZY_FETCH", "1")
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "core.hooksPath=/dev/null",
        ])
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| snapshot::CHANGED)?
        .map_err(|_| snapshot::CHANGED.into())
}

async fn check_head(grant: &Grant, revision: &str) -> Result<()> {
    let head = git(grant, &["rev-parse", "--verify", "HEAD"]).await?;
    if !head.status.success()
        || !head
            .stdout
            .trim_ascii()
            .eq_ignore_ascii_case(revision.as_bytes())
    {
        return Err(snapshot::CHANGED.into());
    }
    Ok(())
}

// Local work may name a draft or a branch. A full object ID pins the
// checkout even if two commits have exactly the same working-tree files.
pub(super) async fn check_local_revision(grant: &Grant, work: &Assignment) -> Result<()> {
    let Some(revision) = work.revision.as_deref().map(str::trim) else {
        return Ok(());
    };
    if matches!(revision.len(), 40 | 64) && revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        check_head(grant, revision).await?;
    }
    Ok(())
}

pub(super) async fn check_revision(grant: &Grant, work: &Assignment) -> Result<()> {
    let revision = work.revision.as_deref().ok_or(snapshot::CHANGED)?;
    if !matches!(revision.len(), 40 | 64)
        || !revision
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || work.operation.access() != AssignmentAccess::Read
        || !grant.folder.root.join(".git").exists()
    {
        return Err(snapshot::CHANGED.into());
    }
    // 'status' can execute checkout filters from a local git configuration.
    if git(grant, &["config", "--get-regexp", r"^filter\."])
        .await?
        .status
        .code()
        != Some(1)
    {
        return Err(snapshot::CHANGED.into());
    }
    check_head(grant, revision).await?;
    let status = git(
        grant,
        &["status", "--porcelain", "--untracked-files=normal"],
    )
    .await?;
    if !status.status.success() || !status.stdout.is_empty() {
        return Err(snapshot::CHANGED.into());
    }
    Ok(())
}

fn command(grant: &Grant, session: Option<&str>) -> Result<Command> {
    let mut cmd = probe::cloud_command(&grant.folder.root)?;
    let env = grant
        .environment
        .as_ref()
        .filter(|e| e.kind == "cloud" && e.provider == "codex")
        .ok_or(INVALID)?;
    cmd.arg("exec");
    if let Some(id) = session {
        if Uuid::parse_str(id).is_err() {
            return Err(STALE.into());
        }
        cmd.args(["resume", "--cloud", id]);
    } else {
        cmd.args([
            "--cloud",
            "--env",
            env.cloud_environment.as_deref().ok_or(INVALID)?,
        ]);
    }
    cmd.args(["--json", "-"]).stdin(Stdio::piped());
    Ok(Command::from(cmd))
}

#[derive(Default)]
struct Stream {
    session: Option<String>,
    started: bool,
    matched: bool,
    result: Option<String>,
    completed: bool,
}

impl Stream {
    fn event(&mut self, event: &Value, work: &Assignment) -> Result<()> {
        if self.completed {
            return Err(STALE.into());
        }
        match event["type"].as_str() {
            Some("thread.started") if self.session.is_none() => {
                let id = event["thread_id"].as_str().ok_or(STALE)?;
                if Uuid::parse_str(id).is_err()
                    || work
                        .session_id
                        .as_ref()
                        .is_some_and(|expected| expected != id)
                {
                    return Err(STALE.into());
                }
                self.session = Some(id.to_owned());
            }
            Some("turn.started") if self.session.is_some() && !self.started => self.started = true,
            Some("item.started" | "item.updated" | "item.completed") if self.started => {
                let item = &event["item"];
                self.result = None;
                match item["type"].as_str() {
                    Some("file_change" | "mcp_tool_call") => return Err(STALE.into()),
                    // A later command may change the checkout, even when it
                    // fails or has not yet delivered its completion event.
                    Some("command_execution") => self.matched = false,
                    _ => (),
                }
                if event["type"] == "item.completed" {
                    match item["type"].as_str() {
                        Some("command_execution") => {
                            let cmd = item["command"].as_str().unwrap_or_default();
                            let exact = cmd == REVISION_COMMAND
                                || ["/bin/sh", "/bin/zsh", "/bin/bash", "sh", "bash", "zsh"]
                                    .iter()
                                    .any(|shell| {
                                        cmd == format!("{shell} -lc '{REVISION_COMMAND}'")
                                            || cmd == format!("{shell} -c '{REVISION_COMMAND}'")
                                    });
                            if exact {
                                self.matched = item["exit_code"] == 0
                                    && item["aggregated_output"].as_str().map(str::trim)
                                        == work.revision.as_deref();
                                if !self.matched {
                                    return Err(snapshot::CHANGED.into());
                                }
                            }
                        }
                        Some("agent_message") => {
                            self.result = item["text"].as_str().map(str::to_owned)
                        }
                        _ => (),
                    }
                }
            }
            Some("turn.completed") if self.started => self.completed = true,
            _ => return Err(STALE.into()),
        }
        Ok(())
    }

    fn outcome(&self, work: &Assignment) -> Value {
        if !self.completed {
            return status("blocked", assignment::INTERRUPTED);
        }
        let result = work.result(&json!({"messages":[{"role":"assistant","text":self.result}]}));
        if !self.matched && matches!(result["mode"].as_str(), Some("finished" | "waiting")) {
            return status("blocked", snapshot::CHANGED);
        }
        result
    }
}

pub(super) async fn dispatch(
    scope: &Scope,
    grant: &mut Grant,
    key: Uuid,
    work: &mut Assignment,
    prompt: &str,
    worker: &Worker,
) -> Result<()> {
    let mut stream = Stream::default();
    let task=format!("Use the saved cloud environment only. Run this exact read-only command first and again as your last command in the repository root before reporting a result or asking a question: `{REVISION_COMMAND}`. Stop and report a blocker if the output is not exactly the requested full revision on a clean checkout. Never edit, run tests or use integrations.\n{prompt}");
    let mut child = command(grant, work.session_id.as_deref())?
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| assignment::SESSION)?;
    let mut input = child.stdin.take().ok_or(STALE)?;
    let mut output = BufReader::new(child.stdout.take().ok_or(STALE)?.take(MAX_OUTPUT));
    let mut line = vec![];
    let mut deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    let mut renewing = false;
    let run = async {
        tokio::time::timeout(Duration::from_secs(8), input.write_all(task.as_bytes()))
            .await
            .map_err(|_| STALE)?
            .map_err(|_| STALE)?;
        drop(input);
        loop {
            tokio::select! {
                biased;
                _=tokio::time::sleep_until(deadline)=>(),
                n=output.read_until(b'\n',&mut line)=>{
                    if n.map_err(|_|STALE)?==0{break;}
                    if line.last()!=Some(&b'\n') || line.len()>4*1024*1024{return Err(STALE.to_owned());}
                    let event:Value=serde_json::from_slice(&line).map_err(|_|STALE)?;
                    line.clear();
                    stream.event(&event,work)?;
                    if event["type"]!="thread.started"{continue;}
                    let id=stream.session.as_deref().ok_or(STALE)?;
                    work.bind(grant,scope,id)?;
                    worker.show(json!({"state":"running","assignmentId":work.assignment_id,"sessionId":id}));
                }
            }
            let session = stream
                .session
                .as_deref()
                .or(work.session_id.as_deref())
                .map(str::to_owned);
            renewing = true;
            if !grant.renew(scope, key, work, session.as_deref()).await? {
                return Err(STALE.to_owned());
            }
            renewing = false;
            deadline = tokio::time::Instant::now() + Duration::from_secs(12);
        }
        if output.into_inner().limit() == 0 || !child.wait().await.map_err(|_| STALE)?.success() {
            return Err(STALE.to_owned());
        }
        Ok(())
    };
    let result = tokio::time::timeout(Duration::from_secs(3600), run).await;
    // Never replace an unresolved heartbeat or a service rejection. Its
    // receipt must reconcile before any later work can be considered.
    if grant.pending["mode"] != "running" {
        return Ok(());
    }
    if renewing {
        return Err("Could not confirm cloud lease".into());
    }
    let mut outcome = match result {
        Ok(Ok(())) => stream.outcome(work),
        Ok(Err(err)) if err == snapshot::CHANGED => status("blocked", snapshot::CHANGED),
        _ => status("blocked", assignment::INTERRUPTED),
    };
    if matches!(outcome["mode"].as_str(), Some("finished" | "waiting")) {
        if check_revision(grant, work).await.is_err()
            || work.coordinated && worker::revision(grant).await.as_ref() != Ok(&work.snapshot)
        {
            outcome = status("blocked", snapshot::CHANGED);
        } else if work.coordinated {
            outcome["snapshot"] = json!(work.snapshot);
        }
    }
    grant.save(
        scope,
        work.report(
            stream.session.as_deref().or(work.session_id.as_deref()),
            outcome,
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_later_command_invalidates_the_revision_for_both_completion_and_decisions() {
        let mut data = super::super::tests::claim(Uuid::new_v4(), "investigate");
        data["revision"] = json!("a".repeat(40));
        let work: Assignment = serde_json::from_value(data).unwrap();
        let proof = json!({"type":"item.completed","item":{"type":"command_execution","command":REVISION_COMMAND,
            "exit_code":0,"aggregated_output":work.revision}});
        let next = json!({"type":"item.completed","item":{"type":"command_execution",
            "command":"git log -1", "exit_code":0}});
        for report in [
            json!({"mode":"waiting","summary":"Checked","question":"Continue?"}),
            json!({"mode":"finished","summary":"Checked","result":"Done","evidence":"Checked history",
                "steps":[{"id":"first","status":"done","evidence":"Compared history"}]}),
        ] {
            for rechecked in [false, true] {
                let mut stream = Stream::default();
                stream
                    .event(
                        &json!({"type":"thread.started","thread_id":Uuid::new_v4()}),
                        &work,
                    )
                    .unwrap();
                stream
                    .event(&json!({"type":"turn.started"}), &work)
                    .unwrap();
                stream.event(&proof, &work).unwrap();
                stream.event(&next, &work).unwrap();
                if rechecked {
                    stream.event(&proof, &work).unwrap();
                }
                stream.event(&json!({"type":"item.completed","item":{"type":"agent_message","text":report.to_string()}}), &work).unwrap();
                stream
                    .event(&json!({"type":"turn.completed"}), &work)
                    .unwrap();
                let outcome = stream.outcome(&work);
                if rechecked {
                    assert_eq!(outcome["mode"], report["mode"]);
                } else {
                    assert_eq!(outcome["mode"], "blocked");
                    assert_eq!(outcome["summary"], snapshot::CHANGED);
                }
            }
        }
    }

    #[test]
    fn cloud_receipts_cannot_replace_a_session_or_certify_an_unobserved_revision() {
        let mut data = super::super::tests::claim(Uuid::new_v4(), "investigate");
        data["revision"] = json!("a".repeat(40));
        let mut work: Assignment = serde_json::from_value(data).unwrap();
        let mut stream = Stream::default();
        let id = Uuid::new_v4();
        work.session_id = Some(id.to_string());
        assert!(stream
            .event(
                &json!({"type":"thread.started","thread_id":Uuid::new_v4()}),
                &work
            )
            .is_err());
        stream
            .event(&json!({"type":"thread.started","thread_id":id}), &work)
            .unwrap();
        assert_eq!(stream.outcome(&work)["mode"], "blocked");
        stream
            .event(&json!({"type":"turn.started"}), &work)
            .unwrap();
        assert!(stream.event(&json!({"type":"item.completed","item":{"type":"command_execution","command":REVISION_COMMAND,
            "exit_code":0,"aggregated_output":"b".repeat(40)}}),&work).is_err());
        let reply = json!({"mode":"waiting","summary":"Progress","question":"Continue?"});
        stream.event(&json!({"type":"item.completed","item":{"type":"agent_message","text":reply.to_string()}}),&work).unwrap();
        stream
            .event(&json!({"type":"turn.completed"}), &work)
            .unwrap();
        assert_eq!(stream.outcome(&work)["mode"], "blocked");
        assert!(stream
            .event(&json!({"type":"turn.started"}), &work)
            .is_err());
    }
}
