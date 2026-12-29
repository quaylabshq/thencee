//! A wake is only a hint. The authenticated claim remains the source of
//! truth, including after reconnects and long periods of sleep.
use super::{sync, Scope, Uuid, WORKERS_PATH};
use serde_json::json;
use std::time::Duration;
use tokio::{sync::watch, time::timeout};

pub(super) fn listen(scope: &Scope, id: Uuid, key: Uuid, registry: bool) -> watch::Receiver<bool> {
    let (tx, rx) = watch::channel(false);
    let mut request = json!({"executorId":id,"deviceKey":key});
    if registry {
        request["agentVersion"] = json!(1);
    }
    let account = scope.account.clone();
    let origin = scope.origin.clone();
    tokio::spawn(async move {
        let mut delay = 1;
        loop {
            tokio::select! {
                _ = tx.closed() => return,
                result = stream(&account,&origin,&request,&tx) => {
                    if matches!(result, Err(401 | 403 | 404 | 410)) {
                        return;
                    }
                }
            }
            if tx.send_replace(false) {
                delay = 1;
            }
            tokio::select! {
                _ = tx.closed() => return,
                _ = tokio::time::sleep(Duration::from_secs(delay)) => (),
            }
            delay = (delay * 2).min(60);
        }
    });
    rx
}

async fn stream(
    account: &str,
    origin: &str,
    input: &serde_json::Value,
    tx: &watch::Sender<bool>,
) -> Result<(), u16> {
    let request = sync::request_at(account, origin, "POST", &format!("{WORKERS_PATH}/events"))
        .await
        .map_err(|e| if sync::signed_out(&e) { 401u16 } else { 0 })?;
    let mut response = timeout(
        Duration::from_secs(15),
        request
            .timeout(Duration::from_secs(3600))
            .json(input)
            .send(),
    )
    .await
    .map_err(|_| 0u16)?
    .map_err(|_| 0u16)?;
    if !response.status().is_success() {
        return Err(response.status().as_u16());
    }
    if !response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.starts_with("text/event-stream"))
    {
        return Err(0);
    }
    let mut line = Vec::new();
    while let Some(chunk) = timeout(Duration::from_secs(35), response.chunk())
        .await
        .map_err(|_| 0u16)?
        .map_err(|_| 0u16)?
    {
        for byte in chunk {
            if byte == b'\n' {
                if matches!(line.trim_ascii(), b"data: ready" | b"data: wake") {
                    tx.send_replace(true);
                }
                line.clear();
            } else if line.len() < 128 {
                line.push(byte);
            } else {
                return Err(0);
            }
        }
    }
    Ok(())
}
