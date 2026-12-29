//! A dedicated routine starts a cloud session. Only the scoped connector
//! receives the task and reports progress. A launch receipt proves neither.
use super::*;
use assignment::{status, Assignment};
use std::{process::Stdio, time::Duration};
use tokio::io::AsyncWriteExt;

const CHECK: &str =
    "Check the routine trigger, its dedicated connection and the cloud session before retrying.";
const STORAGE: &str = "Unlock the credential store to use this routine.";
const PREFIX: &str = "https://api.anthropic.com/v1/claude_code/routines/";

fn identifier(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|part| {
        !part.is_empty()
            && part.len() <= 200
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    })
}

pub(super) fn endpoint(id: &str) -> Result<String> {
    let raw = id
        .strip_prefix(PREFIX)
        .and_then(|s| s.strip_suffix("/fire"))
        .unwrap_or(id);
    if !identifier(raw, "trig_") {
        return Err("Use the routine API trigger URL.".into());
    }
    Ok(format!("{PREFIX}{raw}/fire"))
}

pub(super) async fn supports_cloud() -> Result<bool> {
    let supported = if let Ok(mut cli) = crate::live_runtime::stream_command(&db::home()?) {
        cli.arg("--help").stdin(Stdio::null());
        tokio::time::timeout(
            Duration::from_secs(10),
            tokio::process::Command::from(cli)
                .kill_on_drop(true)
                .output(),
        )
        .await
        .is_ok_and(|out| {
            out.is_ok_and(|r| {
                r.status.success()
                    && probe::has_flag(&String::from_utf8_lossy(&r.stdout), "--cloud")
            })
        })
    } else {
        false
    };
    Ok(supported)
}

fn valid_trigger(token: &str) -> bool {
    token.starts_with("sk-ant-oat01-")
        && (20..=2048).contains(&token.len())
        && token.bytes().all(|c| c.is_ascii_graphic())
}

pub(super) async fn configure(profile: &str, environment: Uuid, input: &Value) -> Result<()> {
    let url = endpoint(input["cloudEnvironment"].as_str().ok_or(CHECK)?)?;
    let token = input["routineKey"].as_str().unwrap_or_default().to_owned();
    if input["confirmed"] != true || !valid_trigger(&token) {
        return Err("Use the dedicated routine trigger token.".into());
    }
    let profile = profile.to_owned();
    tokio::task::spawn_blocking(move || {
        crate::auth::routine_credential(&profile, environment)?
            .set_password(&json!([url, token]).to_string())
            .map_err(|_| STORAGE.to_owned())
    })
    .await
    .map_err(|_| STORAGE)?
}

pub(super) fn forget(profile: &str, environment: Uuid) -> Result<()> {
    match crate::auth::routine_credential(profile, environment)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        _ => Err(STORAGE.into()),
    }
}

fn session(body: &Value) -> Result<String> {
    let id = body["claude_code_session_id"].as_str().ok_or(CHECK)?;
    if body["type"] != "routine_fire"
        || !identifier(id, "session_")
        || body["claude_code_session_url"] != format!("https://claude.ai/code/{id}")
    {
        return Err(CHECK.into());
    }
    Ok(id.to_owned())
}

async fn credential(profile: &str, env: &Environment) -> Result<(String, String)> {
    let url = endpoint(env.cloud_environment.as_deref().ok_or(CHECK)?)?;
    let id = env.id;
    let profile = profile.to_owned();
    let (saved, token) = tokio::task::spawn_blocking(move || {
        let secret = crate::auth::routine_credential(&profile, id)?
            .get_password()
            .map_err(|_| STORAGE)?;
        serde_json::from_str::<(String, String)>(&secret).map_err(|_| STORAGE.to_owned())
    })
    .await
    .map_err(|_| STORAGE)??;
    if saved != url || !valid_trigger(&token) {
        return Err(CHECK.into());
    }
    Ok((url, token))
}

pub(super) async fn configured(profile: &str, env: &Environment) -> Result<()> {
    if env.kind == "cloud" && env.provider == "claude" {
        credential(profile, env).await?;
    }
    Ok(())
}

async fn start(grant: &Grant, message: &str) -> Result<String> {
    let env = grant.environment.as_ref().ok_or(STALE)?;
    let (url, token) = credential(&grant.profile, env).await?;
    // This POST has no idempotency key. Do not replay even on a protocol error.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| CHECK)?;
    let mut response = client
        .post(url)
        .bearer_auth(token)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({"text":message}))
        .send()
        .await
        .map_err(|_| CHECK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(CHECK.into());
    }
    let mut data = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|_| CHECK)? {
        if data.len() + bytes.len() > 16384 {
            return Err(CHECK.into());
        }
        data.extend_from_slice(&bytes);
    }
    session(&serde_json::from_slice(&data).map_err(|_| CHECK)?)
}

async fn resume(id: &str, message: &str) -> Result<String> {
    if !identifier(id, "session_") {
        return Err(STALE.into());
    }
    let mut cmd = crate::live_runtime::stream_command(&db::home()?)?;
    cmd.args([
        "-p",
        "--cloud",
        id,
        "--output-format",
        "json",
        "--setting-sources",
        "user",
    ])
    .stdin(Stdio::piped());
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| CHECK)?;
    child
        .stdin
        .take()
        .ok_or(CHECK)?
        .write_all(message.as_bytes())
        .await
        .map_err(|_| CHECK)?;
    let output = child.wait_with_output().await.map_err(|_| CHECK)?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| CHECK)?;
    if !output.status.success() || result["ok"] != true || result["session_id"] != id {
        return Err(CHECK.into());
    }
    Ok(id.to_owned())
}

pub(super) async fn dispatch(
    scope: &Scope,
    grant: &mut Grant,
    key: Uuid,
    work: &mut Assignment,
    _prompt: &str,
    worker: &Worker,
    _before: String,
) -> Result<()> {
    // Only an opaque reference travels through the trigger or CLI. No private
    // brief, repository content or local state is sent on an uncertain launch.
    let message=format!("Call get_assigned_work with attemptId {}. If starting, retry the read briefly. Check the exact Git revision. Only read. Report progress, questions and final evidence via report_assigned_work. Stop on stale or after a decision request.",work.attempt_id);
    if *worker.stop.borrow() {
        return Err(STALE.into());
    }
    grant.checkout(scope)?;
    let delivery = async {
        if let Some(id) = work.session_id.as_deref() {
            resume(id, &message).await
        } else {
            start(grant, &message).await
        }
    };
    let Ok(Ok(id)) = tokio::time::timeout(Duration::from_secs(45), delivery).await else {
        return grant.save(
            scope,
            work.report(work.session_id.as_deref(), status("blocked", CHECK)),
        );
    };
    work.bind(grant, scope, &id)?;
    if work.session_id.is_none() && !grant.renew(scope, key, work, Some(&id)).await? {
        return Ok(());
    }
    // The connector now owns the existing lease, including heartbeats.
    grant.save(scope, Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_routine_endpoints_and_exact_session_receipts() {
        let url = format!("{PREFIX}trig_123/fire");
        assert_eq!(endpoint("trig_123").unwrap(), url);
        assert_eq!(endpoint(&url).unwrap(), url);
        for value in [
            "trig_",
            "trig_x/../y",
            "https://example.org/trig_x/fire",
            "trig_1?x",
        ] {
            assert!(endpoint(value).is_err());
        }
        let mut body = json!({"type":"routine_fire","claude_code_session_id":"session_123","claude_code_session_url":"https://claude.ai/code/session_123"});
        assert_eq!(session(&body).unwrap(), "session_123");
        body["claude_code_session_id"] = json!("session_other");
        assert!(session(&body).is_err());
        assert!(session(&json!({"ok":true})).is_err());
    }
}
