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
    runtime: Option<Arc<Runtime>>,
    checkout: Grant,
    _reservation: std::fs::File,
    before: Option<String>,
    prompt: String,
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

    async fn post(&self, scope: &Scope, key: Uuid) -> Result<Value> {
        self.check(scope)?;
        let mut body = self.pending.clone();
        body["deviceKey"] = json!(key);
        body["executorId"] = json!(self.id);
        if self.environment.is_some() {
            body["agentVersion"] = json!(1);
        }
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
    pub(super) async fn renew(
        &mut self,
        scope: &Scope,
        key: Uuid,
        work: &mut Assignment,
        session: Option<&str>,
    ) -> Result<bool> {
        self.renew_phase(scope, key, work, session, "working").await
    }

    async fn renew_phase(
        &mut self,
        scope: &Scope,
        key: Uuid,
        work: &mut Assignment,
        session: Option<&str>,
        phase: &str,
    ) -> Result<bool> {
        self.checkout(scope)?;
        let mut progress = if work.dispatch_version == 1 {
            let summary = match phase {
                "preparing" => "Preparing the approved checkout and private session.",
                "sending" => "Waiting for the provider to acknowledge the assignment.",
                "accepted" => "The provider acknowledged the assignment prompt.",
                "working" => "Working in the approved checkout.",
                _ => return Err(STALE.into()),
            };
            json!({"mode":"running","summary":summary,"phase":phase})
        } else if self.cloud() {
            status(
                "running",
                if session.is_some() {
                    "Working in the approved cloud environment."
                } else {
                    "Preparing the approved cloud environment."
                },
            )
        } else {
            status("running", "Working in the approved folder.")
        };
        if self.cloud() && work.coordinated && !work.snapshot.is_empty() {
            progress["snapshot"] = json!(work.snapshot);
        }
        self.save(scope, work.report(session, progress))?;
        // Keep a just-created provider alive while retrying a lost receipt.
        // Only the same durable request is retried, never a submitted input.
        let waiting = phase == "sending" && work.awaiting_submission(self, &scope.db()?)?;
        let mut retries = 0;
        let (started, reply) = loop {
            let started = SystemTime::now();
            match self.post(scope, key).await {
                Ok(reply) => break (started, reply),
                Err(e) if waiting && retries < 3 && !refused(&e) => {
                    tokio::time::sleep(Duration::from_secs(1 << retries)).await;
                    self.checkout(scope)?;
                    retries += 1;
                }
                Err(e) => return Err(e),
            }
        };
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
            if let Some(fields) = blocked.as_object_mut() {
                fields.remove("phase");
            }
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
    pub(super) fn available(&self, check: Result<()>) -> Result<bool> {
        match check {
            Ok(()) => Ok(true),
            Err(error) if matches!(error.as_str(), assignment::UNMOUNTED | assignment::CLI) => {
                self.show(json!({"state":"blocked","retrying":true,"summary":error}));
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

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
        let mut dispatch = false;
        let mut backoff = 1;
        loop {
            if !grant.enabled && grant.pending.is_null() {
                return Ok(());
            }
            if !authorized {
                match scope.supported().await {
                    Ok(info) if grant.environment.is_none() || info["agentVersion"] == 1 => {
                        dispatch = info["dispatchVersion"] == 1;
                        if grant.allow_worktree && !dispatch {
                            return Err(UNAVAILABLE.into());
                        }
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
                && grant.pending["action"] != "reportExecutor"
                && !self.available(grant.checkout(scope))?
            {
                authorized = false;
                tokio::time::sleep(Duration::from_secs(backoff)).await;
                backoff = (backoff * 2).min(60);
                continue;
            }
            if grant.enabled
                && signals.is_none()
                && !matches!(
                    grant.pending["action"].as_str(),
                    Some("registerExecutor" | "approveAgent")
                )
            {
                if grant.allow_worktree && !grant.secondary {
                    let mut other = grant.clone();
                    other.secondary = true;
                    other.pending = other.journal(&scope.db()?)?.1;
                    start(Arc::new(scope.clone()), other)?;
                }
                signals = Some(events::listen(
                    scope,
                    grant.id,
                    key,
                    grant.environment.is_some(),
                ));
            }
            if grant.pending.is_null() {
                match worktree::poll(&grant, dispatch).await {
                    Ok(request) => grant.save(scope, request)?,
                    Err(e) if grant.allow_worktree => {
                        let summary = if e == worktree::DIRTY {
                            worktree::DIRTY
                        } else {
                            worktree::CHANGED
                        };
                        self.show(json!({"state":"blocked","summary":summary}));
                        tokio::time::sleep(BUSY_RECHECK).await;
                        continue;
                    }
                    Err(e) => return Err(e),
                }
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
        if grant.pending["action"] == "approveAgent" {
            grant
                .environment
                .as_ref()
                .ok_or(STALE)?
                .check_account()
                .await?;
        }
        let reply = grant.post(scope, key).await?;
        match grant.pending["action"].as_str() {
            Some("approveAgent") => {
                if grant.environment.is_none()
                    || reply["id"] != json!(grant.id)
                    || (reply["allowWorktree"] == true) != grant.allow_worktree
                {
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
                let packet = &reply["packet"];
                let phase = &grant.pending["phase"];
                let unsent = if *phase == "sending" && packet.is_object() {
                    let work: Assignment =
                        serde_json::from_value(packet.clone()).map_err(|_| STALE)?;
                    work.awaiting_submission(grant, &scope.db()?)?
                } else {
                    false
                };
                if (*phase == "preparing" || unsent) && reply["status"] == "running" {
                    if packet["phase"] != *phase
                        || packet["dispatchVersion"] != 1
                        || packet["version"] != reply["version"]
                        || ["assignmentId", "attemptId", "fence", "sessionId"]
                            .iter()
                            .any(|key| packet[*key] != grant.pending[*key])
                    {
                        return Err(STALE.into());
                    }
                    self.launch(scope, grant, key, packet.clone(), approvals)
                        .await?;
                } else {
                    grant.acknowledge(scope, &reply)?;
                }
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
                    self.launch(scope, grant, key, reply, approvals).await?;
                }
                _ => return Err(STALE.into()),
            },
            _ => return Err(STALE.into()),
        }
        Ok(Next::Continue)
    }

    async fn launch(
        &self,
        scope: &Scope,
        grant: &mut Grant,
        key: Uuid,
        packet: Value,
        approvals: &mut mpsc::Receiver<Approval>,
    ) -> Result<()> {
        let mut work: Assignment = serde_json::from_value(packet).map_err(|_| STALE)?;
        if work.dispatch_version > 1
            || (work.dispatch_version == 1) != (grant.pending["dispatchVersion"] == 1)
            || grant.secondary && !work.isolated
            || grant.cloud() && work.dispatch_version != 0
        {
            return Err(STALE.into());
        }
        let phased = work.dispatch_version == 1;
        let session = work.session_id.clone();
        let source = grant.clone();
        let mut claim = work.clone();
        let sending = grant.pending["phase"] == "sending";
        let phase = if sending { "sending" } else { "preparing" };
        self.show(json!({"state":"running","phase":phase,"assignmentId":work.assignment_id}));
        let prepared = if native::binary(&grant.selection.provider).is_err() {
            Err(assignment::CLI.to_owned())
        } else if grant.checkout(scope).is_err() {
            Err(assignment::FOLDER.to_owned())
        } else {
            let preparation = self.prepare(scope, &source, &mut claim);
            tokio::pin!(preparation);
            if phased
                && !grant
                    .renew_phase(scope, key, &mut work, session.as_deref(), phase)
                    .await?
            {
                return Ok(());
            }
            loop {
                tokio::select! {
                    result = &mut preparation => break result,
                    _ = tokio::time::sleep(INTERVAL), if phased => {
                        if !grant.renew_phase(scope,key,&mut work,session.as_deref(),phase).await? {return Ok(());}
                    }
                }
            }
        };
        // Preparation can restore a binding not yet known to the service.
        // Preserve it on blocked/deferred reports as well as success.
        work.session_id = claim.session_id;
        match prepared {
            Ok(turn) => {
                #[cfg(test)]
                if tests::interrupt_once(grant.id, &work, turn.runtime.as_deref()) {
                    return Err("Simulated connection loss".into());
                }
                if self
                    .active(scope, grant, key, &mut work, turn, approvals)
                    .await?
                {
                    self.show(json!({"state":"connecting"}));
                }
            }
            Err(error) => {
                let (mode, summary) = match error.as_str() {
                    assignment::BUSY if phased && !sending => ("deferred", assignment::BUSY),
                    worktree::DIRTY if phased && !sending => ("deferred", worktree::DIRTY),
                    assignment::BINDING
                    | assignment::AMBIGUOUS
                    | assignment::SESSION
                    | assignment::CLI
                    | crate::live_runtime::ASSIGNMENT_TOOLS
                    | crate::live_runtime::ASSIGNMENT_MISSING
                    | assignment::INPUT
                    | assignment::FOLDER
                    | assignment::STORAGE
                    | assignment::BUSY
                    | worktree::CHANGED
                    | snapshot::CHANGED
                    | PROVIDER_CHANGED => ("blocked", error.as_str()),
                    _ => ("failed", assignment::SESSION),
                };
                grant.save(
                    scope,
                    work.report(work.session_id.as_deref(), status(mode, summary)),
                )?;
            }
        }
        Ok(())
    }

    async fn prepare(&self, scope: &Scope, grant: &Grant, work: &mut Assignment) -> Result<Turn> {
        grant.checkout(scope).map_err(|_| assignment::FOLDER)?;
        let no_service_session = work.session_id.is_none();
        let db = scope.db()?;
        let inspect = work.reconcile(grant, &db)?
            || (grant.pending["phase"] == "sending" && work.first_turn());
        // A new, empty provider thread may not yet have any saved history.
        // Only the original unsubmitted local attempt can replace it.
        let unmaterialized = inspect
            && no_service_session
            && !work.legacy_recovery
            && grant.pending["phase"] == "preparing"
            && grant.pending["attemptId"] == json!(work.attempt_id)
            && grant.pending["fence"] == work.fence
            && work.awaiting_submission(grant, &db)?;
        drop(db);
        let prompt = work.prompt().map_err(|_| assignment::INPUT)?;
        let checkout =
            worktree::prepare(scope, grant, work)
                .await
                .map_err(|e| match e.as_str() {
                    assignment::BUSY => assignment::BUSY,
                    worktree::DIRTY => worktree::DIRTY,
                    _ => worktree::CHANGED,
                })?;
        let lock = assignment::reserve(&checkout.folder, work.operation)?;
        let before = if work.coordinated {
            let current = revision(&checkout).await?;
            if !work.snapshot.is_empty() && current != work.snapshot {
                return Err(snapshot::CHANGED.into());
            }
            Some(current)
        } else {
            None
        };
        if grant.cloud() {
            cloud::check_revision(grant, work).await?;
            return Ok(Turn {
                runtime: None,
                checkout,
                _reservation: lock,
                before,
                prompt,
            });
        }
        cloud::check_local_revision(&checkout, work).await?;
        if let Some(env) = &grant.environment {
            env.check_account().await?;
        }
        let root = checkout.folder.root.clone();
        let provider = grant.selection.provider.clone();
        let native_id = work.session_id.clone();
        let access = work.operation.access();
        let subscription = grant
            .environment
            .as_ref()
            .map(|env| env.subscription.clone());
        let runtime = blocking(move || {
            let open = |id: Option<&str>| Runtime::assignment(&provider, id, &root, access, subscription.clone());
            let error = |err: String| match err.as_str() {
                crate::live_runtime::ASSIGNMENT_BUSY => assignment::BUSY,
                crate::live_runtime::ASSIGNMENT_TOOLS => crate::live_runtime::ASSIGNMENT_TOOLS,
                crate::live_runtime::ASSIGNMENT_MISSING => crate::live_runtime::ASSIGNMENT_MISSING,
                _ => assignment::SESSION,
            };
            let runtime = match open(native_id.as_deref()) {
                Err(e) if unmaterialized && e == crate::live_runtime::ASSIGNMENT_MISSING => {
                    #[cfg(test)]
                    eprintln!("Provider confirmed no saved history for the unsubmitted attempt. Opening a fresh thread.");
                    return open(None).map_err(|e| error(e).into());
                }
                result => result.map_err(error)?,
            };
            if inspect {
                runtime
                    .verify_empty_assignment()
                    .map_err(|_| assignment::AMBIGUOUS)?;
            }
            Ok(runtime)
        })
        .await?;
        work.bind(grant, scope, runtime.native_id())
            .map_err(|_| assignment::STORAGE)?;
        work.session_id = Some(runtime.native_id().to_owned());
        Ok(Turn {
            runtime: Some(Arc::new(runtime)),
            checkout,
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
        let Some(runtime) = &turn.runtime else {
            let before = turn.before.unwrap_or_default();
            work.snapshot = before.clone();
            let session = work.session_id.clone();
            if !grant.renew(scope, key, work, session.as_deref()).await? {
                return Ok(false);
            }
            if grant
                .environment
                .as_ref()
                .ok_or(STALE)?
                .check_account()
                .await
                .is_err()
            {
                grant.save(
                    scope,
                    work.report(session.as_deref(), status("blocked", PROVIDER_CHANGED)),
                )?;
                return Ok(false);
            }
            grant.checkout(scope)?;
            if *self.stop.borrow() {
                return Err(STALE.into());
            }
            self.show(
                json!({"state":"running","assignmentId":work.assignment_id,"sessionId":session}),
            );
            match grant.selection.provider.as_str() {
                "codex" => cloud::dispatch(scope, grant, key, work, &turn.prompt, self).await?,
                "claude" => {
                    routine::dispatch(scope, grant, key, work, &turn.prompt, self, before).await?
                }
                _ => return Err(STALE.into()),
            }
            return Ok(true);
        };
        *self.runtime.lock().map_err(|_| STALE)? = Arc::downgrade(runtime);
        let session = runtime.native_id();
        let mut updates = runtime.changes();
        let phased = work.dispatch_version == 1;
        if worktree::verify(grant, &turn.checkout, work).await.is_err() {
            grant.save(
                scope,
                work.report(
                    work.session_id.as_deref(),
                    status("blocked", worktree::CHANGED),
                ),
            )?;
            return Ok(true);
        }
        if !grant
            .renew_phase(scope, key, work, Some(session), "sending")
            .await?
        {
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
        if phased {
            work.before_submission(grant, scope, session)?;
        }
        let delivery =
            blocking(move || rt.submit_claim(&text, &id, None, &Default::default())).await;
        let mut accepted = false;
        let sent_at = Instant::now();
        let outcome = loop {
            if delivery.is_err() || runtime.drain().is_err() {
                break status("blocked", assignment::INTERRUPTED);
            }
            let mut view = runtime.snapshot();
            if !accepted && runtime.confirmed(&command) {
                accepted = true;
                if phased {
                    for phase in ["accepted", "working"] {
                        if !grant
                            .renew_phase(scope, key, work, Some(session), phase)
                            .await?
                        {
                            return Ok(false);
                        }
                    }
                    deadline = Instant::now() + INTERVAL;
                }
            }
            if !accepted && sent_at.elapsed() > Duration::from_secs(45) {
                break status("blocked", assignment::INTERRUPTED);
            }
            let phase = if accepted { "working" } else { "sending" };
            let mut visible =
                json!({"state":"running","assignmentId":work.assignment_id,"sessionId":session});
            visible["phase"] = json!(phase);
            match view["state"].as_str() {
                Some("approval") => {
                    visible["state"] = json!("approval");
                    visible["approval"] = view["approval"].clone();
                }
                Some("working") => (),
                Some("idle") if accepted => break work.result(&view),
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
            if worktree::verify(grant, &turn.checkout, work).await.is_err() {
                break status("blocked", worktree::CHANGED);
            }
            if !grant
                .renew_phase(scope, key, work, Some(session), phase)
                .await?
            {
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
        let outcome = if worktree::verify(grant, &turn.checkout, work).await.is_err() {
            status("blocked", worktree::CHANGED)
        } else {
            local_outcome(&turn.checkout, work, turn.before, outcome).await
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
            Ok(after) if before == after || work.operation.access() == AssignmentAccess::Edit => {
                outcome["snapshot"] = json!(after);
            }
            _ => return status("blocked", snapshot::CHANGED),
        }
    }
    if cloud::check_local_revision(grant, work).await.is_err() {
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
