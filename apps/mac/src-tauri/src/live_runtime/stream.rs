use super::{
    approvals, json, pipe, Connection, Images, Pipe, Protocol, Result, Session, Uuid, Value,
    MISMATCH, TIMEOUT,
};
use std::{
    path::Path,
    process::{Command, Stdio},
    thread,
};
use tokio::io::AsyncReadExt;

const REGISTRY_ERROR: &str = "Could not verify the original agent's status.";

pub(crate) fn command(cwd: &Path) -> Result<Command> {
    let mut cmd = pipe::command("claude", cwd)?;
    // An explicit override selects a different Keychain identity, even if
    // its path happens to be the provider's ordinary home.
    if let Some(directory) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        cmd.env("CLAUDE_CONFIG_DIR", directory);
    }
    Ok(cmd)
}

async fn read_output(cmd: Command) -> Result<Vec<u8>> {
    const MAX: u64 = 4 * 1024 * 1024;
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| REGISTRY_ERROR)?;
    let mut data = Vec::new();
    child
        .stdout
        .take()
        .ok_or(REGISTRY_ERROR)?
        .take(MAX + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|_| REGISTRY_ERROR)?;
    if data.len() as u64 > MAX || !child.wait().await.map_err(|_| REGISTRY_ERROR)?.success() {
        return Err(REGISTRY_ERROR.into());
    }
    Ok(data)
}

pub(super) fn query(mut cmd: Command) -> Result<Vec<u8>> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Discovery and dispatch can run on blocking workers with or without
    // a Tokio handle. Wait for process completion in a bounded query.
    thread::spawn(move || -> Result<Vec<u8>> {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| REGISTRY_ERROR)?
            .block_on(async {
                tokio::time::timeout(TIMEOUT, read_output(cmd))
                    .await
                    .map_err(|_| REGISTRY_ERROR)?
            })
    })
    .join()
    .map_err(|_| REGISTRY_ERROR)?
}

pub(super) fn registry() -> Result<Vec<Value>> {
    let mut cmd = command(&crate::db::home()?)?;
    cmd.args([
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "agents",
        "--json",
    ]);
    let rows: Vec<Value> = serde_json::from_slice(&query(cmd)?).map_err(|_| REGISTRY_ERROR)?;
    if rows.iter().any(|row| row["sessionId"].as_str().is_none()) {
        return Err(REGISTRY_ERROR.into());
    }
    Ok(rows)
}

fn agents(id: &str) -> Result<Vec<Value>> {
    Ok(registry()?
        .into_iter()
        .filter(|row| row["sessionId"] == id)
        .collect())
}

pub(super) fn active(id: &str) -> Result<bool> {
    Ok(!agents(id)?.is_empty())
}

pub(super) fn single_writer(id: &str, root: &Path) -> Result<Value> {
    let mut rows = agents(id)?;
    if rows.len() != 1
        || rows[0]["cwd"]
            .as_str()
            .and_then(|dir| Path::new(dir).canonicalize().ok())
            .as_deref()
            != Some(root)
    {
        return Err(MISMATCH.into());
    }
    Ok(rows.remove(0))
}

pub(super) fn only_writer(c: &Connection) -> Result<()> {
    if single_writer(&c.session.id, &c.session.root)?["pid"] != c.pipe.pid() {
        return Err(MISMATCH.into());
    }
    Ok(())
}

pub(super) fn verify(c: &Connection) -> Result<()> {
    only_writer(c)?;
    if let Some(expected) = &c.session.subscription {
        if subscription(None)? != *expected {
            return Err(MISMATCH.into());
        }
    }
    Ok(())
}

fn mode(value: &str) -> Result<&'static str> {
    match value {
        "default" | "manual" => Ok("Default"),
        "acceptEdits" => Ok("Accept edits"),
        "bypassPermissions" => Ok("Bypass permissions"),
        "plan" => Ok("Plan mode"),
        "dontAsk" => Ok("Never ask"),
        "auto" => Ok("Auto mode"),
        _ => Err(MISMATCH.into()),
    }
}

pub(super) fn account_mode(account: &Value) -> &'static str {
    if account["apiProvider"]
        .as_str()
        .is_some_and(|v| v != "firstParty")
    {
        return "Managed";
    }
    if account["subscriptionType"]
        .as_str()
        .is_some_and(|v| !v.trim().is_empty())
        || account["tokenSource"]
            .as_str()
            .is_some_and(|v| !v.is_empty() && v != "none")
    {
        return "Subscription";
    }
    if account["apiKeySource"]
        .as_str()
        .is_some_and(|v| !v.is_empty() && v != "none")
    {
        return "API key";
    }
    "Unknown"
}

fn subscription_identity(status: &Value, running: Option<&Value>) -> Result<String> {
    fn organization(account: &Value) -> Result<Option<&str>> {
        // Newer CLI versions use orgId in auth status. Both spellings
        // must identify the same organization if the provider sends both.
        let mut id = None;
        for field in ["orgUuid", "orgId"] {
            if account[field].is_null() {
                continue;
            }
            let value = account[field]
                .as_str()
                .filter(|v| !v.trim().is_empty())
                .ok_or(MISMATCH)?;
            if id.is_some_and(|prior| prior != value) {
                return Err(MISMATCH.into());
            }
            id = Some(value);
        }
        Ok(id)
    }
    if status["loggedIn"] != true
        || status["authMethod"] != "claude.ai"
        || status["apiProvider"] != "firstParty"
    {
        return Err(MISMATCH.into());
    }
    let email = status["email"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .ok_or(MISMATCH)?;
    let org = organization(status)?.ok_or(MISMATCH)?;
    if let Some(account) = running {
        if account["email"] != email || organization(account)?.is_some_and(|id| id != org) {
            return Err(MISMATCH.into());
        }
    }
    Ok(crate::db::digest(
        json!(["claude", email, org]).to_string().as_bytes(),
    ))
}

pub(super) fn subscription(running: Option<&Value>) -> Result<String> {
    let mut cmd = command(&crate::db::home()?)?;
    cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("DISABLE_AUTOUPDATER", "1")
        .args(["auth", "status", "--json"]);
    let status = serde_json::from_slice(&query(cmd)?).map_err(|_| MISMATCH)?;
    subscription_identity(&status, running)
}

fn stream_command(root: &Path, allow_key: bool) -> Result<Command> {
    let mut cmd = command(root)?;
    cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("DISABLE_AUTOUPDATER", "1")
        .args([
            "-p",
            "--strict-mcp-config",
            "--setting-sources",
            "user",
            "--disallowed-tools",
            "EnterPlanMode,ExitPlanMode",
            "--verbose",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--replay-user-messages",
            "--permission-prompt-tool",
            "stdio",
        ]);
    let key = std::env::var_os("ANTHROPIC_API_KEY").filter(|v| allow_key && !v.is_empty());
    if let Some(key) = &key {
        cmd.env("ANTHROPIC_API_KEY", key);
    }
    #[cfg(test)]
    if let Ok(origin) = std::env::var("ANTHROPIC_BASE_URL") {
        if origin.starts_with("http://127.0.0.1:")
            && key.as_deref() == Some(std::ffi::OsStr::new("local-fixture"))
            && std::env::var_os("ORKA_TEST_HOME").is_some()
        {
            cmd.env("ANTHROPIC_BASE_URL", origin)
                .env("CLAUDE_CODE_TMPDIR", std::env::temp_dir());
        }
    }
    Ok(cmd)
}

pub(super) fn worker_models() -> Result<Vec<Value>> {
    let root = crate::db::home()?;
    let mut cmd = stream_command(&root, cfg!(test))?;
    let id = Uuid::new_v4().to_string();
    cmd.args([
        "--no-session-persistence",
        "--safe-mode",
        "--restricted",
        "--tools",
        "",
        "--session-id",
        &id,
    ]);
    let mut c = Connection {
        pipe: Pipe::start(&mut cmd)?,
        session: Session::new(Protocol::Stream, root, Some(&id)),
    };
    let init = control(&mut c, "initialize")?;
    Ok(super::preferences::stream_models(&init))
}

fn worker_model(c: &mut Connection, resume: bool) -> Result<()> {
    let worker = c.session.worker.clone();
    worker.validate(&c.session.models)?;
    if worker.model.is_empty() && !resume {
        super::preferences::read_settings(c, true);
        return Ok(());
    }
    // Without a user preference, resume may silently carry over the prior
    // turn's model. Reapply the provider default when the owner clears it.
    let selected = if worker.model.is_empty() {
        let settings = control(c, "get_settings")?;
        if let Some(model) = super::preferences::label(&settings["effective"]["model"]) {
            super::preferences::apply_settings(&mut c.session, &settings, Some(model));
            return Ok(());
        }
        "default"
    } else {
        &worker.model
    };
    request(c, json!({"subtype":"set_model","model":selected}))?;
    if !worker.effort.is_empty() {
        request(
            c,
            json!({"subtype":"apply_flag_settings","settings":{"effortLevel":worker.effort}}),
        )?;
    }
    let settings = control(c, "get_settings")?;
    super::preferences::apply_settings(&mut c.session, &settings, Some(selected));
    if c.session.model != selected || !worker.effort.is_empty() && c.session.effort != worker.effort
    {
        return Err(MISMATCH.into());
    }
    Ok(())
}

pub(super) fn open(
    mut session: Session,
    previous: Option<&str>,
    parent: Option<&str>,
) -> Result<Connection> {
    let mut cmd = stream_command(&session.root, session.subscription.is_none())?;
    let resume = !session.id.is_empty();
    let previous = if let Some(access) = session.assignment {
        let tools = match access {
            super::AssignmentAccess::Conclude => return Err(MISMATCH.into()),
            super::AssignmentAccess::Read => "Read,Glob,Grep",
            super::AssignmentAccess::Edit => "Read,Glob,Grep,Write,Edit",
            super::AssignmentAccess::Test => "Read,Glob,Grep,Bash",
            super::AssignmentAccess::EditAndTest => "Read,Glob,Grep,Write,Edit,Bash",
        };
        cmd.args(["--tools", tools]);
        if session.worker.run_without_approval_prompts {
            Some("bypassPermissions")
        } else {
            // Restricted mode confines file tools to this directory. Force it
            // again on resume, even if the last turn ran with bypass enabled.
            cmd.arg("--restricted");
            if access.tests() {
                cmd.args(["--settings", r#"{"permissions":{"ask":["Bash"]}}"#]);
            }
            Some("manual")
        }
    } else {
        // Only an interactive owner can opt into a later permission switch.
        cmd.arg("--allow-dangerously-skip-permissions");
        previous
    };
    if session.integrations {
        // Only the local user's explicit MCP configuration. Project files cannot
        // select a server process for the host.
        let home = crate::db::home()?;
        let config = home.join(".claude.json");
        if config.is_file() && !config.is_symlink() {
            cmd.arg("--mcp-config").arg(config);
        }
    } else {
        cmd.args(["--safe-mode", "--disable-slash-commands"]);
    }
    // Without an override --resume follows today's defaults and silently
    // loses a one-off mode chosen for the original conversation.
    let previous = previous.or(parent.map(|_| "default"));
    if let Some(previous) = previous {
        mode(previous)?;
        cmd.args(["--permission-mode", previous]);
    }
    if let Some(original) = parent {
        single_writer(original, &session.root)?;
        cmd.args(["--resume", original, "--fork-session"]);
    }
    if session.id.is_empty() {
        session.id = Uuid::new_v4().to_string();
        cmd.arg("--session-id");
    } else {
        cmd.arg("--resume");
    }
    let mut c = Connection {
        pipe: Pipe::start(cmd.arg(&session.id))?,
        session,
    };
    let init = control(&mut c, "initialize")?;
    c.session.models = super::preferences::stream_models(&init);
    c.session.model = "default".into();
    if c.session.integrations {
        c.session.catalog.initialize(&init["commands"]);
    }
    let current = init["current_permission_mode"].as_str().ok_or(MISMATCH)?;
    let label = mode(current)?;
    if init["pid"] != c.pipe.pid() || previous.is_some_and(|value| mode(value) != Ok(label)) {
        return Err(MISMATCH.into());
    }
    let account = &init["account"];
    c.session.permission_mode = label.into();
    c.session.account_mode = account_mode(account);
    if let Some(expected) = &c.session.subscription {
        if c.session.account_mode != "Subscription"
            || account["apiKeySource"]
                .as_str()
                .is_some_and(|source| !matches!(source, "none" | ""))
            || subscription(Some(account))? != *expected
        {
            return Err(MISMATCH.into());
        }
    }
    if c.session.account_mode == "Unknown" && account["tokenSource"] == "none" {
        return Err("Sign in to Claude before starting a canvas.".into());
    }
    c.session.policy = json!(current);
    c.session.auth = account["apiKeySource"].as_str().unwrap_or("none").into();
    only_writer(&c)?;
    if c.session.inbox_thread {
        worker_model(&mut c, resume)?;
    } else {
        super::preferences::read_settings(&mut c, true);
    }
    Ok(c)
}

pub(super) fn control(c: &mut Connection, action: &str) -> Result<Value> {
    request(c, json!({"subtype":action}))
}

pub(super) fn request(c: &mut Connection, request: Value) -> Result<Value> {
    let id = Uuid::new_v4().to_string();
    c.write(json!({"type":"control_request","request_id":id,"request":request}))?;
    let mut v =
        c.until(|_, v| v["type"] == "control_response" && v["response"]["request_id"] == id)?;
    if v["response"]["subtype"] != "success" {
        return Err(MISMATCH.into());
    }
    Ok(v["response"]["response"].take())
}

pub(super) fn send(
    c: &mut Connection,
    text: &str,
    id: &str,
    redirect: bool,
    images: &Images,
) -> Result<()> {
    let mut prompt = json!({
        "type":"user","uuid":id,"origin":{"kind":"human"},"session_id":c.session.id,
        "parent_tool_use_id":null,"message":{"role":"user","content":images.content(Protocol::Stream, text)}
    });
    if redirect {
        prompt["priority"] = json!("now");
    }
    c.write(prompt)
}

fn activity(tool: &Value) -> &'static str {
    match tool.as_str() {
        Some("Edit" | "Write" | "NotebookEdit") => "Editing a file",
        Some("Read") => "Reading a file",
        Some("Grep" | "Glob") => "Searching files",
        Some("Bash" | "PowerShell") => "Running a command",
        Some("WebSearch" | "WebFetch") => "Searching the web",
        Some("Agent") => "Running a task",
        _ => "Using a tool",
    }
}

pub(super) fn event(s: &mut Session, v: &Value) -> Result<Option<Value>> {
    if !v["session_id"].is_null() && v["session_id"] != s.id {
        return Err(MISMATCH.into());
    }
    if v["type"] == "stream_event" {
        s.tools
            .block(&v["event"]["content_block"], s.messages.len());
    } else if matches!(v["type"].as_str(), Some("user" | "assistant")) {
        for b in v["message"]["content"].as_array().into_iter().flatten() {
            s.tools.block(b, s.messages.len());
        }
    }
    match v["type"].as_str() {
        Some("system") => {
            s.resolve_model(&v["model"], None);
            if !v["permissionMode"].is_null() && v["permissionMode"] != s.policy {
                return Err(MISMATCH.into());
            }
            if v["subtype"] == "init"
                && (v["permissionMode"] != s.policy
                    || (!s.integrations && !v["mcp_servers"].as_array().is_some_and(Vec::is_empty))
                    || v["apiKeySource"].as_str().unwrap_or("none") != s.auth)
            {
                return Err(MISMATCH.into());
            }
        }
        // Changing the model emits a local command echo before the first
        // submitted prompt. It is not a delivery receipt or a worker reply.
        Some("user")
            if s.pending.is_none()
                && s.turn.is_none()
                && v["local_command_run"]["command"] == "model" => {}
        Some("user") if v["isReplay"] == true && v["session_id"] == s.id => {
            let id = v["uuid"].as_str().ok_or(MISMATCH)?;
            s.record_input(id, &v["message"]["content"])?;
            s.turn = Some(id.into());
        }
        Some("user") if v["tool_use_result"].is_object() && v["parent_tool_use_id"].is_null() => {
            let result = &v["tool_use_result"];
            s.note_file(&result["filePath"]);
            s.note_file(&result["file"]["filePath"]);
            s.activity = "";
        }
        Some("stream_event")
            if v["event"]["delta"]["type"] == "text_delta" && v["parent_tool_use_id"].is_null() =>
        {
            if let Some(text) = v["event"]["delta"]["text"].as_str() {
                s.activity = "";
                s.partial.push_str(text);
            }
        }
        Some("stream_event") if v["event"]["content_block"]["type"] == "tool_use" => {
            s.activity = activity(&v["event"]["content_block"]["name"]);
        }
        Some("assistant")
            if v["message"]["model"] != "<synthetic>" && v["parent_tool_use_id"].is_null() =>
        {
            for block in v["message"]["content"].as_array().into_iter().flatten() {
                match block["type"].as_str() {
                    Some("text") if !s.inbox_thread => {
                        s.assistant(block["text"].as_str().unwrap_or_default())
                    }
                    Some("tool_use") => s.activity = activity(&block["name"]),
                    _ => (),
                }
            }
        }
        Some("result") if !s.inbox_thread || v["parent_tool_use_id"].is_null() => {
            // Intermediate blocks can contain tool progress. Only the final
            // response is intended for the shared Inbox thread.
            let failed = v["is_error"] == true
                || s.inbox_thread && !v["subtype"].is_null() && v["subtype"] != "success";
            if s.inbox_thread && !failed {
                s.assistant(v["result"].as_str().unwrap_or_default());
            }
            s.complete(failed);
        }
        Some("control_request") => {
            s.activity = activity(&v["request"]["tool_name"]);
            return Ok(approvals::stream(s, &v["request_id"], &v["request"]));
        }
        Some("control_cancel_request") => s.withdraw(&v["request_id"]),
        _ => (),
    }
    Ok(None)
}

#[test]
fn paired_runner_requires_the_same_person_and_organization() {
    let mut status = json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty",
        "email":"member@example.invalid","orgUuid":"first"});
    let account = json!({"email":"member@example.invalid"});
    let identity = subscription_identity(&status, Some(&account)).unwrap();
    let mut current = status.clone();
    current["orgId"] = current["orgUuid"].take();
    assert_eq!(
        subscription_identity(&current, Some(&account)).unwrap(),
        identity
    );
    for field in ["orgUuid", "orgId"] {
        let mut changed = account.clone();
        changed[field] = json!("second");
        assert!(subscription_identity(&current, Some(&changed)).is_err());
    }
    current["orgUuid"] = json!("second");
    assert!(subscription_identity(&current, None).is_err());
    current["orgId"] = json!("");
    assert!(subscription_identity(&current, None).is_err());
    status["orgUuid"] = json!("second");
    assert_ne!(subscription_identity(&status, None).unwrap(), identity);
    status["orgUuid"] = json!("first");
    status["email"] = json!("other@example.invalid");
    assert_ne!(subscription_identity(&status, None).unwrap(), identity);
    assert!(subscription_identity(&status, Some(&account)).is_err());
    for method in ["api_key", "api_key_helper", "none"] {
        status["authMethod"] = json!(method);
        assert!(subscription_identity(&status, None).is_err());
    }
    status["authMethod"] = json!("claude.ai");
    status["orgUuid"] = Value::Null;
    assert!(subscription_identity(&status, None).is_err());
}
