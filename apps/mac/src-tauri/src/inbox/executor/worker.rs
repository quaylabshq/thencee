use super::*;
use assignment::{status, Assignment};
use std::time::{Duration, Instant, SystemTime};

const INTERVAL: Duration = Duration::from_secs(12);
const BUSY_RECHECK: Duration = Duration::from_secs(15);

enum Next {
    Continue,
    Wake,
    Busy,
}

/// Only a contended claim needs a deadline. Its release notification may
/// have committed just before another device queued this assignment.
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
}

async fn revision(grant: &Grant) -> Result<String> {
    let folder = grant.folder.clone();
    blocking(move || snapshot::capture(&folder))
        .await
        .map_err(|_| snapshot::CHANGED.into())
}

fn refused(error: &str) -> bool {
    matches!(
        super::super::error_code("work", error),
        "unavailable" | "scope_changed" | "conflict" | "invalid_submission"
    )
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| STALE)?
}

impl Grant {
    async fn post(&self, scope: &Scope, key: Uuid) -> Result<Value> {
        self.check(scope)?;
        let mut body = self.pending.clone();
        body["deviceKey"] = json!(key);
        body["executorId"] = json!(self.id);
        let data = sync::api_at(
            &scope.account,
            &scope.origin,
            "POST",
            WORKERS_PATH,
            Some(&body),
        )
        .await?;
        self.check(scope)?;
        Ok(data)
    }

    /// Revalidate ownership and the fence before dispatch, before each
    /// permission reply, and throughout a turn even with no renderer.
    async fn renew(
        &mut self,
        scope: &Scope,
        key: Uuid,
        work: &mut Assignment,
        session: &str,
    ) -> Result<bool> {
        self.checkout(scope)?;
        self.save(
            scope,
            work.report(
                Some(session),
                status("running", "Working in the approved folder."),
            ),
        )?;
        let started = SystemTime::now();
        let reply = self.post(scope, key).await?;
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
        if reply["status"] != self.pending["mode"] {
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
        let profile = format!("{}-{}", grant.profile, grant.id);
        let create = grant.pending["action"] == "registerExecutor";
        let key = blocking(move || crate::auth::executor_key(&profile, create)).await?;
        let mut signals = None;
        let mut authorized = false;
        let mut backoff = 1;
        loop {
            if !grant.enabled && grant.pending.is_null() {
                return Ok(());
            }
            if !authorized {
                match scope.supported().await {
                    Ok(()) => authorized = true,
                    Err(err) if refused(&err) => return Err(err),
                    Err(_) => {
                        self.show(json!({"state":"offline"}));
                        tokio::time::sleep(Duration::from_secs(backoff)).await;
                        backoff = (backoff * 2).min(60);
                        continue;
                    }
                }
            }
            if grant.enabled && signals.is_none() && grant.pending["action"] != "registerExecutor" {
                signals = Some(events::listen(scope, grant.id, key));
            }
            if grant.pending.is_null() {
                grant.checkout(scope)?;
                grant.save(scope, json!({"action":"pollExecutor"}))?;
            }
            match self.exchange(scope, &mut grant, key, approvals).await {
                Ok(next) => {
                    backoff = 1;
                    if !matches!(next, Next::Continue) {
                        let wakes = signals.as_mut().ok_or(STALE)?;
                        let mut deadline = matches!(next, Next::Busy).then_some(BUSY_RECHECK);
                        while !wake(wakes, deadline.take()).await? {
                            self.show(json!({"state":"offline"}));
                        }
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
        approvals: &mut mpsc::Receiver<Approval>,
    ) -> Result<Next> {
        let reply = grant.post(scope, key).await?;
        match grant.pending["action"].as_str() {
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
                            *self.runtime.lock().map_err(|_| STALE)? =
                                Arc::downgrade(&turn.runtime);
                            if self
                                .active(scope, grant, key, &mut work, turn, approvals)
                                .await?
                            {
                                self.show(json!({"state":"connecting"}));
                            }
                        }
                        Err(err) => {
                            let update = if err == snapshot::CHANGED {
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
        let lock = assignment::reserve(&grant.folder, work.operation)?;
        let before = if work.coordinated {
            let current = revision(grant).await?;
            if !work.snapshot.is_empty() && current != work.snapshot {
                return Err(snapshot::CHANGED.into());
            }
            Some(current)
        } else {
            None
        };
        let root = grant.folder.root.clone();
        let provider = grant.selection.provider.clone();
        let native_id = work.session_id.clone();
        let access = work.operation.access();
        let runtime =
            blocking(move || Runtime::assignment(&provider, native_id.as_deref(), &root, access))
                .await?;
        work.bind(grant, scope, runtime.native_id())?;
        Ok(Turn {
            runtime: Arc::new(runtime),
            _reservation: lock,
            before,
            prompt,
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
        let session = runtime.native_id();
        let mut updates = runtime.changes();
        if !grant.renew(scope, key, work, session).await? {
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
        let delivery =
            blocking(move || rt.submit_claim(&text, &id, None, &Default::default())).await;
        let mut outcome = loop {
            if delivery.is_err() || runtime.drain().is_err() {
                break status("blocked", assignment::INTERRUPTED);
            }
            let mut view = runtime.snapshot();
            let mut visible =
                json!({"state":"running","assignmentId":work.assignment_id,"sessionId":session});
            match view["state"].as_str() {
                Some("approval") => {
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
            if !grant.renew(scope, key, work, session).await? {
                return Ok(false);
            }
            deadline = Instant::now() + INTERVAL;
            if let Some(request) = approval {
                let rt = runtime.clone();
                let preview = view["approval"].take();
                let input = request.input;
                let result = blocking(move || reply(&rt, &preview, &input)).await;
                let _ = request.reply.send(result);
            }
        };
        if let Some(before) = turn.before {
            if matches!(outcome["mode"].as_str(), Some("finished" | "waiting")) {
                match revision(grant).await {
                    Ok(after)
                        if before == after || work.operation.access() == AssignmentAccess::Edit =>
                    {
                        outcome["snapshot"] = json!(after);
                    }
                    _ => outcome = status("blocked", snapshot::CHANGED),
                }
            }
        }
        grant.save(scope, work.report(Some(session), outcome))?;
        Ok(true)
    }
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
async fn only_busy_claims_retry_without_a_wake() {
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
