//! Desktop-only preferences. Keep them out of grants and their replayable requests.
use super::*;
use crate::live_runtime::{worker_models, WorkerSettings};

pub(super) async fn models(provider: &str) -> Result<Vec<Value>> {
    if !matches!(provider, "claude" | "codex") {
        return Err(INVALID.into());
    }
    let provider = provider.to_owned();
    tokio::task::spawn_blocking(move || worker_models(&provider))
        .await
        .map_err(|_| STALE)?
}

pub(super) async fn validate(input: &Value, provider: &str) -> Result<()> {
    if let Some(value) = input.get("localSettings") {
        let settings: WorkerSettings =
            serde_json::from_value(value.clone()).map_err(|_| INVALID)?;
        if !settings.model.is_empty() || !settings.effort.is_empty() {
            settings
                .validate(&models(provider).await?)
                .map_err(|_| INVALID)?;
        }
    }
    Ok(())
}

pub(super) fn key(id: Uuid, device: &str, registered: bool) -> String {
    let kind = if registered {
        "environment"
    } else {
        "executor"
    };
    format!("inbox-worker-settings:{device}:{kind}:{id}")
}

pub(super) fn load(db: &Connection, key: &str) -> Result<WorkerSettings> {
    let value = db::get(db, key)?;
    if value.is_null() || value.get("connecting").is_some() {
        return Ok(WorkerSettings::default());
    }
    serde_json::from_value(value).map_err(|_| STALE.into())
}

pub(super) fn initialize(db: &Connection, key: &str, input: &Value) -> Result<()> {
    let value = input
        .get("localSettings")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let settings: WorkerSettings = serde_json::from_value(value).map_err(|_| INVALID)?;
    db::set(db, key, &json!(settings))
}

impl Grant {
    pub(super) fn settings_key(&self) -> String {
        key(
            self.environment.as_ref().map_or(self.id, |env| env.id),
            &self.device,
            self.environment.is_some(),
        )
    }

    pub(super) fn worker_settings(
        &self,
        db: &Connection,
        inbox_thread: bool,
    ) -> Result<WorkerSettings> {
        if !inbox_thread || self.cloud() {
            return Ok(WorkerSettings::default());
        }
        load(db, &self.settings_key())
    }
}

impl Scope {
    pub(super) async fn edit_worker(&self, input: &Value) -> Result<Value> {
        if input["confirmed"] != true
            || input.get("environmentId").is_some() == input.get("executorId").is_some()
        {
            return Err(INVALID.into());
        }
        let (key, provider, device) = if input.get("environmentId").is_some() {
            let id = super::super::message_id(input, "environmentId")?;
            let env = self.environment(id)?.ok_or(STALE)?;
            if env.kind != "local" || env.remote(&self.agents().await?).is_none() {
                return Err(STALE.into());
            }
            (key(id, &env.device, true), env.provider, env.device)
        } else {
            let id = super::super::message_id(input, "executorId")?;
            self.supported().await?;
            let grant = self
                .grants()?
                .into_iter()
                .find(|g| g.id == id && g.enabled && g.environment.is_none())
                .ok_or(STALE)?;
            (grant.settings_key(), grant.selection.provider, grant.device)
        };
        validate(input, &provider).await?;
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if db::get(&tx, "device")? != device {
            return Err(STALE.into());
        }
        edit(&tx, &key, &input["localSettings"])?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(json!({"ok":true}))
    }
}

// A model change from an older view must never re-enable full access.
fn edit(db: &Connection, key: &str, patch: &Value) -> Result<()> {
    let mut settings = load(db, key)?;
    match patch.as_object().ok_or(INVALID)?.len() {
        1 => {
            settings.run_without_approval_prompts = patch["runWithoutApprovalPrompts"]
                .as_bool()
                .ok_or(INVALID)?
        }
        2 => {
            settings.model = patch["model"].as_str().ok_or(INVALID)?.to_owned();
            settings.effort = patch["effort"].as_str().ok_or(INVALID)?.to_owned();
        }
        _ => return Err(INVALID.into()),
    }
    db::set(db, key, &json!(settings))
}

#[cfg(all(test, unix))]
#[test]
fn settings_are_private_and_independent_across_restarts_and_partial_edits() {
    use super::tests::signed_in;
    use crate::test_home::TestHome;
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let (scope, _) = signed_in(&home.create_project(), "http://127.0.0.1:1");
    let id = Uuid::new_v4();
    let worker = key(id, "device", true);
    let db = scope.db().unwrap();
    assert_eq!(load(&db, &worker).unwrap(), WorkerSettings::default());
    initialize(&db,&worker,&json!({"localSettings":{"model":"example","effort":"low","runWithoutApprovalPrompts":true}})).unwrap();
    drop(db);
    let db = scope.db().unwrap();
    assert!(load(&db, &worker).unwrap().run_without_approval_prompts);
    for other in [
        key(id, "another", true),
        key(id, "device", false),
        key(Uuid::new_v4(), "device", true),
    ] {
        assert_eq!(load(&db, &other).unwrap(), WorkerSettings::default());
    }
    edit(&db, &worker, &json!({"runWithoutApprovalPrompts":false})).unwrap();
    assert_eq!(load(&db, &worker).unwrap().effort, "low");
    edit(&db, &worker, &json!({"model":"another","effort":"high"})).unwrap();
    assert!(edit(
        &db,
        &worker,
        &json!({"model":"example","effort":"low","runWithoutApprovalPrompts":true})
    )
    .is_err());
    assert!(edit(&db, &worker, &json!({"runWithoutApprovalPrompts":"yes"})).is_err());
    assert_eq!(
        load(&db, &worker).unwrap(),
        WorkerSettings {
            model: "another".into(),
            effort: "high".into(),
            ..Default::default()
        }
    );
}
