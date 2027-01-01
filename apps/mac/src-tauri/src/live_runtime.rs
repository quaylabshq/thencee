//! Private agents own their child process. Joined agents only own a local
//! subscription and leave the existing writer running when it closes.

mod app_server;
mod approvals;
mod catalog;
pub(crate) mod images;
pub(crate) mod inbox_recovery;
pub(crate) mod peer;
mod pipe;
pub(crate) use pipe::command as private_command;
mod preferences;
mod questions;
mod stream;
pub(crate) mod tools;
#[cfg(test)]
mod worker_approval_tests;

use crate::{db::Result, session_redaction::SessionRedactor};
pub(crate) use app_server::{recorded_sandbox, ExternalQueue};

use approvals::Approval;
use images::Images;
use pipe::Pipe;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use uuid::Uuid;

const OFFLINE: &str = "The local agent disconnected. Check the original session before continuing.";
const MISMATCH: &str = "Check the original session, account and permissions before reconnecting.";
const UNKNOWN: &str = "Could not confirm delivery. Check the original session before resending.";
const STALE: &str = "The active turn changed. Refresh the session.";
const FAILED: &str =
    "The agent could not finish this turn. Check its local account and usage limits.";
const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum InheritedMode {
    Server(app_server::Access),
    Stream(String),
}

impl InheritedMode {
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Server(access) => &access.label,
            Self::Stream(mode) => mode,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Protocol {
    Server,
    Stream,
}

fn protocol(tool: &str) -> Result<Protocol> {
    match tool {
        "codex" => Ok(Protocol::Server),
        "claude" => Ok(Protocol::Stream),
        _ => Err("This agent does not support Canvas.".into()),
    }
}

/// Only a one-way identity digest leaves the native account probe.
pub(crate) fn subscription(tool: &str) -> Result<String> {
    match protocol(tool)? {
        Protocol::Server => app_server::subscription(),
        Protocol::Stream => stream::subscription(None),
    }
}

fn valid_id(id: &str) -> Result<()> {
    if Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id && !uuid.is_nil()) {
        Ok(())
    } else {
        Err("Invalid canvas or message identifier.".into())
    }
}

fn workspace(cwd: &Path) -> Result<PathBuf> {
    let root = cwd.canonicalize().map_err(|_| MISMATCH)?;
    if !root.is_dir() || root.parent().is_none() {
        return Err(MISMATCH.into());
    }
    Ok(root)
}

/// A busy writer also owns the session while waiting for the next prompt.
pub(crate) fn active(tool: &str, native_id: &str) -> Result<bool> {
    valid_id(native_id)?;
    match protocol(tool)? {
        Protocol::Server => app_server::active(native_id),
        Protocol::Stream => stream::active(native_id),
    }
}

/// Read the running process list once per discovery pass, not per saved chat.
pub(crate) fn registered_sessions() -> Result<std::collections::HashSet<String>> {
    Ok(stream::registry()?
        .iter()
        .filter_map(|r| r["sessionId"].as_str().map(str::to_owned))
        .collect())
}

pub(crate) struct Runtime {
    native_id: String,
    connection: Mutex<Connection>,
    updates: watch::Receiver<u64>,
}

struct Connection {
    pipe: Pipe,
    session: Session,
}

enum Delivery {
    Turn,
    Enqueuing,
    Queued(app_server::Receipt),
}

struct Pending {
    id: String,
    delivery: Delivery,
    text: String,
    images: Images,
}

/// These preferences come from the local owner, never from a queued assignment.
#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WorkerSettings {
    pub run_without_approval_prompts: bool,
    pub model: String,
    pub effort: String,
}

impl WorkerSettings {
    pub(crate) fn validate(&self, models: &[Value]) -> Result<()> {
        let offered = models.iter().find(|m| m["id"] == self.model);
        if self.model.is_empty() && self.effort.is_empty()
            || !self.model.is_empty()
                && offered.is_some_and(|m| {
                    self.effort.is_empty()
                        || m["efforts"]
                            .as_array()
                            .is_some_and(|efforts| efforts.iter().any(|e| e == &self.effort))
                })
        {
            Ok(())
        } else {
            Err("Choose an available model and reasoning level for this worker.".into())
        }
    }
}

/// Read the same model catalog used by Canvas without starting a conversation.
pub(crate) fn worker_models(provider: &str) -> Result<Vec<Value>> {
    match protocol(provider)? {
        Protocol::Server => app_server::worker_models(),
        Protocol::Stream => stream::worker_models(),
    }
}

/// Derived from the owner's approved operations for this device.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AssignmentAccess {
    /// Only summarize existing session evidence. Never a project grant.
    Conclude,
    Read,
    Edit,
    Test,
    EditAndTest,
}

impl AssignmentAccess {
    // Both providers' prompt-free modes can run commands and modify files.
    // Keep narrower grants on the provider's restricted path.
    fn worker_settings(self, mut worker: WorkerSettings) -> WorkerSettings {
        worker.run_without_approval_prompts &= self == Self::EditAndTest;
        worker
    }

    pub(crate) fn edits(self) -> bool {
        matches!(self, Self::Edit | Self::EditAndTest)
    }

    fn tests(self) -> bool {
        matches!(self, Self::Test | Self::EditAndTest)
    }
}

struct Session {
    assignment: Option<AssignmentAccess>,
    inbox_thread: bool,
    worker: WorkerSettings,
    subscription: Option<String>,
    protocol: Protocol,
    id: String,
    root: PathBuf,
    permission_mode: String,
    account_mode: &'static str,
    // Compare native settings on later events without exposing them to the UI.
    policy: Value,
    awaiting_policy: bool,
    plan: bool,
    auth: String,
    tools: tools::Tools,
    integrations: bool,
    joined: bool,
    catalog: catalog::Catalog,
    models: Vec<Value>,
    model_request: Option<String>,
    model: String,
    effort: String,
    activity: &'static str,
    offline: bool,
    turn: Option<String>,
    messages: Vec<Value>,
    partial: String,
    approvals: VecDeque<Approval>,
    patch: Option<(String, Value)>,
    error: Option<&'static str>,
    pending: Option<Pending>,
    previews: VecDeque<(String, Images)>,
    files: Vec<String>,
}

impl Session {
    fn new(protocol: Protocol, root: PathBuf, id: Option<&str>) -> Self {
        Self {
            assignment: None,
            inbox_thread: false,
            worker: WorkerSettings::default(),
            subscription: None,
            protocol,
            root,
            id: id.unwrap_or_default().into(),
            permission_mode: String::new(),
            account_mode: "",
            auth: String::new(),
            policy: Value::Null,
            awaiting_policy: false,
            plan: false,
            tools: Default::default(),
            integrations: false,
            joined: false,
            catalog: catalog::Catalog::default(),
            models: vec![],
            model_request: None,
            model: String::new(),
            effort: String::new(),
            activity: "",
            offline: false,
            turn: None,
            messages: Vec::new(),
            partial: String::new(),
            approvals: VecDeque::new(),
            patch: None,
            error: None,
            pending: None,
            previews: VecDeque::new(),
            files: Vec::new(),
        }
    }

    fn record_input(&mut self, id: &str, content: &Value) -> Result<()> {
        let pending = self.pending.as_ref().ok_or(MISMATCH)?;
        if id != pending.id
            || !pending
                .images
                .matches(self.protocol, &pending.text, content)
        {
            return Err(MISMATCH.into());
        }
        let pending = self.pending.take().ok_or(MISMATCH)?;
        self.messages.push(json!({
            "role":"user", "text":SessionRedactor::text(&pending.text), "commandId":id
        }));
        if pending.images.size() > 0 {
            self.previews.push_back((pending.id, pending.images));
            while self.previews.len() > 8
                || self
                    .previews
                    .iter()
                    .map(|(_, images)| images.size())
                    .sum::<usize>()
                    > images::QUEUE_BYTES
            {
                self.previews.pop_front();
            }
        }
        self.partial.clear();
        self.activity = "";
        self.error = None;
        Ok(())
    }

    /// Only display project-relative references reported by native tools.
    /// Never infer paths by parsing shell text or tool output.
    fn note_file(&mut self, file: &Value) {
        let Some(raw) = file.as_str() else { return };
        let path = Path::new(raw);
        let relative = path.strip_prefix(&self.root).unwrap_or(path);
        let Ok(name) = orka_core::paths::portable_relative(relative) else {
            return;
        };
        if name.len() <= 1024
            && self.files.len() < 32
            && !self.files.contains(&name)
            && !name.split('/').any(|part| part.starts_with('.'))
            && !orka_core::paths::is_env_path(&name)
            && !name
                .chars()
                .any(|c| matches!(c,'\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
            && SessionRedactor::text(&name) == name
        {
            self.files.push(name);
        }
    }

    fn assistant(&mut self, text: &str) {
        self.partial.clear();
        self.activity = "";
        if !text.trim().is_empty() {
            self.messages.push(json!({
                "role":"assistant", "text":SessionRedactor::text(text),
                "files":std::mem::take(&mut self.files)
            }));
        }
    }

    fn confirmed(&self, id: &str) -> bool {
        self.messages.iter().rev().any(|row| row["commandId"] == id)
    }

    fn complete(&mut self, failed: bool) {
        // A queued submission can outlive this turn. A steer belongs to
        // its target turn even when we joined from another window.
        if self.protocol == Protocol::Server
            && self
                .pending
                .as_ref()
                .is_some_and(|p| matches!(p.delivery, Delivery::Turn))
        {
            self.pending = None;
        }
        self.tools.interrupt();
        self.turn = None;
        self.partial.clear();
        self.files.clear();
        self.approvals.clear();
        self.patch = None;
        self.activity = "";
        self.error = failed.then_some(FAILED);
    }

    fn queued_input(&self) -> Option<(&str, &app_server::Receipt)> {
        let pending = self.pending.as_ref()?;
        match &pending.delivery {
            Delivery::Queued(receipt) => Some((&pending.id, receipt)),
            _ => None,
        }
    }

    fn snapshot(&self) -> Value {
        // A durable queue entry is not an active turn. After sharing ends,
        // Send must stay reachable to recheck edits in the original window.
        let state = if self.offline {
            "offline"
        } else if !self.approvals.is_empty() {
            "approval"
        } else if self.turn.is_some() || (self.pending.is_some() && self.queued_input().is_none()) {
            "working"
        } else {
            "idle"
        };
        if self.assignment.is_some() {
            return json!({"state":state,"approval":self.approvals.front().map(approvals::Approval::preview),
                "messages":[self.messages.last()],"error":self.error});
        }
        let mut snapshot = json!({
            "state":state, "connection":self.joined.then_some("shared"), "turnId":self.turn, "messages":self.messages,
            "control":if self.protocol == Protocol::Server { "steer" } else { "redirect" },
            "integrations":self.integrations,"tools":self.tools.rows(),"model":self.model,"modelName":self.model_name(),"effort":self.effective_effort(),"activity":self.activity, "permissionMode":self.permission_mode,
            "accountMode":self.account_mode,
            // The sharing boundary holds unfinished lines and checks them again.
            "partial":SessionRedactor::text(&self.partial),
        });
        if let Some(request) = self.approvals.front() {
            snapshot["approval"] = request.preview();
        }
        if let Some(error) = self.error {
            snapshot["error"] = json!(error);
        }
        snapshot
    }
}

impl Runtime {
    pub(crate) fn assignment(
        tool: &str,
        native_id: Option<&str>,
        root: &Path,
        access: AssignmentAccess,
        inbox_thread: bool,
        subscription: Option<String>,
        worker: WorkerSettings,
    ) -> Result<Self> {
        if let Some(id) = native_id {
            if active(tool, id)? {
                return Err("Session already has a writer.".into());
            }
        }
        let mut session = Session::new(protocol(tool)?, workspace(root)?, native_id);
        session.assignment = Some(access);
        session.inbox_thread = inbox_thread;
        if inbox_thread {
            session.worker = access.worker_settings(worker);
        }
        session.subscription = subscription;
        Self::connect(session, None, None)
    }

    pub(crate) fn close_assignment(&self) {
        if let Ok(mut c) = self.connection.lock() {
            if c.session.assignment.is_some() {
                c.disconnect(OFFLINE);
            }
        }
    }

    pub(crate) fn open(tool: &str, native_id: Option<&str>, cwd: &Path) -> Result<Self> {
        Self::open_with_mode(tool, native_id, cwd, None)
    }

    /// The optional mode is taken from the original session's verified,
    /// locally reviewed transcript. Prompts cannot set or change it.
    pub(crate) fn open_with_mode(
        tool: &str,
        native_id: Option<&str>,
        cwd: &Path,
        mode: Option<&str>,
    ) -> Result<Self> {
        Self::start(tool, native_id, cwd, mode, false)
    }
    pub(crate) fn start(
        tool: &str,
        native_id: Option<&str>,
        cwd: &Path,
        mode: Option<&str>,
        integrations: bool,
    ) -> Result<Self> {
        if integrations && native_id.is_some() {
            return Err(MISMATCH.into());
        }
        let protocol = protocol(tool)?;
        if mode.is_some() && (protocol != Protocol::Stream || native_id.is_none()) {
            return Err(MISMATCH.into());
        }
        let root = workspace(cwd)?;
        if let Some(id) = native_id {
            if active(tool, id)? {
                return Err("The session is active in another window. Choose Move control to continue here.".into());
            }
        }
        let mut session = Session::new(protocol, root, native_id);
        session.integrations = integrations;
        let mode = mode.map(|value| InheritedMode::Stream(value.to_owned()));
        Self::connect(session, mode.as_ref(), None)
    }

    pub(crate) fn join(original: &str, cwd: &Path, mode: Option<&InheritedMode>) -> Result<Self> {
        valid_id(original)?;
        let access = match mode {
            Some(InheritedMode::Server(access)) => Some(access),
            None => None,
            _ => return Err(MISMATCH.into()),
        };
        let mut session = Session::new(Protocol::Server, workspace(cwd)?, Some(original));
        session.joined = true;
        session.integrations = true;
        let connection = app_server::join(session, access)?;
        if connection.session.id != original {
            return Err(MISMATCH.into());
        }
        Self::connected(connection)
    }

    /// Keep the original writer and its turn untouched. Only the new session
    /// accepts commands from Live, and only after the provider proves its ID.
    pub(crate) fn continue_from(
        tool: &str,
        original: &str,
        cwd: &Path,
        mode: Option<&InheritedMode>,
    ) -> Result<Self> {
        valid_id(original)?;
        let mut session = Session::new(protocol(tool)?, workspace(cwd)?, None);
        session.integrations = session.protocol == Protocol::Server;
        Self::connect(session, mode, Some(original))
    }

    fn connect(
        session: Session,
        mode: Option<&InheritedMode>,
        parent: Option<&str>,
    ) -> Result<Self> {
        let connection = match (session.protocol, mode) {
            (Protocol::Server, Some(InheritedMode::Server(access))) => {
                app_server::open(session, parent.map(|id| (id, Some(access))))?
            }
            (Protocol::Server, None) => app_server::open(session, parent.map(|id| (id, None)))?,
            (Protocol::Stream, Some(InheritedMode::Stream(mode))) => {
                stream::open(session, Some(mode), parent)?
            }
            (Protocol::Stream, None) => stream::open(session, None, parent)?,
            _ => return Err(MISMATCH.into()),
        };
        valid_id(&connection.session.id)?;
        if parent == Some(&connection.session.id) {
            return Err(MISMATCH.into());
        }
        Self::connected(connection)
    }

    fn connected(connection: Connection) -> Result<Self> {
        Ok(Self {
            native_id: connection.session.id.clone(),
            updates: connection.pipe.updates.clone(),
            connection: Mutex::new(connection),
        })
    }

    pub(crate) fn changes(&self) -> watch::Receiver<u64> {
        let mut updates = self.updates.clone();
        updates.borrow_and_update();
        updates
    }

    pub(crate) fn native_id(&self) -> &str {
        &self.native_id
    }

    pub(crate) fn shareable(&self) -> bool {
        self.drain().is_ok()
    }

    /// Advance the native event stream even when no renderer is watching.
    pub(crate) fn drain(&self) -> Result<()> {
        self.connection.lock().map_err(|_| OFFLINE)?.drain()
    }

    pub(crate) fn snapshot(&self) -> Value {
        let mut c = self.connection.lock().unwrap_or_else(|e| e.into_inner());
        let _ = c.drain();
        c.session.snapshot()
    }

    // Only the owner's local view gets private thumbnails. The shared preview,
    // archive and publish frames must never include earlier image bytes.
    pub(crate) fn include_previews(&self, view: &mut Value) -> Result<()> {
        let c = self.connection.lock().map_err(|_| OFFLINE)?;
        if !c.session.previews.is_empty() {
            for row in view["messages"].as_array_mut().into_iter().flatten() {
                if let Some((_, images)) = c
                    .session
                    .previews
                    .iter()
                    .find(|(id, _)| row["commandId"] == *id)
                {
                    images.include(row);
                }
            }
        }
        Ok(())
    }

    #[cfg(test)]
    fn send(&self, text: &str, command_id: &str, expected_turn: Option<&str>) -> Result<()> {
        self.send_with_images(text, command_id, expected_turn, &Images::default())
    }

    pub(crate) fn send_with_images(
        &self,
        text: &str,
        command_id: &str,
        expected_turn: Option<&str>,
        images: &Images,
    ) -> Result<()> {
        let mut c = self.submit(text, command_id, expected_turn, images)?;
        c.confirm_input(command_id)
    }

    // A room observes the input echo on its existing event stream. Do not
    // hold the room heartbeat or the host lock while waiting for that echo.
    pub(crate) fn submit_claim(
        &self,
        text: &str,
        command_id: &str,
        expected_turn: Option<&str>,
        images: &Images,
    ) -> Result<()> {
        self.submit(text, command_id, expected_turn, images)
            .map(drop)
    }

    pub(crate) fn recall_claim(&self, command_id: &str) -> Result<()> {
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.drain()?;
        let Some((_, receipt)) = c.session.queued_input().filter(|(id, _)| *id == command_id)
        else {
            return Ok(());
        };
        let receipt = receipt.clone();
        c.verify_control()?;
        receipt.cancel(&mut c, command_id)?;
        c.session.pending = None;
        Ok(())
    }

    pub(crate) fn pending_input(&self) -> Result<bool> {
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.drain()?;
        c.check_queue()?;
        Ok(c.session.pending.is_some())
    }

    pub(crate) fn confirmed(&self, command_id: &str) -> bool {
        self.connection
            .lock()
            .is_ok_and(|c| c.session.confirmed(command_id))
    }

    fn submit(
        &self,
        text: &str,
        command_id: &str,
        expected_turn: Option<&str>,
        images: &Images,
    ) -> Result<MutexGuard<'_, Connection>> {
        valid_id(command_id)?;
        if text.trim().is_empty() || text.len() > 64 * 1024 || text.contains('\0') {
            return Err("Enter a shorter, non-empty message.".into());
        }
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.verify_control()?;
        c.check_queue()?;
        if c.session.queued_input().is_some() {
            return Err("Check the previous message in the original queue before sending.".into());
        }
        if c.session.pending.is_some()
            || !c.session.approvals.is_empty()
            || c.session.turn.as_deref() != expected_turn
            || c.session.confirmed(command_id)
        {
            return Err(STALE.into());
        }
        c.session.pending = Some(Pending {
            id: command_id.into(),
            delivery: Delivery::Turn,
            text: text.into(),
            images: images.clone(),
        });
        let dispatched = match c.session.protocol {
            Protocol::Server => app_server::send(&mut c, text, command_id, expected_turn, images),
            Protocol::Stream => {
                stream::send(&mut c, text, command_id, expected_turn.is_some(), images)
            }
        };
        if dispatched.is_err() {
            c.disconnect(UNKNOWN);
            return Err(UNKNOWN.into());
        }
        Ok(c)
    }

    pub(crate) fn interrupt(&self) -> Result<()> {
        self.stop_turn(None)
    }

    pub(crate) fn interrupt_if_current(&self, expected: &str) -> Result<()> {
        self.stop_turn(Some(expected))
    }

    fn stop_turn(&self, expected: Option<&str>) -> Result<()> {
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.drain()?;
        if expected.is_some() && (!c.session.joined || c.session.turn.as_deref() != expected) {
            return Ok(());
        }
        let turn = c.session.turn.clone().ok_or(STALE)?;
        match c.session.protocol {
            Protocol::Server => {
                let id = &self.native_id;
                app_server::rpc(
                    &mut c,
                    "turn/interrupt",
                    json!({"threadId":id,"turnId":turn}),
                )?;
                // The interrupt acknowledgement can precede the end of the
                // turn. Let the next send see the actual post-Stop state.
                if c.session.turn.as_ref() == Some(&turn) {
                    c.until(|s, _| s.turn.as_ref() != Some(&turn))?;
                }
            }
            Protocol::Stream => {
                stream::control(&mut c, "interrupt")?;
            }
        }
        Ok(())
    }

    pub(crate) fn approve(&self, id: &str, allow: bool) -> Result<()> {
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.verify_control()?;
        let response = c.session.reply(id, approvals::Reply::Permission(allow))?;
        c.write(response)
    }

    pub(crate) fn answer(&self, id: &str, input: &Value) -> Result<()> {
        let mut c = self.connection.lock().map_err(|_| OFFLINE)?;
        c.verify_control()?;
        let response = c.session.reply(id, approvals::Reply::Questions(input))?;
        c.write(response)
    }
}

impl Connection {
    // Private sends and handovers have no room receipt to reconcile a late echo.
    fn confirm_input(&mut self, id: &str) -> Result<()> {
        if (self.session.pending.is_some() && self.until(|s, _| s.pending.is_none()).is_err())
            || !self.session.confirmed(id)
        {
            self.disconnect(UNKNOWN);
            return Err(UNKNOWN.into());
        }
        Ok(())
    }

    // The original window may have removed or edited our queued submission.
    // Check only on user action, and never retire it during a turn that
    // could still emit the input. Absence is not proof of delivery.
    fn check_queue(&mut self) -> Result<()> {
        let Some((id, receipt)) = self.session.queued_input() else {
            return Ok(());
        };
        if self.session.turn.is_some() {
            return Ok(());
        }
        let (id, receipt) = (id.to_owned(), receipt.clone());
        if !receipt.pending(self, &id)? {
            self.drain()?;
            if self.session.turn.is_none() {
                self.session.pending = None;
            }
        }
        Ok(())
    }

    fn verify_control(&mut self) -> Result<()> {
        self.drain()?;
        let result = match self.session.protocol {
            Protocol::Server => app_server::verify(self),
            Protocol::Stream => stream::verify(self),
        };
        if let Err(error) = result {
            self.disconnect(MISMATCH);
            return Err(error);
        }
        // The provider may have closed a turn or withdrawn a request while
        // we checked the account and writer. Re-evaluate before dispatch.
        self.drain()
    }

    fn disconnect(&mut self, reason: &'static str) {
        self.session.complete(false);
        self.session.pending = None;
        self.session.offline = true;
        self.session.error = Some(reason);
        self.pipe.stop();
    }

    fn write(&mut self, message: Value) -> Result<()> {
        if self.pipe.write(message).is_err() {
            self.disconnect(OFFLINE);
            return Err(OFFLINE.into());
        }
        Ok(())
    }

    fn process(&mut self, event: &Value) -> Result<()> {
        let result = match self.session.protocol {
            Protocol::Server => app_server::event(&mut self.session, event),
            Protocol::Stream => stream::event(&mut self.session, event),
        };
        match result {
            Ok(Some(response)) => self.write(response)?,
            Ok(None) if self.session.partial.len() <= 1024 * 1024 => (),
            _ => {
                self.disconnect(MISMATCH);
                return Err(MISMATCH.into());
            }
        }
        self.catalog_event(event);
        Ok(())
    }

    fn drain(&mut self) -> Result<()> {
        if self.session.offline {
            return Err(OFFLINE.into());
        }
        loop {
            match self.pipe.try_receive() {
                Ok(Some(event)) => self.process(&event)?,
                Ok(None) => return Ok(()),
                Err(_) => {
                    self.disconnect(OFFLINE);
                    return Err(OFFLINE.into());
                }
            }
        }
    }

    fn until(&mut self, done: impl Fn(&Session, &Value) -> bool) -> Result<Value> {
        let end = Instant::now() + TIMEOUT;
        loop {
            let event = self.pipe.receive(end)?;
            self.process(&event)?;
            if done(&self.session, &event) {
                return Ok(event);
            }
        }
    }
}

#[cfg(test)]
mod tests;
