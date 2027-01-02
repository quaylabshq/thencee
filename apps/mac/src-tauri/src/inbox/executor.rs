//! The signed-in desktop owns local grants and native writers. The renderer
//! sees status and one-shot approval previews, never a device key or a prompt.
mod assignment;
mod bridge;
mod events;
mod probe;
mod registry;
mod revision;
mod settings;
mod snapshot;
#[cfg(test)]
mod tests;
mod worker;

use super::{check_context, InboxClient, SCOPE_CHANGED, WORKERS_PATH};
use crate::{
    db::{self, Result},
    indexer,
    live_runtime::{AssignmentAccess, Runtime},
    native, selective_sharing, sources, sync,
};
use registry::Environment;
use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, OnceLock, Weak},
};
use tauri::Emitter;
use tokio::sync::{mpsc, oneshot, watch};
use uuid::Uuid;

const UNAVAILABLE: &str = "404: Local Inbox execution unavailable";
pub(super) const PROVIDER_CHANGED: &str =
    "Sign in to the original provider account or connect a new environment.";
const STALE: &str = "409: The executor or approval changed";
const INVALID: &str = "400: Choose an installed agent, connected folder and permitted operations";
const PREFIX: &str = "inbox-executor:";
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static WORKERS: LazyLock<Mutex<HashMap<Uuid, Arc<Worker>>>> = LazyLock::new(Mutex::default);

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Investigate,
    Implement,
    Test,
    Review,
    Correct,
}

impl Operation {
    fn access(self) -> AssignmentAccess {
        match self {
            Self::Investigate | Self::Review => AssignmentAccess::Read,
            Self::Implement | Self::Correct => AssignmentAccess::Edit,
            Self::Test => AssignmentAccess::Test,
        }
    }
}

#[derive(Deserialize, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Selection {
    project_id: Uuid,
    source_id: Option<String>,
    provider: String,
    name: String,
    operations: Vec<Operation>,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
struct Folder {
    root: PathBuf,
    identity: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct Grant {
    id: Uuid,
    generation: Uuid,
    profile: String,
    device: String,
    selection: Selection,
    folder: Folder,
    enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    environment: Option<Environment>,
    // Exactly one mutation in flight, including claims and heartbeats.
    // Its authentication proof lives in Keychain, never in the journal.
    pending: Value,
}

struct Scope {
    account: String,
    origin: String,
    profile: String,
}

impl Scope {
    fn current() -> Result<Self> {
        let cache = db::CacheScope::current()?;
        let origin = cache.origin();
        if !InboxClient::Desktop.allows_workers(
            std::env::var("THENCEE_EXPERIMENTAL").ok().as_deref(),
            origin,
            !cfg!(debug_assertions),
        ) || !(db::is_managed_origin(origin)
            || cfg!(debug_assertions)
                && db::validate_url(origin)?
                    .host_str()
                    .is_some_and(|host| matches!(host, "127.0.0.1" | "localhost" | "[::1]")))
        {
            return Err(UNAVAILABLE.into());
        }
        Ok(Self {
            account: cache.account().ok_or(SCOPE_CHANGED)?.to_owned(),
            origin: origin.to_owned(),
            profile: cache.account_scope_digest().ok_or(SCOPE_CHANGED)?,
        })
    }

    fn db(&self) -> Result<Connection> {
        let cache = db::CacheScope::current()?;
        if cache.account_scope_digest().as_ref() != Some(&self.profile) {
            return Err(SCOPE_CHANGED.into());
        }
        let db = cache.open()?;
        if db::get(&db, "user")? != self.account {
            return Err(SCOPE_CHANGED.into());
        }
        Ok(db)
    }

    async fn supported(&self) -> Result<Value> {
        let info = sync::api_at(&self.account, &self.origin, "GET", WORKERS_PATH, None).await?;
        check_context(&self.account, &self.origin)?;
        if info["experimental"] != true || info["orchestrationVersion"] != 1 {
            return Err(UNAVAILABLE.into());
        }
        Ok(info)
    }

    fn grants(&self) -> Result<Vec<Grant>> {
        self.read_grants(&self.db()?)
    }

    fn read_grants(&self, db: &Connection) -> Result<Vec<Grant>> {
        Ok(db::rows(
            db,
            "SELECT value FROM meta WHERE key GLOB 'inbox-executor:*' ORDER BY rowid DESC",
            &[],
        )?
        .into_iter()
        .filter_map(|v| serde_json::from_value::<Grant>(v).ok())
        .filter(|g| g.profile == self.profile && !g.cloud())
        .collect())
    }

    fn folder(&self, db: &Connection, selection: &Selection) -> Result<Folder> {
        let project = selective_sharing::context(
            db,
            &json!({"accountId":self.account,
            "serviceOrigin":self.origin,"projectId":selection.project_id}),
        )?;
        let source = sources::select(&project, selection.source_id.as_deref())?;
        if source["sourceId"].as_str() != selection.source_id.as_deref() {
            return Err(INVALID.into());
        }
        sources::validate(&source)?;
        let root = sources::selectable_root(source["path"].as_str().ok_or(INVALID)?)?;
        let identity = indexer::folder_identity(&root)?;
        Ok(Folder { root, identity })
    }

    fn change(&self, enable: bool, input: &Value) -> Result<Grant> {
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let mut grant = if enable {
            let mut selection: Selection =
                serde_json::from_value(input.clone()).map_err(|_| INVALID)?;
            selection.name = selection.name.trim().into();
            if input["confirmed"] != true
                || selection.name.is_empty()
                || selection.name.chars().count() > 80
                || !matches!(selection.provider.as_str(), "codex" | "claude")
                || selection.operations.is_empty()
                || selection
                    .operations
                    .iter()
                    .enumerate()
                    .any(|(i, op)| selection.operations[..i].contains(op))
                || native::binary(&selection.provider).is_err()
            {
                return Err(INVALID.into());
            }
            let folder = self.folder(&tx, &selection)?;
            if let Some(existing) = self.read_grants(&tx)?.into_iter().find(|g| {
                (g.enabled || !g.pending.is_null())
                    && g.environment.is_none()
                    && g.selection.project_id == selection.project_id
                    && g.folder == folder
                    && g.selection.provider == selection.provider
            }) {
                return if existing.enabled && selection == existing.selection {
                    Ok(existing)
                } else {
                    Err(STALE.into())
                };
            }
            Grant {
                // Revocation is permanent. Keep old IDs for historical session links only.
                id: Uuid::new_v4(),
                generation: Uuid::new_v4(),
                profile: self.profile.clone(),
                device: db::device(&tx)?,
                folder,
                selection,
                enabled: true,
                environment: None,
                pending: Value::Null,
            }
        } else {
            let id = super::message_id(input, "executorId")?;
            let mut g = self
                .read_grants(&tx)?
                .into_iter()
                .find(|g| g.id == id && g.environment.is_none())
                .ok_or(STALE)?;
            if !g.enabled {
                return Ok(g);
            }
            g.enabled = false;
            g.generation = Uuid::new_v4();
            g
        };
        if enable {
            settings::initialize(&tx, &grant.settings_key(), input)?;
        }
        let mut request = if enable {
            let s = &grant.selection;
            json!({"action":"registerExecutor","name":s.name,"projectId":s.project_id,
                "provider":s.provider,"operations":s.operations})
        } else {
            json!({"action":"pauseExecutor"})
        };
        if enable || grant.pending["action"] != "registerExecutor" {
            request["requestId"] = json!(grant.generation);
            grant.pending = request;
        }
        // A registration may have reached the service before the pause.
        // Resolve its exact receipt first. A disabled grant cannot dispatch.
        db::set(&tx, &grant.key(), &json!(grant))?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(grant)
    }

    fn view(&self) -> Result<Value> {
        let db = self.db()?;
        let grants = self.read_grants(&db)?;
        let providers: Vec<_> = ["codex", "claude"]
            .into_iter()
            .filter(|p| native::binary(p).is_ok())
            .collect();
        let workers = WORKERS.lock().map_err(|_| STALE)?;
        let mut rows = vec![];
        let mut shown = HashSet::new();
        for g in &grants {
            if !shown.insert((
                g.selection.project_id,
                &g.folder.identity,
                &g.selection.provider,
                g.environment.as_ref().map(|env| env.id),
            )) {
                continue;
            }
            let mut row = json!(g.selection);
            row["id"] = json!(g.id);
            if let Some(env) = &g.environment {
                row["environmentId"] = json!(env.id);
            } else if g.enabled && db::get(&db, "device")? == g.device {
                row["localSettings"] = json!(g.worker_settings(&db, true)?);
            }
            row["folder"] = json!(g.folder.root);
            row["state"] = json!(if g.enabled { "blocked" } else { "paused" });
            if let Some(w) = workers.get(&g.id).filter(|w| w.generation == g.generation) {
                let state = w.state.lock().map_err(|_| STALE)?;
                if let Some(fields) = state.as_object() {
                    row.as_object_mut().unwrap().extend(fields.clone());
                }
            }
            rows.push(row);
        }
        Ok(json!({"providers":providers,"executors":rows}))
    }
}

impl Grant {
    fn key(&self) -> String {
        format!("{PREFIX}{}", self.id)
    }

    fn check(&self, scope: &Scope) -> Result<Connection> {
        let db = scope.db()?;
        if self.profile != scope.profile
            || db::get(&db, &self.key())?["generation"] != json!(self.generation)
            || db::get(&db, "device")? != self.device
        {
            return Err(SCOPE_CHANGED.into());
        }
        Ok(db)
    }

    fn checkout(&self, scope: &Scope) -> Result<()> {
        let db = self.check(scope)?;
        if self.cloud() || !self.enabled || scope.folder(&db, &self.selection)? != self.folder {
            return Err(STALE.into());
        }
        native::binary(&self.selection.provider)?;
        Ok(())
    }

    fn save(&mut self, scope: &Scope, mut request: Value) -> Result<()> {
        let mut db = scope.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let key = self.key();
        let current = db::get(&tx, &key)?;
        if current["generation"] != json!(self.generation) || current["pending"] != self.pending {
            return Err(STALE.into());
        }
        if request.is_object() {
            request["requestId"] = json!(Uuid::new_v4());
        }
        self.pending = request;
        db::set(&tx, &key, &json!(self))?;
        tx.commit().map_err(|e| e.to_string())
    }
}

struct Approval {
    input: Value,
    reply: oneshot::Sender<Result<()>>,
}

struct Worker {
    generation: Uuid,
    stop: watch::Sender<bool>,
    approval: mpsc::Sender<Approval>,
    runtime: Mutex<Weak<Runtime>>,
    state: Mutex<Value>,
}

impl Worker {
    fn show(&self, next: Value) {
        if let Ok(mut state) = self.state.lock() {
            if *state != next {
                *state = next;
                if let Some(app) = APP.get() {
                    let _ = app.emit("inbox-executors-changed", ());
                }
            }
        }
    }
    fn cancel(&self) {
        self.stop.send_replace(true);
        if let Some(runtime) = self.runtime.lock().ok().and_then(|r| r.upgrade()) {
            runtime.close_assignment();
        }
    }
}

fn start(scope: Arc<Scope>, grant: Grant) -> Result<()> {
    let (stop, mut stopped) = watch::channel(false);
    let (approval, mut approvals) = mpsc::channel(1);
    let worker = Arc::new(Worker {
        generation: grant.generation,
        stop,
        approval,
        runtime: Mutex::default(),
        state: Mutex::new(json!({"state":if grant.enabled {"connecting"}else{"paused"}})),
    });
    let previous = {
        let mut workers = WORKERS.lock().map_err(|_| STALE)?;
        grant.check(&scope)?;
        if workers
            .get(&grant.id)
            .is_some_and(|w| w.generation == grant.generation && !w.approval.is_closed())
        {
            return Ok(());
        }
        workers.insert(grant.id, worker.clone())
    };
    if let Some(old) = previous {
        old.cancel();
    }
    if !grant.enabled && grant.pending.is_null() {
        return Ok(());
    }
    tokio::spawn(async move {
        tokio::select! {
            biased;
            _ = stopped.changed() => (),
            result = worker.run(&scope,grant,&mut approvals) => {
                if result.is_err() {worker.show(json!({"state":"blocked"}));}
            }
        }
    });
    Ok(())
}

pub(crate) fn install(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
    resume();
}

pub(crate) fn resume() {
    if APP.get().is_none() {
        return;
    }
    tauri::async_runtime::spawn(async {
        let Ok(scope) = Scope::current().map(Arc::new) else {
            return;
        };
        bridge::resume(scope.clone());
        if let Ok(grants) = scope.grants() {
            for grant in grants {
                let _ = start(scope.clone(), grant);
            }
        }
    });
}

pub(crate) fn disconnect() {
    bridge::disconnect();
    if let Ok(mut workers) = WORKERS.lock() {
        let old = std::mem::take(&mut *workers);
        drop(workers);
        for worker in old.values() {
            worker.cancel();
        }
    }
}

pub(super) async fn check_support(account: &str, origin: &str) -> Result<()> {
    let scope = Scope::current()?;
    if scope.account != account || scope.origin != origin {
        return Err(SCOPE_CHANGED.into());
    }
    scope.supported().await.map(|_| ())
}

pub(super) fn check_origin(account: &str, origin: &str) -> Result<()> {
    let scope = Scope::current()?;
    if scope.account != account || scope.origin != origin {
        return Err(SCOPE_CHANGED.into());
    }
    Ok(())
}

pub(super) async fn check_general_work(account: &str, origin: &str) -> Result<()> {
    let scope = Scope::current()?;
    if scope.account != account || scope.origin != origin {
        return Err(SCOPE_CHANGED.into());
    }
    let info = scope.supported().await?;
    if info["generalWorkVersion"] != 2 || info["agentVersion"] != 1 {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

pub(super) async fn check_registry(account: &str, origin: &str) -> Result<()> {
    let scope = Scope::current()?;
    if scope.account != account || scope.origin != origin {
        return Err(SCOPE_CHANGED.into());
    }
    scope.require_registry().await
}

pub(super) async fn command(
    action: &str,
    account: &str,
    origin: &str,
    input: &Value,
) -> Result<Value> {
    let scope = Arc::new(Scope::current()?);
    if scope.account != account || scope.origin != origin {
        return Err(SCOPE_CHANGED.into());
    }
    if matches!(
        action,
        "agent" | "agents" | "probeAgent" | "previewCoordinator"
    ) {
        return registry::command(scope, action, input).await;
    }
    let registry = action != "disableExecutor"
        && scope.supported().await?["agentVersion"] == 1
        && input["agentVersion"] == 1;
    match action {
        "enableExecutor" | "disableExecutor" => {
            let enable = action == "enableExecutor";
            if enable {
                settings::validate(input, input["provider"].as_str().ok_or(INVALID)?).await?;
            }
            let saved = scope.clone();
            let input = input.clone();
            let grant = tokio::task::spawn_blocking(move || saved.change(enable, &input))
                .await
                .map_err(|_| STALE)??;
            start(scope.clone(), grant)?;
        }
        "executorApproval" => {
            let id = super::message_id(input, "executorId")?;
            let grant = scope
                .grants()?
                .into_iter()
                .find(|g| g.id == id && g.enabled && (registry || g.environment.is_none()))
                .ok_or(STALE)?;
            let channel = WORKERS
                .lock()
                .map_err(|_| STALE)?
                .get(&id)
                .filter(|w| w.generation == grant.generation)
                .ok_or(STALE)?
                .approval
                .clone();
            let (reply, result) = oneshot::channel();
            channel
                .try_send(Approval {
                    input: input.clone(),
                    reply,
                })
                .map_err(|_| STALE)?;
            result.await.map_err(|_| STALE)??;
        }
        "executorSession" => {
            let input = input.clone();
            if !registry
                && scope.grants()?.iter().any(|grant| {
                    grant.environment.is_some() && input["executorId"] == json!(grant.id)
                })
            {
                return Err(STALE.into());
            }
            return tokio::task::spawn_blocking(move || scope.session(&input))
                .await
                .map_err(|_| STALE)?;
        }
        "localExecutors" => (),
        _ => return Err(UNAVAILABLE.into()),
    }
    let mut view = scope.view()?;
    if !registry {
        if let Some(rows) = view["executors"].as_array_mut() {
            rows.retain(|r| r["environmentId"].is_null());
        }
    }
    Ok(view)
}
