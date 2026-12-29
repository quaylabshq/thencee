//! Only the installed CLI checks credentials. Neither its output nor the
//! provider's credentials are returned to the renderer or the service.
use super::*;
use crate::live_runtime;
use std::{
    process::{Command, Stdio},
    time::Duration,
};

pub(super) fn cloud_command(root: &std::path::Path) -> Result<Command> {
    let mut cmd = live_runtime::private_command("codex", root)?;
    cmd.env("CODEX_HOME", native::codex_home()?);
    Ok(cmd)
}

async fn output(mut cmd: Command) -> Option<Vec<u8>> {
    cmd.stdin(Stdio::null());
    let output = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::process::Command::from(cmd)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(if output.stdout.is_empty() {
        output.stderr
    } else {
        output.stdout
    })
}

pub(super) async fn account(provider: &str) -> Result<String> {
    let provider = provider.to_owned();
    tokio::task::spawn_blocking(move || live_runtime::subscription(&provider))
        .await
        .map_err(|_| PROVIDER_CHANGED)?
        .map_err(|_| PROVIDER_CHANGED.into())
}

async fn supports_cloud() -> Result<bool> {
    let root = db::home()?;
    for resume in [false, true] {
        let mut cmd = cloud_command(&root)?;
        cmd.arg("exec");
        if resume {
            cmd.arg("resume");
        }
        cmd.arg("--help");
        let Some(bytes) = output(cmd).await else {
            return Ok(false);
        };
        let help = String::from_utf8_lossy(&bytes);
        if !help.contains("--cloud")
            || !help.contains("--json")
            || !resume && !help.contains("--env ")
        {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) async fn check(input: &Value, expected: Option<&str>) -> Result<Value> {
    let provider = input["provider"].as_str().ok_or(INVALID)?;
    let kind = input["kind"].as_str().ok_or(INVALID)?;
    if !matches!(provider, "claude" | "codex") || !matches!(kind, "local" | "cloud") {
        return Err(INVALID.into());
    }
    let installed = native::binary(provider).is_ok();
    let current = account(provider).await.ok();
    if expected.is_some() && current.as_deref() != expected {
        return Err(PROVIDER_CHANGED.into());
    }
    let signed = current.is_some();
    let supported = installed
        && (kind == "local"
            || if provider == "claude" {
                routine::supports_cloud().await?
            } else {
                supports_cloud().await?
            });
    let operations = if !supported || !signed {
        json!([])
    } else if kind == "cloud" {
        json!(["investigate", "review"])
    } else {
        json!(["investigate", "implement", "test", "review", "correct"])
    };
    Ok(
        json!({"installed":installed,"signedIn":signed,"supported":supported,"operations":operations}),
    )
}
