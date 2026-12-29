//! Account registry on the service, device identity in Keychain, approved
//! checkout and cloud environment selector in this device's scoped database.
use super::super::message_id;
use super::*;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(super) struct Environment {
    pub id: Uuid,
    pub agent_id: Uuid,
    pub provider: String,
    pub kind: String,
    pub cloud_environment: Option<String>,
    device: String,
    // Local only, pinned at connection and never replaced on reauthorization.
    pub subscription: String,
}

impl Environment {
    fn storage_key(id: Uuid) -> String {
        format!("agent-environment:{id}")
    }
    pub fn key_name(&self, scope: &Scope) -> String {
        format!("{}-agent-{}", scope.profile, self.id)
    }

    fn from_input(input: &Value, device: String, subscription: String) -> Result<Self> {
        let id = message_id(input, "environmentId")?;
        let agent_id = message_id(input, "agentId")?;
        let kind = input["kind"].as_str().ok_or(INVALID)?;
        let provider = input["provider"].as_str().ok_or(INVALID)?;
        if id.is_nil()
            || agent_id.is_nil()
            || !matches!(provider, "codex" | "claude")
            || !matches!(kind, "local" | "cloud")
            || input["confirmed"] != true
        {
            return Err(INVALID.into());
        }
        let cloud_environment = if kind == "cloud" && provider == "claude" {
            Some(routine::endpoint(
                input["cloudEnvironment"].as_str().ok_or(INVALID)?,
            )?)
        } else if kind == "cloud" {
            Some(
                input["cloudEnvironment"]
                    .as_str()
                    .filter(|id| {
                        (1..=128).contains(&id.len())
                            && id.as_bytes()[0].is_ascii_alphanumeric()
                            && id
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    })
                    .ok_or(INVALID)?
                    .to_owned(),
            )
        } else {
            None
        };
        Ok(Self {
            id,
            agent_id,
            provider: provider.into(),
            kind: kind.into(),
            cloud_environment,
            device,
            subscription,
        })
    }

    fn probe_input(&self) -> Value {
        json!({"environmentId":self.id,"kind":self.kind,"provider":self.provider,"cloudEnvironment":self.cloud_environment})
    }

    pub(super) async fn check_account(&self) -> Result<()> {
        if probe::account(&self.provider).await? != self.subscription {
            return Err(PROVIDER_CHANGED.into());
        }
        Ok(())
    }

    async fn verify(&self) -> Result<Value> {
        let result = probe::check(&self.probe_input(), Some(&self.subscription)).await?;
        if result["signedIn"] != true
            || result["supported"] != true
            || result["installed"] != true
            || !result["operations"]
                .as_array()
                .is_some_and(|ops| !ops.is_empty())
        {
            return Err(INVALID.into());
        }
        Ok(result["operations"].clone())
    }

    pub(super) fn remote<'a>(&self, info: &'a Value) -> Option<&'a Value> {
        info["agents"]
            .as_array()?
            .iter()
            .find(|a| a["id"] == json!(self.agent_id) && a["provider"] == self.provider)?
            ["environments"]
            .as_array()?
            .iter()
            .find(|e| {
                e["id"] == json!(self.id)
                    && e["kind"] == self.kind
                    && e["mode"] == "runner"
                    && e["role"] == "executor"
            })
    }

    async fn key(&self, scope: &Scope, create: bool) -> Result<Uuid> {
        let profile = self.key_name(scope);
        tokio::task::spawn_blocking(move || crate::auth::executor_key(&profile, create))
            .await
            .map_err(|_| STALE)?
    }
}

impl Scope {
    pub(super) async fn require_registry(&self) -> Result<()> {
        if self.supported().await?["agentVersion"] != 1 {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }

    pub(super) async fn agents(&self) -> Result<Value> {
        self.require_registry().await?;
        let info = sync::api_at(
            &self.account,
            &self.origin,
            "GET",
            &format!("{WORKERS_PATH}?agentVersion=1"),
            None,
        )
        .await?;
        check_context(&self.account, &self.origin)?;
        if info["experimental"] != true || info["agentVersion"] != 1 || !info["agents"].is_array() {
            return Err(UNAVAILABLE.into());
        }
        Ok(info)
    }

    fn environment(&self, id: Uuid) -> Result<Option<Environment>> {
        let db = self.db()?;
        let data = db::get(&db, &Environment::storage_key(id))?;
        if data.is_null() {
            return Ok(None);
        }
        let env: Environment = serde_json::from_value(data).map_err(|_| STALE)?;
        if env.id != id || db::get(&db, "device")? != env.device {
            return Err(STALE.into());
        }
        Ok(Some(env))
    }

    fn remember(&self, input: &Value, subscription: String) -> Result<Environment> {
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let env = Environment::from_input(input, db::device(&tx)?, subscription)?;
        let key = Environment::storage_key(env.id);
        let existing = db::get(&tx, &key)?;
        if !existing.is_null() && existing != json!(env) {
            return Err(STALE.into());
        }
        db::set(&tx, &key, &json!(env))?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(env)
    }

    fn project_grant(&self, env: Environment, remote: &Value, input: &Value) -> Result<Grant> {
        if input["confirmed"] != true || remote["status"] != "verified" {
            return Err(INVALID.into());
        }
        let project_id = message_id(input, "projectId")?;
        let id = message_id(input, "executorId")?;
        let mut operations: Vec<Operation> =
            serde_json::from_value(input["operations"].clone()).map_err(|_| INVALID)?;
        let allowed = remote["operations"].as_array().ok_or(STALE)?;
        if id.is_nil()
            || operations.is_empty()
            || operations.iter().enumerate().any(|(i, op)| {
                operations[..i].contains(op)
                    || !allowed.contains(&json!(op))
                    || env.kind == "cloud" && op.access() != AssignmentAccess::Read
            })
        {
            return Err(INVALID.into());
        }
        if input["action"] == "approveAgent" {
            let approval = remote["grants"]
                .as_array()
                .ok_or(STALE)?
                .iter()
                .find(|grant| {
                    grant["id"] == json!(id)
                        && grant["projectId"] == json!(project_id)
                        && grant["approvalRevision"] == input["approvalRevision"]
                        && grant["approvalRevision"].as_u64().is_some_and(|v| v > 0)
                        && matches!(grant["status"].as_str(), Some("verified" | "pending"))
                })
                .ok_or(STALE)?;
            let saved: Vec<Operation> =
                serde_json::from_value(approval["operations"].clone()).map_err(|_| STALE)?;
            if saved.len() != operations.len() || operations.iter().any(|op| !saved.contains(op)) {
                return Err(STALE.into());
            }
            operations = saved;
        }
        let selection = Selection {
            project_id,
            provider: env.provider.clone(),
            source_id: input["sourceId"].as_str().map(str::to_owned),
            name: remote["name"].as_str().ok_or(STALE)?.into(),
            operations,
        };
        let db = self.db()?;
        let folder = self.folder(&db, &selection)?;
        if env.kind == "cloud" && !folder.root.join(".git").exists() {
            return Err(INVALID.into());
        }
        Ok(Grant {
            id,
            generation: Uuid::new_v4(),
            profile: self.profile.clone(),
            device: env.device.clone(),
            selection,
            folder,
            allow_worktree: env.kind == "local" && input["allowWorktree"] == true,
            secondary: false,
            environment: Some(env),
            enabled: true,
            pending: Value::Null,
        })
    }

    fn save_approval(
        &self,
        mut grant: Grant,
        request_id: Uuid,
        reapprove: bool,
        revision: u64,
    ) -> Result<Grant> {
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let existing = db::get(&tx, &grant.key())?;
        if !existing.is_null() {
            let old: Grant = serde_json::from_value(existing).map_err(|_| STALE)?;
            if old.selection != grant.selection
                || old.folder != grant.folder
                || old.environment != grant.environment
                || old.device != grant.device
                || old.profile != grant.profile
            {
                return Err(STALE.into());
            }
            if old.pending["action"] == "approveAgent"
                && old.pending["approvalRevision"]
                    .as_u64()
                    .is_some_and(|saved| saved > revision)
            {
                return Err(STALE.into());
            }
            if old.enabled {
                if !reapprove {
                    return Ok(old);
                }
                if old.pending["action"] == "approveAgent"
                    && old.pending["approvalRevision"] == revision
                {
                    if old.allow_worktree != grant.allow_worktree {
                        return Err(STALE.into());
                    }
                    return Ok(old);
                }
                if old.allow_worktree != grant.allow_worktree {
                    // Never replace the journal of a live or interrupted turn.
                    let mut secondary = old.clone();
                    secondary.secondary = true;
                    if (!old.pending.is_null() && old.pending["action"] != "approveAgent")
                        || (old.allow_worktree && !secondary.journal(&tx)?.1.is_null())
                    {
                        return Err("Wait for the active assignment to finish before changing checkout access.".into());
                    }
                }
            }
            // A fresh approval invalidates any worker from the earlier grant.
            grant.generation = Uuid::new_v4();
        }
        if self.folder(&tx, &grant.selection)? != grant.folder {
            return Err(STALE.into());
        }
        grant.pending = json!({"action":"approveAgent","requestId":request_id,"approvalRevision":revision,
            "environmentId":grant.environment.as_ref().ok_or(STALE)?.id});
        if grant.allow_worktree {
            grant.pending["allowWorktree"] = json!(true);
        }
        db::set(&tx, &grant.key(), &json!(grant))?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(grant)
    }

    fn suspend(&self, id: Uuid, executor: Option<Uuid>) -> Result<()> {
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let mut stopped = vec![];
        for mut grant in self.read_grants(&tx)? {
            if !grant.enabled
                || !grant.environment.as_ref().is_some_and(|e| e.id == id)
                || executor.is_some_and(|target| target != grant.id)
            {
                continue;
            }
            stopped.push((grant.id, grant.generation));
            grant.enabled = false;
            grant.pending = Value::Null;
            grant.generation = Uuid::new_v4();
            db::set(&tx, &grant.key(), &json!(grant))?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        for (id, generation) in stopped {
            for secondary in [false, true] {
                let worker = WORKERS
                    .lock()
                    .map_err(|_| STALE)?
                    .get(&(id, secondary))
                    .filter(|w| w.generation == generation)
                    .cloned();
                if let Some(worker) = worker {
                    worker.cancel();
                }
            }
        }
        Ok(())
    }

    pub(super) async fn mutate(&self, body: &Value) -> Result<Value> {
        check_context(&self.account, &self.origin)?;
        let receipt = sync::api_at(
            &self.account,
            &self.origin,
            "POST",
            WORKERS_PATH,
            Some(body),
        )
        .await?;
        check_context(&self.account, &self.origin)?;
        let id = message_id(&receipt, "id")?;
        let key = if !body["executorId"].is_null() && body["action"] != "testAgent" {
            "executorId"
        } else {
            "environmentId"
        };
        if receipt["ok"] != true
            || (body["action"] != "grantAgent" || !body["executorId"].is_null())
                && body[key] != json!(id)
        {
            return Err(STALE.into());
        }
        Ok(json!({"id":id,"approvalRevision":receipt["approvalRevision"]}))
    }
}

// Build each request from a narrow allowlist. In particular, activation
// secrets, environment selectors, folder paths and source IDs stay local.
fn body(input: &Value, action: &str) -> Result<Value> {
    let mut body = json!({"action":action,"agentVersion":1,"environmentId":message_id(input,"environmentId")?,
        "requestId":message_id(input,"requestId")?});
    let fields: &[&str] = match action {
        "connectAgent" => &[
            "agentId",
            "name",
            "environmentName",
            "kind",
            "provider",
            "mode",
            "connectionId",
        ],
        "grantAgent" => &["projectId", "executorId", "operations", "destinations"],
        "verifyAgent" => &[],
        "testAgent" => &["executorId"],
        "approveAgent" | "pauseAgent" | "revokeAgent" => &["executorId"],
        "reauthorizeAgent" => &["executorId", "connectionId", "mode"],
        _ => return Err(INVALID.into()),
    };
    for key in fields {
        if let Some(v) = input.get(key) {
            body[*key] = v.clone();
        }
    }
    Ok(body)
}

// The desktop can only open the current service-provided draft for the
// primary bot. No renderer-supplied URL, bot ID or send action is accepted.
async fn coordinator_draft(scope: &Scope, input: &Value) -> Result<String> {
    use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
    const TEXT: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'.')
        .remove(b'_')
        .remove(b'~');
    let prompt = input["prompt"].as_str().ok_or(INVALID)?;
    if !input.as_object().is_some_and(|fields| fields.len() == 1)
        || prompt.trim().is_empty()
        || prompt.chars().count() > 1000
        || prompt.contains('\0')
    {
        return Err("400: Check the coordinator setup prompt".into());
    }
    let info = scope.agents().await?;
    if info["agentSetupPrompt"] != prompt {
        return Err("409: Refresh the coordinator setup prompt".into());
    }
    Ok(format!(
        "grokbot://app/v1/prompt?text={}",
        utf8_percent_encode(prompt, TEXT)
    ))
}

pub(super) async fn command(scope: Arc<Scope>, command: &str, input: &Value) -> Result<Value> {
    if command == "previewCoordinator" {
        let draft = coordinator_draft(&scope, input).await?;
        tokio::task::spawn_blocking(move || {
            check_context(&scope.account, &scope.origin)?;
            native::open_default(draft)
                .map_err(|_| "Could not open the coordinator draft".to_owned())
        })
        .await
        .map_err(|_| STALE)??;
        return Ok(json!({"ok":true}));
    }
    if command == "probeAgent" {
        scope.require_registry().await?;
        return probe::check(input, None).await;
    }
    if command == "agents" {
        let mut info = scope.agents().await?;
        let mut local = vec![];
        for agent in info["agents"].as_array().ok_or(STALE)? {
            for row in agent["environments"].as_array().ok_or(STALE)? {
                let id = message_id(row, "id")?;
                if row["mode"] == "bridge" {
                    if let Some(view) = bridge::view(&scope, id)? {
                        local.push(view);
                    }
                } else if let Some(env) = scope.environment(id)? {
                    if env.remote(&info).is_some() {
                        local.push(json!({"id":id,"cloudEnvironment":env.cloud_environment}));
                    }
                }
            }
        }
        info["localEnvironments"] = json!(local);
        info["localExecutors"] = scope.view()?["executors"].take();
        return Ok(info);
    }
    let action = input["action"].as_str().ok_or(INVALID)?;
    let id = message_id(input, "environmentId")?;
    let mut request = body(input, action)?;
    let executor = input
        .get("executorId")
        .map(|_| message_id(input, "executorId"))
        .transpose()?;
    if matches!(action, "pauseAgent" | "revokeAgent" | "reauthorizeAgent") {
        // Stop local work even when the service can't acknowledge a pause.
        scope.suspend(id, executor)?;
        if executor.is_none() {
            bridge::suspend(&scope, id).await?;
        }
    }
    let info = scope.agents().await?;
    if let Some(receipt) = bridge::command(scope.clone(), input, &info, &mut request).await? {
        return Ok(receipt);
    }
    let connect = action == "connectAgent";
    if connect && input["mode"] != "runner" {
        return scope.mutate(&request).await;
    }
    let env = if connect {
        if input["confirmed"] != true {
            return Err(INVALID.into());
        }
        let subscription = probe::account(input["provider"].as_str().ok_or(INVALID)?).await?;
        scope.remember(input, subscription)?
    } else {
        let Some(env) = scope.environment(id)? else {
            if matches!(action, "verifyAgent" | "approveAgent") {
                return Err(STALE.into());
            }
            return scope.mutate(&request).await;
        };
        env
    };
    let remote = env.remote(&info);
    if connect && remote.is_some() {
        // A lost receipt may have left the environment active already.
        // Replay the same request without rotating any local credentials.
        request["deviceKey"] = json!(env.key(&scope, false).await?);
        return scope.mutate(&request).await;
    }
    if !connect && remote.is_none() && action != "revokeAgent" {
        return Err(STALE.into());
    }
    if matches!(action, "reauthorizeAgent" | "grantAgent" | "approveAgent") {
        env.check_account().await?;
    }
    if matches!(action, "verifyAgent" | "grantAgent" | "approveAgent") {
        routine::configured(&scope.profile, &env).await?;
    }
    match action {
        "connectAgent" | "reauthorizeAgent" if executor.is_none() => {
            if env.kind == "cloud" && env.provider == "claude" {
                if !connect
                    && (remote.ok_or(STALE)?["status"] != "paused"
                        || routine::endpoint(input["cloudEnvironment"].as_str().ok_or(INVALID)?)?
                            != env.cloud_environment.as_deref().ok_or(INVALID)?)
                {
                    return Err(STALE.into());
                }
                routine::configure(&scope.profile, env.id, input).await?;
            }
            request["deviceKey"] = json!(env.key(&scope, connect).await?);
        }
        "verifyAgent" => {
            request["operations"] = env.verify().await?;
            request["deviceKey"] = json!(env.key(&scope, false).await?);
        }
        "grantAgent" | "approveAgent" => {
            let remote = remote.ok_or(STALE)?;
            let grant = scope.project_grant(env, remote, input)?;
            if input["allowWorktree"] == true {
                if !grant.allow_worktree || info["dispatchVersion"] != 1 {
                    return Err(INVALID.into());
                }
                request["allowWorktree"] = json!(true);
            }
            let reapprove = action == "approveAgent"
                && remote["grants"].as_array().is_some_and(|rows| {
                    rows.iter().any(|row| {
                        row["id"] == json!(grant.id)
                            && (row["status"] == "pending"
                                || (input["allowWorktree"].is_boolean()
                                    && (row["allowWorktree"] == true) != grant.allow_worktree))
                    })
                });
            let request_id = message_id(input, "requestId")?;
            // Keep the original grant revision on every retry. A later
            // authorization needs a new decision on the paired Mac.
            let (approval, revision) = if action == "grantAgent" {
                let receipt = scope.mutate(&request).await?;
                (
                    Uuid::new_v5(&request_id, b"approve"),
                    receipt["approvalRevision"].as_u64(),
                )
            } else {
                (request_id, input["approvalRevision"].as_u64())
            };
            let saved = scope.save_approval(
                grant,
                approval,
                reapprove,
                revision.filter(|v| *v > 0).ok_or(STALE)?,
            )?;
            start(scope, saved.clone())?;
            return Ok(json!({"id":saved.id}));
        }
        _ => (),
    }
    let receipt = scope.mutate(&request).await?;
    if action == "revokeAgent"
        && executor.is_none()
        && env.provider == "claude"
        && env.kind == "cloud"
    {
        let profile = scope.profile.clone();
        tokio::task::spawn_blocking(move || routine::forget(&profile, id))
            .await
            .map_err(|_| STALE)??;
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn coordinator_preview_encodes_only_the_current_authenticated_draft() {
        use super::super::tests::signed_in;
        use crate::test_home::TestHome;
        let home = TestHome::new(tempfile::tempdir().unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (scope, _) = signed_in(
            &home.create_project(),
            &format!("http://{}", listener.local_addr().unwrap()),
        );
        let prompt = "Check &id=2?x# +%/界
~";
        let input = json!({"prompt":prompt});
        let current = json!({"experimental":true,"orchestrationVersion":1,"agentVersion":1,
            "agents":[],"agentSetupPrompt":prompt});
        let mut requests = vec![];
        for value in [
            current.clone(),
            json!({"agentSetupPrompt":"changed"}),
            json!({"experimental":false}),
            json!({"agentSetupPrompt":"界".repeat(1000)}),
        ] {
            let mut info = current.clone();
            info.as_object_mut()
                .unwrap()
                .extend(value.as_object().unwrap().clone());
            requests.push(("GET /v2/inbox-workers", Value::Null, 200, current.clone()));
            requests.push((
                "GET /v2/inbox-workers?agentVersion=1",
                Value::Null,
                200,
                info,
            ));
        }
        let server = tokio::spawn(crate::test_http::serve(listener, requests));
        for bad in [
            json!({}),
            json!({"prompt":"  "}),
            json!({"prompt":"界".repeat(1001)}),
            json!({"prompt":prompt,"url":"https://example.invalid"}),
        ] {
            assert!(coordinator_draft(&scope, &bad).await.is_err());
        }
        assert_eq!(
            coordinator_draft(&scope, &input).await.unwrap(),
            "grokbot://app/v1/prompt?text=Check%20%26id%3D2%3Fx%23%20%2B%25%2F%E7%95%8C%0A~"
        );
        assert!(coordinator_draft(&scope, &input).await.is_err());
        assert!(coordinator_draft(&scope, &input).await.is_err());
        assert!(
            coordinator_draft(&scope, &json!({"prompt":"界".repeat(1000)}))
                .await
                .is_ok()
        );
        server.await.unwrap();
    }

    #[test]
    fn renderer_cannot_register_its_own_proof_or_forward_private_configuration() {
        let env = Uuid::new_v4();
        let mut data = json!({"action":"connectAgent","agentId":Uuid::new_v4(),"environmentId":env,
            "requestId":Uuid::new_v4(),"kind":"cloud","provider":"claude","mode":"runner",
            "deviceKey":"fake","name":"Agent","environmentName":"Runner","cloudEnvironment":"trig_demo",
            "routineKey":"private","sourceId":"private","operations":["implement"],"confirmed":true});
        for action in [
            "connectAgent",
            "verifyAgent",
            "approveAgent",
            "pauseAgent",
            "reauthorizeAgent",
            "revokeAgent",
        ] {
            let outgoing = body(&data, action).unwrap();
            for key in [
                "deviceKey",
                "routineKey",
                "sourceId",
                "cloudEnvironment",
                "operations",
                "confirmed",
            ] {
                assert!(outgoing.get(key).is_none());
            }
        }
        let plain = Environment::from_input(&data, "desktop".into(), "verified".into()).unwrap();
        data["cloudEnvironment"] =
            json!("https://api.anthropic.com/v1/claude_code/routines/trig_demo/fire");
        assert!(
            Environment::from_input(&data, "desktop".into(), "verified".into()).unwrap() == plain
        );
        data["provider"] = json!("codex");
        for invalid in [
            "",
            "--env",
            "../../foo",
            "name value",
            "https://example.org/",
        ] {
            data["cloudEnvironment"] = json!(invalid);
            assert!(Environment::from_input(&data, "desktop".into(), "verified".into()).is_err());
        }
        data["cloudEnvironment"] = json!("env_1");
        data["confirmed"] = json!(false);
        assert!(Environment::from_input(&data, "desktop".into(), "verified".into()).is_err());
    }

    #[tokio::test]
    async fn a_remote_runner_needs_its_own_valid_trigger_in_keychain() {
        use super::super::tests::signed_in;
        use crate::test_home::TestHome;
        let home = TestHome::new(tempfile::tempdir().unwrap());
        let (scope, _) = signed_in(&home.create_project(), "http://127.0.0.1:1");
        let input = json!({"agentId":Uuid::new_v4(),"environmentId":Uuid::new_v4(),
            "provider":"claude","kind":"cloud","confirmed":true,
            "cloudEnvironment":"trig_sample","routineKey":"sk-ant-oat01-fixture"});
        let mut env = scope.remember(&input, "sample".into()).unwrap();
        assert!(routine::configured(&scope.profile, &env).await.is_err());
        routine::configure(&scope.profile, env.id, &input)
            .await
            .unwrap();
        routine::configured(&scope.profile, &env).await.unwrap();
        env.cloud_environment = Some("trig_different".into());
        assert!(routine::configured(&scope.profile, &env).await.is_err());
        routine::forget(&scope.profile, env.id).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn approval_is_per_project_and_device_and_pause_does_not_move_the_workspace() {
        use super::super::tests::signed_in;
        use crate::test_home::TestHome;
        let home = TestHome::new(tempfile::tempdir().unwrap());
        let first = home.create_project();
        let (scope, project) = signed_in(&first, "http://127.0.0.1:1");
        let second = home.path().join("another");
        std::fs::create_dir(&second).unwrap();
        let second = second.canonicalize().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::os::unix::fs::symlink("/usr/bin/true", bin.join("claude")).unwrap();
        let another = Uuid::new_v4();
        db::upsert(&scope.db().unwrap(),"projects",&another.to_string(),&another.to_string(),
            &json!({"id":another,"name":"Second","path":second,"folderIdentity":indexer::folder_identity(&second).unwrap(),"role":"owner"})).unwrap();
        let agent = Uuid::new_v4();
        let environment = Uuid::new_v4();
        let setup = json!({"provider":"claude","kind":"local","agentId":agent,"environmentId":environment,"confirmed":true});
        let env = scope.remember(&setup, "verified".into()).unwrap();
        assert!(scope.environment(environment).unwrap().unwrap() == env);
        let mut server =
            json!({"name":"Local","status":"verified","operations":["review","test"],"grants":[]});
        let mut grants = vec![];
        for id in [project, another] {
            let grant = Uuid::new_v4();
            server["grants"].as_array_mut().unwrap().push(
                json!({"id":grant,"projectId":id,"operations":["review"],"status":"pending","approvalRevision":1}),
            );
            let mut approval = json!({"action":"approveAgent","confirmed":true,"projectId":id,"executorId":grant,"operations":["test","review"]});
            assert!(scope
                .project_grant(env.clone(), &server, &approval)
                .is_err());
            approval["approvalRevision"] = json!(1);
            assert!(scope
                .project_grant(env.clone(), &server, &approval)
                .is_err());
            approval["operations"] = json!(["review"]);
            approval["approvalRevision"] = json!(2);
            assert!(scope
                .project_grant(env.clone(), &server, &approval)
                .is_err());
            approval["approvalRevision"] = json!(1);
            approval["allowWorktree"] = json!(id == project);
            let selected = scope
                .project_grant(env.clone(), &server, &approval)
                .unwrap();
            let saved = scope
                .save_approval(selected.clone(), Uuid::new_v4(), true, 1)
                .unwrap();
            let duplicate = scope
                .save_approval(selected.clone(), Uuid::new_v4(), true, 1)
                .unwrap();
            assert_eq!(duplicate.generation, saved.generation);
            assert_eq!(duplicate.pending, saved.pending);
            assert_eq!(saved.allow_worktree, id == project);
            assert_eq!(saved.pending["allowWorktree"] == true, id == project);
            let mut conflicting = selected.clone();
            conflicting.allow_worktree = !saved.allow_worktree;
            assert!(scope
                .save_approval(conflicting.clone(), Uuid::new_v4(), true, 1)
                .is_err());
            assert!(saved.checkout(&scope).is_ok());
            let refreshed = scope
                .save_approval(selected, Uuid::new_v4(), true, 2)
                .unwrap();
            assert_ne!(refreshed.generation, saved.generation);
            assert!(saved.checkout(&scope).is_err());
            assert!(scope.save_approval(saved, Uuid::new_v4(), true, 1).is_err());
            assert_eq!(refreshed.pending["approvalRevision"], 2);
            let mut saved = refreshed;
            saved.save(&scope, Value::Null).unwrap();
            if saved.allow_worktree {
                let mut secondary = saved.clone();
                secondary.secondary = true;
                secondary
                    .save(&scope, json!({"action":"pollExecutor"}))
                    .unwrap();
                assert!(scope
                    .save_approval(conflicting.clone(), Uuid::new_v4(), true, 2)
                    .is_err());
                secondary.save(&scope, Value::Null).unwrap();
            }
            let changed = scope
                .save_approval(conflicting, Uuid::new_v4(), true, 2)
                .unwrap();
            assert_ne!(saved.allow_worktree, changed.allow_worktree);
            assert_ne!(saved.generation, changed.generation);
            grants.push(changed);
        }
        assert_eq!(scope.grants().unwrap().len(), 2);
        let work: assignment::Assignment =
            serde_json::from_value(super::super::tests::claim(project, "review")).unwrap();
        assert!(work.validate(&grants[1], &scope.db().unwrap()).is_err());
        let denied = json!({"confirmed":true,"projectId":Uuid::new_v4(),"executorId":Uuid::new_v4(),"operations":["review"]});
        assert!(scope.project_grant(env.clone(), &server, &denied).is_err());
        scope.suspend(environment, Some(grants[0].id)).unwrap();
        assert!(grants[0].checkout(&scope).is_err());
        assert!(grants[1].checkout(&scope).is_ok());
        scope.suspend(environment, None).unwrap();
        assert!(grants[1].checkout(&scope).is_err());
        assert!(scope.grants().unwrap().iter().all(|grant| !grant.enabled));
        db::set(&scope.db().unwrap(), "device", &json!(Uuid::new_v4())).unwrap();
        assert!(scope.environment(environment).is_err());
    }
}
