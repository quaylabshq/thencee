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

pub(super) fn has_flag(help: &str, flag: &str) -> bool {
    help.split_ascii_whitespace()
        .any(|item| item.trim_end_matches(',') == flag)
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
        if !has_flag(&help, "--cloud")
            || !has_flag(&help, "--json")
            || !resume && !has_flag(&help, "--env")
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
    let launch = match (kind, provider) {
        ("cloud", "claude") => "routine",
        ("cloud", _) => "cloud",
        _ => "local",
    };
    let mut result = json!({
        "installed":installed,"signedIn":signed,"supported":supported,"operations":operations,
        "runner":"thisDevice","requiresDevice":true,"launch":launch,
        "resumeSupported":supported,"readOnly":kind == "cloud"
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

#[test]
fn unsupported_cli_options_cannot_confirm_cloud_support() {
    assert!(has_flag("  --cloud <ID>  pick a session", "--cloud"));
    assert!(!has_flag("--cloud-mode", "--cloud"));
    assert!(!has_flag("--json-schema", "--json"));
    assert!(!has_flag("--environment", "--env"));
}
