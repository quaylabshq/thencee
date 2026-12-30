//! Only the installed CLI checks credentials. Neither its output nor the
//! provider's credentials are returned to the renderer or the service.
use super::*;
use crate::live_runtime;
use std::{
    process::{Command, Stdio},
    time::Duration,
};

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

fn version_number(raw: &[u8]) -> Option<&str> {
    // Allow only the version, never arbitrary CLI output or account details.
    std::str::from_utf8(raw)
        .ok()?
        .split_ascii_whitespace()
        .take(2)
        .find(|word| {
            word.len() <= 32
                && word.split('.').count() == 3
                && word
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit()))
        })
}

async fn version(provider: &str) -> Option<String> {
    let mut cmd = live_runtime::private_command(provider, &db::home().ok()?).ok()?;
    cmd.arg("--version");
    version_number(&output(cmd).await?).map(str::to_owned)
}

pub(super) async fn check(input: &Value, expected: Option<&str>) -> Result<Value> {
    let provider = input["provider"].as_str().ok_or(INVALID)?;
    let kind = input["kind"].as_str().ok_or(INVALID)?;
    if !matches!(provider, "claude" | "codex") || kind != "local" {
        return Err(INVALID.into());
    }
    let installed = native::binary(provider).is_ok();
    let cli_version = if installed {
        version(provider).await
    } else {
        None
    };
    let current = account(provider).await.ok();
    if expected.is_some() && current.as_deref() != expected {
        return Err(PROVIDER_CHANGED.into());
    }
    let signed = current.is_some();
    let supported = installed;
    let operations = if !supported || !signed {
        json!([])
    } else {
        json!(["investigate", "implement", "test", "review", "correct"])
    };
    let mut result = json!({
        "installed":installed,"signedIn":signed,"supported":supported,"operations":operations,
        "runner":"thisDevice","requiresDevice":true,"launch":"local",
        "resumeSupported":supported,"readOnly":false
    });
    if let Some(version) = cli_version {
        result["cliVersion"] = json!(version);
    }
    Ok(result)
}

#[test]
fn only_a_numeric_cli_version_can_reach_the_renderer() {
    assert_eq!(version_number(b"codex-cli 0.178.0\n"), Some("0.178.0"));
    assert_eq!(version_number(b"2.1.358 (Claude Code)"), Some("2.1.358"));
    assert_eq!(version_number(b"tool version unknown"), None);
    assert_eq!(version_number(b"tool 1.2.3-untrusted"), None);
}

#[tokio::test]
async fn cloud_setup_never_uses_local_credentials() {
    for provider in ["codex", "claude"] {
        assert!(check(&json!({"provider":provider,"kind":"cloud"}), None)
            .await
            .is_err());
    }
}
