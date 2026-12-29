//! Forward one opaque wake at a time from an approved pairing. No executor,
//! local checkout or technical operation can be attached to the bridge.
#[cfg(test)]
mod tests;
mod trigger;

use super::super::message_id;
use super::*;
use std::time::Duration;
use trigger::Trigger;

const PAIR: &str = "Use the paired Mac and check the local bridge.";
const BRIDGE: &str = "bridge";

#[derive(Clone, Copy, Deserialize, Serialize)]
struct PendingTest {
    request: Uuid,
    slot: Uuid,
}

#[derive(Clone, Serialize, Deserialize)]
struct Bridge {
    id: Uuid,
    connection: Uuid,
    device: String,
    generation: Uuid,
    enabled: bool,
    trigger: Option<Uuid>,
    last_event: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<PendingTest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_test: Option<Uuid>,
}

impl Bridge {
    fn storage(id: Uuid) -> String {
        format!("agent-bridge:{id}")
    }

    fn read(scope: &Scope, id: Uuid) -> Result<Option<Self>> {
        let db = scope.db()?;
        let stored = db::get(&db, &Self::storage(id))?;
        if stored.is_null() {
            return Ok(None);
        }
        let pairing: Self = serde_json::from_value(stored).map_err(|_| PAIR)?;
        if pairing.id != id || db::get(&db, "device")? != pairing.device {
            return Err(PAIR.into());
        }
        Ok(Some(pairing))
    }

    // A late response must never enable a pairing after pause or revoke.
    fn replace(&self, scope: &Scope, previous: Option<Uuid>) -> Result<()> {
        let mut db = scope.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let key = Self::storage(self.id);
        let current = db::get(&tx, &key)?;
        if current["generation"] != json!(previous) || db::get(&tx, "device")? != self.device {
            return Err(PAIR.into());
        }
        db::set(&tx, &key, &json!(self))?;
        tx.commit().map_err(|e| e.to_string())
    }

    fn runnable(&self) -> bool {
        self.enabled || self.pending.is_some()
    }

    fn check(&self, scope: &Scope) -> Result<()> {
        match Self::read(scope, self.id)? {
            Some(current) if current.runnable() && current.generation == self.generation => Ok(()),
            _ => Err(PAIR.into()),
        }
    }

    async fn key(&self, scope: &Scope, create: bool) -> Result<Uuid> {
        let name = format!("{}-bridge-{}", scope.profile, self.id);
        tokio::task::spawn_blocking(move || crate::auth::executor_key(&name, create))
            .await
            .map_err(|_| PAIR)?
    }

    async fn poll(&mut self, scope: &Scope, key: Uuid) -> Result<Option<Uuid>> {
        if !self.enabled || self.pending.is_some() {
            return Err(PAIR.into());
        }
        self.check(scope)?;
        let body = json!({"action":"pollBridge","agentVersion":1,"environmentId":self.id,
            "requestId":Uuid::new_v4(),"deviceKey":key});
        let event = sync::api_at(
            &scope.account,
            &scope.origin,
            "POST",
            WORKERS_PATH,
            Some(&body),
        )
        .await?;
        self.check(scope)?;
        self.claim(scope, &event)
    }

    fn claim(&mut self, scope: &Scope, event: &Value) -> Result<Option<Uuid>> {
        if event["status"] == "empty" {
            return Ok(None);
        }
        let id = message_id(event, "eventId")?;
        if event["status"] != "deliver" || id.is_nil() || self.last_event == Some(id) {
            return Err(PAIR.into());
        }
        // This claim was consumed at the service. Mark it locally too before
        // the POST, so neither a lost response nor a restart repeats it.
        self.last_event = Some(id);
        self.replace(scope, Some(self.generation))?;
        Ok(Some(id))
    }

    // Replaying this exact service request can recover the receipt but cannot
    // launch a routine. Only a later one-time event claim can do that.
    async fn submit_test(&mut self, scope: &Scope) -> Result<Value> {
        let pending = self.pending.ok_or(PAIR)?;
        let key = self.key(scope, false).await?;
        Trigger::load(scope, pending.slot).await?;
        self.check(scope)?;
        let body = json!({"agentVersion":1,"action":"testAgent","environmentId":self.id,
            "requestId":pending.request,"deviceKey":key});
        let receipt = scope.mutate(&body).await;
        if let Err(error) = &receipt {
            if !["400:", "403:", "404:", "409:"]
                .iter()
                .any(|code| error.starts_with(code))
            {
                return receipt;
            }
        }
        // Keep the old route on a definitive refusal. An ambiguous response
        // leaves the request journaled, with both routes fenced from polling.
        let mut next = self.clone();
        next.pending = None;
        let obsolete = if receipt.is_ok() {
            next.enabled = true;
            next.last_test = Some(pending.request);
            next.trigger.replace(pending.slot)
        } else {
            Some(pending.slot)
        };
        next.replace(scope, Some(self.generation))?;
        *self = next;
        if obsolete != self.trigger {
            Trigger::forget(scope, obsolete).await?;
        }
        receipt
    }

    async fn run(
        mut self,
        scope: &Scope,
        mut reply: Option<oneshot::Sender<Result<Value>>>,
    ) -> Result<()> {
        while self.pending.is_some() {
            self.check(scope)?;
            let result = self.submit_test(scope).await;
            if let Some(sender) = reply.take() {
                let _ = sender.send(result);
            }
            if self.pending.is_some() {
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        }
        if !self.enabled {
            return Ok(());
        }
        // Keychain can be locked at login. Do not consume an event until
        // both the device key and the selected trigger can be read.
        let (key, trigger) = loop {
            self.check(scope)?;
            if let (Ok(key), Ok(trigger)) = (
                self.key(scope, false).await,
                Trigger::load(scope, self.trigger.ok_or(PAIR)?).await,
            ) {
                break (key, trigger);
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        };
        loop {
            match self.poll(scope, key).await {
                Ok(Some(event)) => {
                    self.check(scope)?;
                    // Ambiguous delivery is never retried. Outstanding pickup
                    // expires through the same service timer as hosted wakes.
                    if trigger.deliver(event).await.is_ok() {
                        continue;
                    }
                }
                Err(e)
                    if [PAIR, SCOPE_CHANGED, "401:", "403:", "404:", "409:"]
                        .iter()
                        .any(|prefix| e.starts_with(prefix)) =>
                {
                    return Err(e)
                }
                _ => (),
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    }
}

struct Poller {
    generation: Uuid,
    stop: watch::Sender<()>,
}

static POLLERS: LazyLock<Mutex<HashMap<Uuid, Poller>>> = LazyLock::new(Mutex::default);

fn start(
    scope: Arc<Scope>,
    bridge: Bridge,
    reply: Option<oneshot::Sender<Result<Value>>>,
) -> Result<()> {
    let mut active = POLLERS.lock().map_err(|_| PAIR)?;
    bridge.check(&scope)?;
    if active
        .get(&bridge.id)
        .is_some_and(|p| p.generation == bridge.generation && !p.stop.is_closed())
    {
        return Ok(());
    }
    let (stop, mut stopped) = watch::channel(());
    active.insert(
        bridge.id,
        Poller {
            generation: bridge.generation,
            stop,
        },
    );
    tokio::spawn(async move {
        tokio::select! {
            biased;
            _ = stopped.changed() => (),
            _ = bridge.run(&scope, reply) => (),
        }
    });
    Ok(())
}

pub(super) fn resume(scope: Arc<Scope>) {
    let Ok(rows) = scope.db().and_then(|db| {
        db::rows(
            &db,
            "SELECT value FROM meta WHERE key GLOB 'agent-bridge:*'",
            &[],
        )
    }) else {
        return;
    };
    for bridge in rows
        .into_iter()
        .filter_map(|v| serde_json::from_value::<Bridge>(v).ok())
        .filter(Bridge::runnable)
    {
        let _ = start(scope.clone(), bridge, None);
    }
}

pub(super) fn disconnect() {
    if let Ok(mut pollers) = POLLERS.lock() {
        pollers.clear();
    }
}

pub(super) async fn suspend(scope: &Scope, id: Uuid) -> Result<()> {
    if let Some(mut bridge) = Bridge::read(scope, id)? {
        let previous = bridge.generation;
        bridge.generation = Uuid::new_v4();
        bridge.enabled = false;
        let candidate = bridge.pending.take().map(|test| test.slot);
        bridge.replace(scope, Some(previous))?;
        {
            let mut pollers = POLLERS.lock().map_err(|_| PAIR)?;
            if pollers.get(&id).is_some_and(|w| w.generation == previous) {
                pollers.remove(&id);
            }
        }
        if candidate != bridge.trigger {
            Trigger::forget(scope, candidate).await?;
        }
    }
    Ok(())
}

pub(super) fn view(scope: &Scope, id: Uuid) -> Result<Option<Value>> {
    Ok(Bridge::read(scope, id)?
        .map(|b| json!({"id":id,"bridge":true,"hasWebhook":b.trigger.is_some()})))
}

fn coordinator(info: &Value, id: Uuid) -> Option<&Value> {
    info["agents"]
        .as_array()?
        .iter()
        .filter(|agent| agent["provider"] == "grok")
        .flat_map(|agent| agent["environments"].as_array().into_iter().flatten())
        .find(|row| {
            row["id"] == json!(id) && row["role"] == "coordinator" && row["kind"] == "cloud"
        })
}

async fn test(scope: Arc<Scope>, input: &Value, body: &mut Value, remote: &Value) -> Result<Value> {
    let id = message_id(body, "environmentId")?;
    let mut pairing = Bridge::read(&scope, id)?.ok_or(PAIR)?;
    if remote["connectionId"] != json!(pairing.connection) || !body["executorId"].is_null() {
        return Err(PAIR.into());
    }
    let request = message_id(body, "requestId")?;
    if pairing.last_test == Some(request) {
        return Ok(json!({"id":id}));
    }
    if pairing.pending.is_some() {
        return Err("409: This Mac is still checking the bridge.".into());
    }
    pairing.key(&scope, false).await?;
    // Save and verify the candidate before disabling the old poller or
    // asking the service to queue any challenge. Only slot IDs enter SQLite.
    let slot = if let Some(trigger) = Trigger::parse(input)? {
        let slot = Uuid::new_v4();
        trigger.save(&scope, slot).await?;
        slot
    } else {
        pairing.trigger.ok_or(PAIR)?
    };
    let expected = pairing.generation;
    pairing.generation = Uuid::new_v4();
    pairing.pending = Some(PendingTest { request, slot });
    let staged = Trigger::load(&scope, slot)
        .await
        .and_then(|_| pairing.replace(&scope, Some(expected)));
    if let Err(err) = staged {
        if pairing.trigger != Some(slot) {
            Trigger::forget(&scope, Some(slot)).await?;
        }
        return Err(err);
    }
    let (reply, receipt) = oneshot::channel();
    start(scope, pairing, Some(reply))?;
    receipt.await.map_err(|_| PAIR)?
}

// Hosted credentials may be sent only after the user-selected trigger and
// the current server mode agree. Device credentials never cross IPC.
pub(super) async fn command(
    scope: Arc<Scope>,
    input: &Value,
    info: &Value,
    body: &mut Value,
) -> Result<Option<Value>> {
    let id = message_id(body, "environmentId")?;
    let action = input["action"].as_str().ok_or(INVALID)?;
    let remote = coordinator(info, id).unwrap_or(&Value::Null);
    let paired = remote["mode"] == BRIDGE;
    let mode = input["mode"].as_str().or_else(|| remote["mode"].as_str());
    let bridge = mode == Some(BRIDGE);
    if action == "testAgent" {
        if !remote.is_null() && input["mode"] != remote["mode"] {
            return Err(PAIR.into());
        }
        if paired || bridge {
            if !paired
                || input["mode"] != BRIDGE
                || input["confirmed"] != true
                || info["bridgeVersion"] != 1
            {
                return Err(PAIR.into());
            }
            return test(scope, input, body, remote).await.map(Some);
        }
        if input.get("url").is_some() || input.get("key").is_some() {
            if remote["mode"] != "webhook" || input["mode"] != "webhook" {
                return Err(PAIR.into());
            }
            if Trigger::parse(input)?.is_some() {
                body["url"] = input["url"].clone();
                body["key"] = input["key"].clone();
            }
        }
        return Ok(None);
    }
    if !body["executorId"].is_null() {
        return Ok(None);
    }
    let reauthorize = action == "reauthorizeAgent";
    if (action == "revokeAgent" || reauthorize && !bridge) && paired {
        let receipt = scope.mutate(body).await?;
        if let Some(mut current) = Bridge::read(&scope, id)? {
            let slot = current.trigger.take();
            current.replace(&scope, Some(current.generation))?;
            Trigger::forget(&scope, slot).await?;
        }
        return Ok(Some(receipt));
    }
    if !bridge || !(action == "connectAgent" || reauthorize) {
        return Ok(None);
    }
    if info["bridgeVersion"] != 1
        || input["confirmed"] != true
        || (reauthorize && remote.is_null())
        || (!reauthorize && (input["provider"] != "grok" || input["kind"] != "cloud"))
    {
        return Err(PAIR.into());
    }
    let connection = message_id(
        if body["connectionId"].is_null() {
            remote
        } else {
            body
        },
        "connectionId",
    )?;
    let old = Bridge::read(&scope, id)?;
    // If the first acknowledgement was lost the service may already have
    // paired this environment. Replay only with its original Keychain key.
    let mut pairing = Bridge {
        id,
        connection,
        device: db::device(&scope.db()?)?,
        generation: Uuid::new_v4(),
        enabled: false,
        trigger: None,
        last_event: None,
        pending: None,
        last_test: None,
    };
    body["deviceKey"] = json!(pairing.key(&scope, !paired).await?);
    let receipt = scope.mutate(body).await?;
    if paired && !reauthorize && old.is_some() {
        return Ok(Some(receipt));
    }
    let prior = old.as_ref().and_then(|b| b.trigger);
    if paired && old.as_ref().is_some_and(|b| b.connection == connection) {
        pairing.trigger = prior;
    }
    pairing.replace(&scope, old.map(|b| b.generation))?;
    if prior != pairing.trigger {
        Trigger::forget(&scope, prior).await?;
    }
    Ok(Some(receipt))
}
