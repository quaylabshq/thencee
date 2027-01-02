use super::*;
use crate::live_runtime::inbox_recovery::{self, Recovery};
use assignment::{status, Assignment, AssignmentOperation};
use std::time::{Duration, Instant, SystemTime};

const INTERVAL: Duration = Duration::from_secs(12);
const BUSY_RECHECK: Duration = Duration::from_secs(15);
const LEGACY_CAPABILITY_RECHECK: Duration = Duration::from_secs(60);

enum Next {
    Continue,
    Wake,
    Busy,
}

/// A contended claim may miss a release notification. A legacy service
/// may also acquire general-work support while this device is idle.
async fn wake(wakes: &mut watch::Receiver<bool>, retry: Option<Duration>) -> Result<bool> {
    if let Some(deadline) = retry {
        match tokio::time::timeout(deadline, wakes.changed()).await {
            Err(_) => return Ok(true),
            Ok(result) => result.map_err(|_| STALE)?,
        }
    } else {
        wakes.changed().await.map_err(|_| STALE)?;
    }
    Ok(*wakes.borrow_and_update())
}

struct Turn {
    runtime: Arc<Runtime>,
    _reservation: std::fs::File,
    before: Option<String>,
    prompt: String,
    recovered: Option<String>,
}

pub(super) async fn revision(grant: &Grant) -> Result<String> {
    let folder = grant.folder.clone();
    blocking(move || snapshot::capture(&folder))
        .await
        .map_err(|_| snapshot::CHANGED.into())
}

fn refused(error: &str) -> bool {
    matches!(
        super::super::error_code("work", error),
        "unavailable" | "scope_changed" | "conflict" | "invalid_submission" | "provider_changed"
    )
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| STALE)?
}

impl Grant {
    pub(super) fn cloud(&self) -> bool {
        self.environment
            .as_ref()
            .is_some_and(|env| env.kind == "cloud")
    }

    async fn post(&self, scope: &Scope, key: Uuid, general_work_v2: bool) -> Result<Value> {
        self.check(scope)?;
        let mut body = self.pending.clone();
        body["deviceKey"] = json!(key);
        body["executorId"] = json!(self.id);
        if self.environment.is_some() {
            body["agentVersion"] = json!(1);
        }
        // Older services ignore query parameters but reject unknown body fields.
        let mut path = WORKERS_PATH.to_owned();
        if !self.cloud() && body["action"] == "pollExecutor" {
            path.push_str(if general_work_v2 {
                "?inboxThread=2&parallelWorker=1&generalWork=2"
            } else {
                "?inboxThread=2&parallelWorker=1&generalWork=1"
            });
            if self.selection.provider == "codex" {
                path.push_str("&resumeWorker=1");
            }
        }
        let data = sync::api_at(&scope.account, &scope.origin, "POST", &path, Some(&body)).await?;
        self.check(scope)?;
        Ok(data)
    }

    /// Revalidate ownership and the fence before dispatch, before each
    /// permission reply, and throughout a turn even with no renderer.
    pub(super) async fn renew(
        &mut self,
        scope: &Scope,
        key: Uuid,
        work: &mut Assignment,
        session: Option<&str>,
    ) -> Result<bool> {
        self.checkout(scope)?;
        let progress = status("running", "Working in the approved folder.");
        self.save(scope, work.report(session, progress))?;
        let started = SystemTime::now();
        let reply = self.post(scope, key, false).await?;
        if reply["status"] == "stale" {
            self.save(scope, Value::Null)?;
            return Ok(false);
        }
        if reply["status"] != "running" || !started.elapsed().is_ok_and(|age| age < INTERVAL) {
            return Err("Lease could not be confirmed".into());
        }
        work.version = reply["version"]
            .as_u64()
            .filter(|v| *v >= work.version)
            .ok_or(STALE)?;
        self.checkout(scope)?;
        Ok(true)
    }

    pub(super) fn acknowledge(&mut self, scope: &Scope, reply: &Value) -> Result<()> {
        if reply["status"] == "stale" {
            return self.save(scope, Value::Null);
        }
        // The service can classify a thread reply as a question or blocker.
        // Acknowledging it here prevents replaying this worker turn.
        let waiting_for_reply = reply["status"] == "waiting"
            && self.pending["mode"] == "finished"
            && self.pending["result"].is_string()
            && self.pending["evidence"].is_null();
        if reply["status"] != self.pending["mode"] && !waiting_for_reply {
            return Err(STALE.into());
        }
        if self.pending["mode"] == "running" {
            // Replaying a lost heartbeat resolves its version. It cannot
            // prove whether the native input ran, so never replay that input.
            let mut blocked = self.pending.clone();
            blocked["mode"] = json!("blocked");
            blocked["summary"] = json!(assignment::INTERRUPTED);
            blocked["version"] = json!(reply["version"].as_u64().ok_or(STALE)?);
            self.save(scope, blocked)
        } else {
            self.save(scope, Value::Null)
        }
    }
}

impl Worker {
    pub(super) async fn run(
        &self,
        scope: &Scope,
        mut grant: Grant,
        approvals: &mut mpsc::Receiver<Approval>,
    ) -> Result<()> {
        let profile = match &grant.environment {
            Some(env) => env.key_name(scope),
            None => format!("{}-{}", grant.profile, grant.id),
        };
        let create = grant.pending["action"] == "registerExecutor";
        let key = blocking(move || crate::auth::executor_key(&profile, create)).await?;
        let mut signals = None;
        let mut authorized = false;
        let mut general_work_v2 = false;
        let mut backoff = 1;
        loop {
            if !grant.enabled && grant.pending.is_null() {
                return Ok(());
            }
            if !authorized {
                match scope.supported().await {
                    Ok(info) if grant.environment.is_none() || info["agentVersion"] == 1 => {
                        general_work_v2 = info["generalWorkVersion"] == 2;
                        authorized = true
                    }
                    Ok(_) => return Err(UNAVAILABLE.into()),
                    Err(err) if refused(&err) => return Err(err),
                    Err(_) => {
                        self.show(json!({"state":"offline"}));
                        tokio::time::sleep(Duration::from_secs(backoff)).await;
                        backoff = (backoff * 2).min(60);
                        continue;
                    }
                }
            }
            if grant.enabled
                && signals.is_none()
                && !matches!(
                    grant.pending["action"].as_str(),
                    Some("registerExecutor" | "approveAgent")
                )
            {
                signals = Some(events::listen(
                    scope,
                    grant.id,
                    key,
                    grant.environment.is_some(),
                ));
            }
            if grant.pending.is_null() {
                grant.checkout(scope)?;
                grant.save(scope, json!({"action":"pollExecutor"}))?;
            }
            match self
                .exchange(scope, &mut grant, key, general_work_v2, approvals)
                .await
            {
                Ok(next) => {
                    backoff = 1;
                    if !matches!(next, Next::Continue) {
                        let wakes = signals.as_mut().ok_or(STALE)?;
                        let mut deadline = if matches!(next, Next::Busy) {
                            Some(BUSY_RECHECK)
                        } else if !general_work_v2 && !grant.cloud() {
                            Some(LEGACY_CAPABILITY_RECHECK)
                        } else {
                            None
                        };
                        while !wake(wakes, deadline.take()).await? {
                            self.show(json!({"state":"offline"}));
                        }
                        // A wake may be the first signal from an upgraded service.
                        authorized = false;
                    }
                }
                Err(err)
                    if !grant.enabled
                        && grant.pending["action"] == "registerExecutor"
                        && err.starts_with("409: ") =>
                {
                    // A name collision prevented registration. No device to pause.
                    grant.save(scope, Value::Null)?;
                    self.show(json!({"state":"paused"}));
                }
                Err(err) if refused(&err) => return Err(err),
                Err(_) => {
                    // No outstanding writer survives a lost lease. Leave the
                    // exact mutation in the account's journal for recovery.
                    authorized = false;
                    self.show(json!({"state":"offline"}));
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    backoff = (backoff * 2).min(60);
                }
            }
        }
    }

    async fn exchange(
        &self,
        scope: &Scope,
        grant: &mut Grant,
        key: Uuid,
        general_work_v2: bool,
        approvals: &mut mpsc::Receiver<Approval>,
    ) -> Result<Next> {
        if grant.pending["action"] == "approveAgent" {
            grant
                .environment
                .as_ref()
                .ok_or(STALE)?
                .check_account()
                .await?;
        }
        let reply = grant.post(scope, key, general_work_v2).await?;
        match grant.pending["action"].as_str() {
            Some("approveAgent") => {
                if grant.environment.is_none() || reply["id"] != json!(grant.id) {
                    return Err(STALE.into());
                }
                grant.save(scope, Value::Null)?;
                if let Some(app) = APP.get() {
                    let _ = app.emit("inbox-executors-changed", ());
                }
            }
            Some("registerExecutor" | "pauseExecutor") => {
                if reply["ok"] != true || reply["id"] != json!(grant.id) {
                    return Err(STALE.into());
                }
                if !grant.enabled && grant.pending["action"] == "registerExecutor" {
                    grant.save(scope, json!({"action":"pauseExecutor"}))?;
                    return Ok(Next::Continue);
                }
                grant.save(scope, Value::Null)?;
                if !grant.enabled {
                    self.show(json!({"state":"paused"}));
                }
            }
            Some("reportExecutor") => {
                grant.acknowledge(scope, &reply)?;
                self.show(json!({"state":"connecting"}));
            }
            Some("pollExecutor") => match reply["status"].as_str() {
                Some("empty" | "busy" | "stale") => {
                    grant.save(scope, Value::Null)?;
                    if reply["status"] == "busy" {
                        self.show(json!({"state":"running"}));
                        return Ok(Next::Busy);
                    }
                    self.show(json!({"state":"ready"}));
                    return Ok(if reply["status"] == "stale" {
                        Next::Continue
                    } else {
                        Next::Wake
                    });
                }
                Some("acquired") => {
                    let mut work: Assignment = serde_json::from_value(reply).map_err(|_| STALE)?;
                    let started = self.prepare(scope, grant, &work).await;
                    match started {
                        Ok(turn) => {
                            if self
                                .active(scope, grant, key, &mut work, turn, approvals)
                                .await?
                            {
                                self.show(json!({"state":"connecting"}));
                            }
                        }
                        Err(err) => {
                            let update = if err == PROVIDER_CHANGED {
                                status("blocked", PROVIDER_CHANGED)
                            } else if work.resume_only {
                                // Never send native diagnostics or private session contents.
                                let reason = match err.as_str() {
                                    snapshot::CHANGED | inbox_recovery::UNCONFIRMED | inbox_recovery::DECISION | inbox_recovery::UNFINISHED => &err,
                                    _ => "The original worker session could not be opened. Check the folder, active writers and agent sign-in.",
                                };
                                status("blocked", reason)
                            } else if err == snapshot::CHANGED {
                                status("blocked", snapshot::CHANGED)
                            } else {
                                status("failed", assignment::UNAVAILABLE)
                            };
                            grant.save(scope, work.report(work.session_id.as_deref(), update))?;
                        }
                    }
                }
                _ => return Err(STALE.into()),
            },
            _ => return Err(STALE.into()),
        }
        Ok(Next::Continue)
    }

    async fn prepare(&self, scope: &Scope, grant: &Grant, work: &Assignment) -> Result<Turn> {
        grant.checkout(scope)?;
        work.validate(grant, &scope.db()?)?;
        let prompt = work.prompt()?;
        let general_work = work.operation == AssignmentOperation::Task && !work.inbox_thread;
        let mut settings =
            grant.worker_settings(&scope.db()?, work.inbox_thread || general_work)?;
        if general_work {
            settings.run_without_approval_prompts = false;
        }
        let lock = work.reserve(grant)?;
        let before = if work.coordinated && work.operation != AssignmentOperation::Task {
            let current = revision(grant).await?;
            if !work.snapshot.is_empty() && current != work.snapshot {
                return Err(snapshot::CHANGED.into());
            }
            Some(current)
        } else {
            None
        };
        if grant.cloud() {
            return Err(STALE.into());
        }
        revision::check_local_revision(grant, work).await?;
        if let Some(env) = &grant.environment {
            env.check_account().await?;
        }
        let root = grant.folder.root.clone();
        let provider = grant.selection.provider.clone();
        let native_id = work.session_id.clone();
        let access = if work.resume_only {
            AssignmentAccess::Conclude
        } else {
            work.access()
        };
        let inbox_thread = work.inbox_thread;
        let subscription = grant
            .environment
            .as_ref()
            .map(|env| env.subscription.clone());
        let previous = work.previous_attempt_id;
        let (runtime, recovered) = blocking(move || {
            let runtime = Runtime::assignment(
                &provider,
                native_id.as_deref(),
                &root,
                access,
                inbox_thread,
                subscription,
                settings,
            )?;
            let recovered = match previous.map(|id| runtime.recover_inbox(id)).transpose()? {
                Some(Recovery::Completed(reply)) => Some(reply),
                Some(Recovery::Interrupted) | None => None,
            };
            Ok((runtime, recovered))
        })
        .await?;
        work.bind(grant, scope, runtime.native_id())?;
        Ok(Turn {
            runtime: Arc::new(runtime),
            _reservation: lock,
            before,
            prompt,
            recovered,
        })
    }

    async fn active(
        &self,
        scope: &Scope,
        grant: &mut Grant,
        key: Uuid,
        work: &mut Assignment,
        turn: Turn,
        approvals: &mut mpsc::Receiver<Approval>,
    ) -> Result<bool> {
        let runtime = &turn.runtime;
        *self.runtime.lock().map_err(|_| STALE)? = Arc::downgrade(runtime);
        let session = runtime.native_id();
        let mut updates = runtime.changes();
        if !grant.renew(scope, key, work, Some(session)).await? {
            return Ok(false);
        }
        let command = work.attempt_id.to_string();
        let mut deadline = Instant::now() + INTERVAL;
        let rt = runtime.clone();
        let text = turn.prompt;
        let id = command.clone();
        if *self.stop.borrow() {
            return Err(STALE.into());
        }
        if let Some(reply) = turn.recovered {
            let outcome = work.result(&json!({"messages":[{"role":"assistant","text":reply}]}));
            let outcome = local_outcome(grant, work, turn.before, outcome).await;
            grant.save(scope, work.report(Some(session), outcome))?;
            return Ok(true);
        }
        let mut pending_decision = false;
        let delivery =
            blocking(move || rt.submit_claim(&text, &id, None, &Default::default())).await;
        let outcome = loop {
            if delivery.is_err() || runtime.drain().is_err() {
                break status("blocked", assignment::INTERRUPTED);
            }
            let mut view = runtime.snapshot();
            let mut visible =
                json!({"state":"running","assignmentId":work.assignment_id,"sessionId":session});
            match view["state"].as_str() {
                Some("approval") => {
                    if !pending_decision && work.inbox_thread {
                        work.pending_decision(&grant.check(scope)?, true)?;
                        pending_decision = true;
                    }
                    visible["state"] = json!("approval");
                    visible["approval"] = view["approval"].clone();
                }
                Some("working") => (),
                Some("idle") if runtime.confirmed(&command) => break work.result(&view),
                _ => break status("blocked", assignment::INTERRUPTED),
            }
            self.show(visible);
            let approval = tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline.into()) => None,
                Some(request) = approvals.recv() => Some(request),
                change = updates.changed() => {
                    if change.is_err() {break status("blocked",assignment::INTERRUPTED);}
                    continue;
                }
            };
            if !grant.renew(scope, key, work, Some(session)).await? {
                return Ok(false);
            }
            deadline = Instant::now() + INTERVAL;
            if let Some(request) = approval {
                let rt = runtime.clone();
                let preview = view["approval"].take();
                let input = request.input;
                let allowed = input["allow"] == true;
                let result = blocking(move || reply(&rt, &preview, &input)).await;
                if pending_decision && result.is_ok() && allowed {
                    work.pending_decision(&grant.check(scope)?, false)?;
                    pending_decision = false;
                }
                let _ = request.reply.send(result);
            }
        };
        let outcome = if pending_decision && outcome["mode"] == "blocked" {
            status("blocked", inbox_recovery::DECISION)
        } else {
            local_outcome(grant, work, turn.before, outcome).await
        };
        grant.save(scope, work.report(Some(session), outcome))?;
        Ok(true)
    }
}

pub(super) async fn local_outcome(
    grant: &Grant,
    work: &Assignment,
    before: Option<String>,
    mut outcome: Value,
) -> Value {
    if !matches!(outcome["mode"].as_str(), Some("finished" | "waiting")) {
        return outcome;
    }
    if let Some(before) = before {
        match revision(grant).await {
            Ok(after) if before == after || work.access().edits() => {
                outcome["snapshot"] = json!(after);
            }
            _ => return status("blocked", snapshot::CHANGED),
        }
    }
    if revision::check_local_revision(grant, work).await.is_err() {
        return status("blocked", snapshot::CHANGED);
    }
    outcome
}

fn reply(runtime: &Runtime, preview: &Value, input: &Value) -> Result<()> {
    let id = input["approvalId"].as_str().ok_or(STALE)?;
    if preview["id"] != id {
        return Err(STALE.into());
    }
    let allow = input["allow"].as_bool().ok_or(INVALID)?;
    if preview["questions"].is_array() {
        runtime.answer(id, &json!({"skip":!allow,"answers":input["answers"]}))
    } else {
        runtime.approve(id, allow)
    }
}

#[cfg(test)]
#[tokio::test]
async fn busy_or_legacy_capability_deadlines_retry_without_a_wake() {
    let (sender, mut signals) = watch::channel(true);
    let short = Duration::from_millis(15);
    assert!(tokio::time::timeout(short, wake(&mut signals, None))
        .await
        .is_err());
    assert!(wake(&mut signals, Some(short)).await.unwrap());
    sender.send_replace(true);
    assert!(
        tokio::time::timeout(short, wake(&mut signals, Some(BUSY_RECHECK)))
            .await
            .unwrap()
            .unwrap()
    );
    sender.send_replace(false);
    assert!(!wake(&mut signals, Some(short)).await.unwrap());
    drop(sender);
    assert!(wake(&mut signals, Some(short)).await.is_err());
}
