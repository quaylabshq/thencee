pub(crate) mod executor;

use crate::{
    db::{self, Result},
    sync,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

const PATH: &str = "/v2/inbox";
const WORKERS_PATH: &str = "/v2/inbox-workers";
const DETAILS_QUERY: &str = "details=1&threads=1&agent=1&agentIdentity=1&images=1";
const ASSIGNMENT_DETAILS_QUERY: &str =
    "details=1&threads=1&agent=1&agentIdentity=1&agentAssignment=1&images=1";
const REPLY_QUERY: &str = "agent=1&agentIdentity=1&images=1";
const AGENT_HEADER: &str = "X-Orka-Inbox-Agent";
const SCOPE_CHANGED: &str = "Account or service changed. Reopen Inbox.";
pub(crate) const IMAGE_LIMIT: usize = 768 * 1024;
pub(crate) const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

fn check_context(account_id: &str, service_origin: &str) -> Result<()> {
    let db = db::open()?;
    let user = db::get(&db, "user")?;
    let config = db::get(&db, "config")?;
    if account_id.is_empty()
        || service_origin.is_empty()
        || user.as_str() != Some(account_id)
        || config["apiUrl"].as_str() != Some(service_origin)
    {
        return Err(SCOPE_CHANGED.into());
    }
    Ok(())
}

fn message_id(input: &Value, key: &str) -> Result<Uuid> {
    input[key]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| "Choose a message".into())
}

fn list_path(path: &str, query: Option<&str>, input: &Value, filters: &[&str]) -> Result<String> {
    // Build only the query with the URL encoder; the service is selected by check_context.
    let mut url = reqwest::Url::parse("http://localhost").expect("static inbox URL");
    url.set_query(query);
    for &key in filters {
        if let Some(value) = input[key].as_str() {
            if value.len() > 1024 {
                return Err("Invalid inbox filter".into());
            }
            url.query_pairs_mut().append_pair(key, value);
        }
    }
    Ok(match url.query() {
        Some(query) => format!("{path}?{query}"),
        None => path.into(),
    })
}

pub(crate) enum InboxClient<'a> {
    Desktop,
    Connector(Option<&'a str>),
}

impl InboxClient<'_> {
    fn agent_header(&self, action: &str) -> Option<(&'static str, &str)> {
        match (self, action) {
            // A reply without attribution can wake a coordinator as a human reply.
            (Self::Connector(source), "reply") => Some((AGENT_HEADER, source.unwrap_or("agent"))),
            (Self::Connector(Some(source)), "send") => Some((AGENT_HEADER, source)),
            _ => None,
        }
    }

    fn allows_workers(&self, experimental: Option<&str>, origin: &str, release: bool) -> bool {
        // The service authorizes each request. A packaged app can ask Cloud
        // for availability without making the user set a launch variable.
        matches!(self, Self::Desktop)
            && match experimental {
                Some(value) => value == "true",
                None => release && db::is_managed_origin(origin),
            }
    }

    fn details_query(&self, action: &str, input: &Value) -> String {
        // Assignment-aware writes can manage another connection's assignment on behalf
        // of the account. For the local connector, opt in only to creating assignments.
        let query = match action {
            "reply" | "replies" => REPLY_QUERY,
            "list" | "read" => ASSIGNMENT_DETAILS_QUERY,
            "update" if matches!(self, Self::Desktop) || input["action"] == "assign" => {
                ASSIGNMENT_DETAILS_QUERY
            }
            _ => DETAILS_QUERY,
        };
        // The local connector advertises a closed output schema.
        match self {
            Self::Desktop => format!("{query}&agentName=1"),
            Self::Connector(_) => query.to_owned(),
        }
    }
}

// Only the signed-in desktop can work with private steps. Connection setup,
// credentials and tests stay on the authenticated Dashboard.
fn work_action(input: &Value) -> Result<Value> {
    let mut body = json!({
        "action": input["action"],
        "messageId": message_id(input, "messageId")?,
        "requestId": message_id(input, "requestId")?,
    });
    let general_work = input.get("generalWorkVersion").is_some();
    if general_work
        && (input["generalWorkVersion"] != 2
            || input["action"] != "start"
            || !matches!(input["routing"].as_str(), Some("local" | "coordinated"))
            || input["orchestrationVersion"] != 1
            || message_id(&body, "messageId")?.is_nil()
            || message_id(&body, "requestId")?.is_nil()
            || message_id(input, "workerId")?.is_nil()
            || [
                "operation",
                "executorIds",
                "ownerReview",
                "checklist",
                "target",
                "revision",
                "deliverable",
                "limits",
                "hold",
            ]
            .iter()
            .any(|key| input.get(key).is_some()))
    {
        return Err("400: General work requires one agent and instructions".into());
    }
    let review = input["action"] == "reviewWork";
    let owner = input.get("ownerReview").is_some();
    if !review && (input.get("reviewId").is_some() || input.get("verdict").is_some()) {
        return Err("400: Review decisions require a current review".into());
    }
    if review || owner {
        if input["agentVersion"] != 1
            || message_id(&body, "messageId")?.is_nil()
            || message_id(&body, "requestId")?.is_nil()
        {
            return Err("400: Invalid owner review request".into());
        }
        body["agentVersion"] = json!(1);
    }
    if owner
        && (input["ownerReview"] != true
            || input["action"] != "start"
            || input["routing"] != "coordinated"
            || input["operation"] != "implement")
    {
        return Err("400: Owner review requires a coordinated implementation".into());
    }
    match input["action"].as_str() {
        Some("start") => {
            body["workerId"] = json!(message_id(input, "workerId")?);
            body["expectedRevision"] = input["expectedRevision"].clone();
            body["goal"] = input["goal"].clone();
            if general_work {
                body["routing"] = input["routing"].clone();
                body["orchestrationVersion"] = json!(1);
                body["generalWorkVersion"] = json!(2);
            } else if !input["routing"].is_null() && input["routing"] != "direct" {
                if input["orchestrationVersion"] != 1
                    || !matches!(input["routing"].as_str(), Some("local" | "coordinated"))
                {
                    return Err("400: Invalid routing".into());
                }
                let ids = input["executorIds"]
                    .as_array()
                    .filter(|ids| !ids.is_empty())
                    .ok_or("400: Choose executors")?
                    .iter()
                    .map(|id| {
                        id.as_str()
                            .and_then(|id| Uuid::parse_str(id).ok())
                            .filter(|id| !id.is_nil())
                            .ok_or("400: Choose executors")
                    })
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                if let Some(operation) = input["operation"].as_str() {
                    if !matches!(
                        operation,
                        "investigate" | "implement" | "test" | "review" | "correct" | "task"
                    ) {
                        return Err("400: Invalid operation".into());
                    }
                    if operation == "task"
                        && (input["routing"] != "local" || input["agentVersion"] != 1)
                    {
                        return Err("400: General work requires an approved local agent".into());
                    }
                    body["operation"] = json!(operation);
                }
                if owner {
                    let coordinator = message_id(&body, "workerId")?;
                    if coordinator.is_nil() || ids.len() != 1 || ids[0] == coordinator {
                        return Err("400: Choose one implementation executor".into());
                    }
                    body["ownerReview"] = json!(true);
                }
                body["routing"] = input["routing"].clone();
                body["executorIds"] = json!(ids);
                body["orchestrationVersion"] = json!(1);
            }
        }
        Some("reviewWork") => {
            let work = message_id(input, "workId")?;
            let id = message_id(input, "reviewId")?;
            let detail = match input.get("detail") {
                Some(value) => value.as_str().ok_or("400: Invalid review detail")?,
                None => "",
            };
            if work.is_nil()
                || id.is_nil()
                || !input["version"].as_i64().is_some_and(|v| v > 0)
                || !matches!(input["verdict"].as_str(), Some("approved" | "changes"))
                || (input["verdict"] == "changes" || !detail.is_empty()) && detail.trim().is_empty()
                || detail.chars().count() > 2000
                || detail.contains('\0')
                || input.get("answer").is_some()
                || input.get("supersedes").is_some()
            {
                return Err(
                    "400: Approve this review or describe the changes in up to 2000 characters"
                        .into(),
                );
            }
            body["workId"] = json!(work);
            body["reviewId"] = json!(id);
            body["version"] = input["version"].clone();
            body["verdict"] = input["verdict"].clone();
            if input.get("detail").is_some() {
                body["detail"] = json!(detail);
            }
        }
        Some("resumeWorker") => {
            let assignment = message_id(input, "assignmentId")?;
            let work = message_id(input, "workId")?;
            if input["agentVersion"] != 1
                || assignment.is_nil()
                || work.is_nil()
                || message_id(&body, "messageId")?.is_nil()
                || message_id(&body, "requestId")?.is_nil()
                || !input["version"].as_i64().is_some_and(|v| v > 0)
            {
                return Err("400: Choose a current worker session".into());
            }
            body["assignmentId"] = json!(assignment);
            body["workId"] = json!(work);
            body["version"] = input["version"].clone();
            body["agentVersion"] = json!(1);
        }
        Some("answer" | "edit" | "cancel" | "retry") => {
            body["workId"] = json!(message_id(input, "workId")?);
            body["version"] = input["version"].clone();
            if input["action"] == "edit" {
                if let Some(note) = input["note"].as_str() {
                    body["note"] = json!(note);
                }
                if input.get("linkMessageId").is_some() {
                    body["linkMessageId"] = json!(message_id(input, "linkMessageId")?);
                }
                if let Some(step) = input["verifyStep"].as_str() {
                    body["verifyStep"] = json!(step);
                }
            }
            if input["action"] == "answer" || input["action"] == "edit" {
                if let Some(hold) = input["hold"].as_str() {
                    body["hold"] = json!(hold);
                }
                if let Some(answer) = input["answer"].as_str() {
                    body["answer"] = json!(answer);
                    if let Some(detail) = input["detail"].as_str() {
                        body["detail"] = json!(detail);
                    }
                    if input.get("supersedes").is_some() {
                        body["supersedes"] = json!(message_id(input, "supersedes")?);
                    }
                }
            }
        }
        _ => return Err("Unknown Inbox work action".into()),
    }
    if input["action"] == "start" || input["action"] == "edit" {
        for key in ["target", "revision", "deliverable", "limits", "hold"] {
            if let Some(value) = input[key].as_str() {
                body[key] = json!(value);
            }
        }
        if let Some(steps) = input.get("checklist") {
            if !steps.as_array().is_some_and(|steps| {
                (1..=24).contains(&steps.len()) && steps.iter().all(Value::is_string)
            }) {
                return Err("400: Invalid checklist".into());
            }
            body["checklist"] = steps.clone();
        }
    }
    Ok(body)
}

fn owner_review_supported(info: &Value) -> bool {
    info["experimental"] == true
        && info["orchestrationVersion"] == 1
        && info["agentVersion"] == 1
        && info["ownerReviewVersion"] == 1
}

pub(crate) async fn run(
    action: &str,
    account_id: &str,
    service_origin: &str,
    input: &Value,
    client: InboxClient<'_>,
) -> Result<Value> {
    let local = matches!(
        action,
        "agents"
            | "agent"
            | "probeAgent"
            | "previewCoordinator"
            | "localExecutors"
            | "enableExecutor"
            | "disableExecutor"
            | "executorApproval"
            | "executorSession"
    );
    if (matches!(action, "workers" | "work") || local)
        && !client.allows_workers(
            std::env::var("THENCEE_EXPERIMENTAL").ok().as_deref(),
            service_origin,
            !cfg!(debug_assertions),
        )
    {
        return Err("404: Inbox workers unavailable".into());
    }
    check_context(account_id, service_origin)?;
    if local {
        let result = executor::command(action, account_id, service_origin, input).await;
        check_context(account_id, service_origin)?;
        return result;
    }
    if action == "image" {
        let path = format!(
            "{PATH}/{}/images/{}",
            message_id(input, "messageId")?,
            message_id(input, "imageId")?,
        );
        let result = read_image(account_id, service_origin, &path).await;
        check_context(account_id, service_origin)?;
        return result.map(|image| json!(image));
    }
    let details_query = client.details_query(action, input);
    let (method, path, body) = match action {
        "workers" => {
            let mut path = WORKERS_PATH.to_owned();
            if input.get("messageId").is_some() {
                path.push_str(&format!("?messageId={}", message_id(input, "messageId")?));
            }
            ("GET", path, None)
        }
        "work" => {
            let mut body = work_action(input)?;
            if body["ownerReview"] == true || body["action"] == "reviewWork" {
                // A stale renderer must never silently fall back to a different review policy.
                executor::check_origin(account_id, service_origin)?;
                let id = message_id(&body, "messageId")?;
                let state = sync::api_at(
                    account_id,
                    service_origin,
                    "GET",
                    &format!("{WORKERS_PATH}?messageId={id}&agentVersion=1"),
                    None,
                )
                .await?;
                check_context(account_id, service_origin)?;
                if !owner_review_supported(&state) {
                    return Err("404: Owner review unavailable".into());
                }
            } else if body["generalWorkVersion"] == 2 {
                executor::check_general_work(account_id, service_origin).await?;
                if input["agentVersion"] == 1 {
                    body["agentVersion"] = json!(1);
                }
            } else if input["agentVersion"] == 1 {
                executor::check_registry(account_id, service_origin).await?;
                body["agentVersion"] = json!(1);
            } else if body["orchestrationVersion"] == 1 {
                executor::check_support(account_id, service_origin).await?;
            }
            ("POST", WORKERS_PATH.into(), Some(body))
        }
        "list" => (
            "GET",
            list_path(PATH, Some(&details_query), input, &["status", "cursor"])?,
            None,
        ),
        "read" => (
            "GET",
            format!("{PATH}/{}?{details_query}", message_id(input, "id")?),
            None,
        ),
        "send" => (
            "POST",
            format!("{PATH}?{details_query}"),
            Some(input.clone()),
        ),
        "update" => {
            let mut body =
                json!({"action":input["action"],"expectedRevision":input["expectedRevision"]});
            if input["action"] == "assign" {
                body["agentConnectionId"] =
                    json!(message_id(input, "agentConnectionId")?.to_string());
            }
            (
                "POST",
                format!("{PATH}/{}?{details_query}", message_id(input, "id")?),
                Some(body),
            )
        }
        "replies" => (
            "GET",
            list_path(
                &format!("{PATH}/{}/replies", message_id(input, "messageId")?),
                Some(&details_query),
                input,
                &["cursor"],
            )?,
            None,
        ),
        "reply" => {
            let mut body = json!({"id":input["id"],"body":input["body"]});
            if let Some(images) = input.get("images") {
                body["images"] = images.clone();
            }
            (
                "POST",
                format!(
                    "{PATH}/{}/replies?{details_query}",
                    message_id(input, "messageId")?
                ),
                Some(body),
            )
        }
        _ => return Err("Unknown inbox action".into()),
    };
    let response = sync::api_at_with_header(
        account_id,
        service_origin,
        method,
        &path,
        body.as_ref(),
        client.agent_header(action),
    )
    .await;
    check_context(account_id, service_origin)?;
    let mut data = response?;
    if action == "workers"
        && input["agentVersion"] == 1
        && data["experimental"] == true
        && data["agentVersion"] == 1
        && data["orchestrationVersion"] == 1
    {
        executor::check_origin(account_id, service_origin)?;
        let separator = if path.contains('?') { '&' } else { '?' };
        data = sync::api_at(
            account_id,
            service_origin,
            "GET",
            &format!("{path}{separator}agentVersion=1"),
            None,
        )
        .await?;
        check_context(account_id, service_origin)?;
    }
    if action == "workers" {
        let valid_page = data["manageUrl"]
            .as_str()
            .and_then(|url| db::validate_url(url).ok())
            .is_some_and(|url| url.path() == "/connections");
        if data["experimental"] != true || !valid_page || !data["workers"].is_array() {
            return Err("404: Inbox workers unavailable".into());
        }
    }
    Ok(data)
}

async fn read_image(account_id: &str, service_origin: &str, path: &str) -> Result<String> {
    let mut response = sync::request_at(account_id, service_origin, "GET", path)
        .await?
        .send()
        .await
        .map_err(|_| "Could not load inbox image")?;
    if !response.status().is_success() {
        return Err(format!(
            "{}: Inbox image unavailable",
            response.status().as_u16()
        ));
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| IMAGE_TYPES.into_iter().find(|mime| *mime == value))
        .ok_or("Unsupported inbox image")?;
    if response
        .content_length()
        .is_some_and(|n| n > IMAGE_LIMIT as u64)
    {
        return Err("Inbox image is too large".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not load inbox image")?
    {
        if bytes.len() + chunk.len() > IMAGE_LIMIT {
            return Err("Inbox image is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("Inbox image is empty".into());
    }
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[derive(Serialize)]
pub struct InboxError {
    code: &'static str,
}

fn error_code(action: &str, error: &str) -> &'static str {
    match (action, error.split_once(": ").map(|(code, _)| code)) {
        ("list", Some("404")) => "unsupported",
        (_, Some("401" | "403" | "404")) => "unavailable",
        ("work", Some("409"))
            if matches!(
                error,
                "409: This session cannot be continued"
                    | "409: Check the last session and start a fresh request"
            ) =>
        {
            "recovery_unavailable"
        }
        (_, Some("409")) => "conflict",
        ("send" | "reply", Some("413")) => "images_too_large",
        ("work" | "agent" | "probeAgent" | "previewCoordinator" | "enableExecutor" | "executorApproval", Some("400")) => "invalid_submission",
        _ => match error {
            executor::PROVIDER_CHANGED => "provider_changed",
            SCOPE_CHANGED
            | "Sync authentication: Account or service changed; sync will restart with its own cache"
            | "Sync authentication: Account changed during refresh" => "scope_changed",
            "Sync authentication: Sign in required"
            | "Sync authentication: Session is invalid"
            | "Sync authentication: Missing sign-in session" => "unavailable",
            _ => "request_failed",
        },
    }
}

#[tauri::command]
pub async fn inbox_command(
    action: String,
    account_id: String,
    service_origin: String,
    input: Value,
) -> std::result::Result<Value, InboxError> {
    run(
        &action,
        &account_id,
        &service_origin,
        &input,
        InboxClient::Desktop,
    )
    .await
    .map_err(|error| InboxError {
        code: match (action.as_str(), input.get("images"), error.split_once(": ")) {
            ("send" | "reply", Some(_), Some(("400", _))) => "invalid_submission",
            _ => error_code(&action, &error),
        },
    })
}

#[cfg(test)]
#[test]
fn only_packaged_desktop_checks_cloud_for_workers_by_default() {
    let cloud = "https://api.thencee.com";
    let other = "https://api.thencee.com.example.test";
    let desktop = InboxClient::Desktop;
    assert!(desktop.allows_workers(None, cloud, true));
    assert!(desktop.allows_workers(None, "https://api.tryorka.ai", true));
    assert!(!desktop.allows_workers(None, other, true));
    assert!(!desktop.allows_workers(None, cloud, false));
    assert!(desktop.allows_workers(Some("true"), other, false));
    for value in ["", "1", "TRUE", "false"] {
        assert!(!desktop.allows_workers(Some(value), cloud, true));
    }
    for value in [None, Some("true")] {
        assert!(!InboxClient::Connector(None).allows_workers(value, cloud, true));
    }
    assert_eq!(error_code("workers", "404: Not found"), "unavailable");
}

#[cfg(test)]
#[test]
fn private_work_passes_only_owner_fields_and_checks_links() {
    let mut input = json!({
        "messageId": Uuid::new_v4(), "requestId": Uuid::new_v4(), "action": "edit",
        "workId": Uuid::new_v4(), "version": 4, "target": "review", "revision": "abc",
        "deliverable": "report", "limits": "inspect only", "hold": "", "note": "private",
        "checklist": ["Review", "Report"], "verifyStep": "review",
        "answer": "yes", "detail": "first step only", "supersedes": Uuid::new_v4(),
        "linkMessageId": Uuid::new_v4()
    });
    let expected = input.clone();
    input["steps"] = json!([{"verified":true}]);
    input["key"] = json!("unrelated");
    assert_eq!(work_action(&input).unwrap(), expected);
    input["linkMessageId"] = json!("invalid");
    assert!(work_action(&input).is_err());
    input["action"] = json!("answer");
    let answer = work_action(&input).unwrap();
    assert_eq!(answer["supersedes"], input["supersedes"]);
    assert_eq!(answer["detail"], input["detail"]);
    assert!(answer.get("checklist").is_none());
    input["action"] = json!("start");
    input["workerId"] = json!(Uuid::new_v4());
    assert_eq!(
        work_action(&input).unwrap()["checklist"],
        input["checklist"]
    );
    input["checklist"] = json!([{"verified":true}]);
    assert!(work_action(&input).is_err());
}

#[cfg(test)]
#[test]
fn continuing_work_requires_a_current_assignment_and_keeps_its_identity() {
    let input = json!({
        "action": "resumeWorker", "agentVersion": 1, "version": 3,
        "messageId": Uuid::new_v4(), "requestId": Uuid::new_v4(),
        "workId": Uuid::new_v4(), "assignmentId": Uuid::new_v4()
    });
    assert_eq!(work_action(&input).unwrap(), input);
    for key in ["assignmentId", "workId", "agentVersion", "version"] {
        let mut invalid = input.clone();
        invalid[key] = Value::Null;
        assert!(work_action(&invalid).is_err());
    }
    assert_eq!(
        error_code("work", "409: This session cannot be continued"),
        "recovery_unavailable"
    );
    assert_eq!(
        error_code("work", "409: Refresh the current request"),
        "conflict"
    );
    let mut extra = input.clone();
    extra["answer"] = json!("Do something else");
    extra["sessionId"] = json!("another-session");
    assert_eq!(work_action(&extra).unwrap(), input);
}

#[test]
fn private_work_only_accepts_message_actions() {
    let mut input = json!({
        "messageId": Uuid::new_v4(), "requestId": Uuid::new_v4(),
        "workId": Uuid::new_v4(), "version": 1, "answer": "yes",
        "action": "answer"
    });
    assert_eq!(work_action(&input).unwrap(), input);
    input["action"] = json!("start");
    input["workerId"] = json!(Uuid::new_v4());
    input["expectedRevision"] = json!(2);
    input["goal"] = json!("Check the issue");
    let start = work_action(&input).unwrap();
    assert_eq!(start["goal"], input["goal"]);
    assert!(start.get("answer").is_none());
    for action in ["cancel", "retry"] {
        input["action"] = json!(action);
        assert_eq!(work_action(&input).unwrap()["version"], 1);
    }
    for action in ["test", "create", "pause", "remove"] {
        input["action"] = json!(action);
        assert!(work_action(&input).is_err());
    }
}

#[cfg(test)]
#[test]
fn versioned_general_work_start_has_only_agent_and_instructions() {
    let mut start = json!({"action":"start","requestId":Uuid::new_v4(),"messageId":Uuid::new_v4(),
        "workerId":Uuid::new_v4(),"expectedRevision":2,"goal":"Review, change and test this",
        "routing":"coordinated","orchestrationVersion":1,"generalWorkVersion":2});
    assert_eq!(work_action(&start).unwrap(), start);
    start["routing"] = json!("local");
    assert_eq!(work_action(&start).unwrap(), start);
    for (field, value) in [
        ("workerId", json!(Uuid::nil())),
        ("routing", json!("direct")),
        ("orchestrationVersion", json!(2)),
        ("generalWorkVersion", json!(1)),
        ("operation", json!("test")),
        ("executorIds", json!([])),
        ("ownerReview", json!(true)),
        ("checklist", json!(["test"])),
        ("target", json!("project")),
        ("limits", json!("only test")),
    ] {
        let mut invalid = start.clone();
        invalid[field] = value;
        assert!(work_action(&invalid).is_err(), "{field}");
    }
    let mut forged = start.clone();
    forged["deviceKey"] = json!("unused");
    assert_eq!(work_action(&forged).unwrap(), start);
}

#[cfg(test)]
#[test]
fn only_a_versioned_coordinated_implementation_can_choose_owner_review() {
    let mut start = json!({"action":"start","requestId":Uuid::new_v4(),"messageId":Uuid::new_v4(),
        "workerId":Uuid::new_v4(),"expectedRevision":2,"goal":"Implement","ownerReview":true,
        "routing":"coordinated","operation":"implement","agentVersion":1,
        "orchestrationVersion":1,"executorIds":[Uuid::new_v4()]});
    let mut forged = start.clone();
    forged["deviceKey"] = json!("unused");
    assert_eq!(work_action(&forged).unwrap(), start);
    for (field, value) in [
        ("action", json!("edit")),
        ("routing", json!("direct")),
        ("routing", json!("local")),
        ("ownerReview", json!("true")),
        ("agentVersion", Value::Null),
        ("orchestrationVersion", json!(2)),
        ("operation", json!("test")),
        ("executorIds", json!([])),
        ("executorIds", json!([start["workerId"]])),
        ("executorIds", json!([Uuid::new_v4(), Uuid::new_v4()])),
        ("reviewId", json!(Uuid::new_v4())),
        ("verdict", json!("approved")),
    ] {
        let mut invalid = start.clone();
        invalid[field] = value;
        assert!(work_action(&invalid).is_err(), "{field}");
    }
    start.as_object_mut().unwrap().remove("ownerReview");
    start["executorIds"] = json!([Uuid::new_v4(), Uuid::new_v4()]);
    assert!(work_action(&start).unwrap().get("ownerReview").is_none());
    let capabilities = json!({"experimental":true,"agentVersion":1,"orchestrationVersion":1,"ownerReviewVersion":1});
    assert!(owner_review_supported(&capabilities));
    for field in [
        "experimental",
        "agentVersion",
        "orchestrationVersion",
        "ownerReviewVersion",
    ] {
        let mut missing = capabilities.clone();
        missing.as_object_mut().unwrap().remove(field);
        assert!(!owner_review_supported(&missing));
    }
}

#[cfg(test)]
#[tokio::test]
async fn only_the_desktop_owner_can_submit_a_versioned_review_decision() {
    let mut decision = json!({"action":"reviewWork","messageId":Uuid::new_v4(),"requestId":Uuid::new_v4(),
        "workId":Uuid::new_v4(), "reviewId":Uuid::new_v4(), "agentVersion":1, "version":2,
        "verdict":"approved"});
    assert_eq!(work_action(&decision).unwrap(), decision);
    let denied = run(
        "work",
        "",
        "",
        &decision,
        InboxClient::Connector(Some("codex")),
    )
    .await
    .unwrap_err();
    assert_eq!(error_code("work", &denied), "unavailable");
    decision["verdict"] = json!("changes");
    assert!(work_action(&decision).is_err());
    decision["detail"] = json!("界".repeat(2000));
    let mut forged = decision.clone();
    forged["key"] = json!("unused");
    forged["verified"] = json!(true);
    assert_eq!(work_action(&forged).unwrap(), decision);
    for (field, value) in [
        ("agentVersion", json!(2)),
        ("reviewId", json!("invalid")),
        ("workId", json!(Uuid::nil())),
        ("version", json!(0)),
        ("version", json!(-1)),
        ("verdict", json!("complete")),
        ("detail", json!("x".repeat(2001))),
        ("detail", json!("  ")),
        ("detail", json!(123)),
        ("detail", json!("text\0")),
        ("answer", json!("yes")),
        ("supersedes", json!(Uuid::new_v4())),
    ] {
        let mut invalid = decision.clone();
        invalid[field] = value;
        assert!(work_action(&invalid).is_err(), "{field}");
    }
}

#[cfg(test)]
#[tokio::test]
async fn connectors_cannot_open_coordinator_drafts() {
    let err = run(
        "previewCoordinator",
        "",
        "",
        &json!({"prompt":"example"}),
        InboxClient::Connector(None),
    )
    .await
    .unwrap_err();
    assert_eq!(error_code("previewCoordinator", &err), "unavailable");
}

#[cfg(test)]
#[test]
fn connector_replies_never_look_like_human_replies() {
    let anonymous = InboxClient::Connector(None);
    let known = InboxClient::Connector(Some("review-bot"));
    assert_eq!(
        anonymous.agent_header("reply"),
        Some((AGENT_HEADER, "agent"))
    );
    assert_eq!(anonymous.agent_header("send"), None);
    for action in ["reply", "send"] {
        assert_eq!(InboxClient::Desktop.agent_header(action), None);
        assert_eq!(
            known.agent_header(action),
            Some((AGENT_HEADER, "review-bot"))
        );
    }
    assert_eq!(known.agent_header("replies"), None);
}

#[cfg(test)]
#[test]
fn connector_assignment_opt_in_does_not_extend_legacy_writes() {
    let connector = InboxClient::Connector(Some("codex"));
    for action in ["list", "read"] {
        assert_eq!(
            connector.details_query(action, &json!({})),
            ASSIGNMENT_DETAILS_QUERY
        );
    }
    assert_eq!(
        connector.details_query("update", &json!({"action":"assign"})),
        ASSIGNMENT_DETAILS_QUERY
    );
    for action in ["claim", "release", "complete"] {
        let input = json!({"action":action});
        assert_eq!(connector.details_query("update", &input), DETAILS_QUERY);
        assert_eq!(
            InboxClient::Desktop.details_query("update", &input),
            format!("{ASSIGNMENT_DETAILS_QUERY}&agentName=1")
        );
    }
}

#[cfg(test)]
#[test]
fn only_desktop_requests_agent_names_on_messages_and_replies() {
    for (action, base) in [
        ("list", ASSIGNMENT_DETAILS_QUERY),
        ("read", ASSIGNMENT_DETAILS_QUERY),
        ("send", DETAILS_QUERY),
        ("reply", REPLY_QUERY),
        ("replies", REPLY_QUERY),
    ] {
        assert_eq!(
            InboxClient::Desktop.details_query(action, &json!({})),
            format!("{base}&agentName=1")
        );
        assert_eq!(
            InboxClient::Connector(None).details_query(action, &json!({})),
            base
        );
    }
}

#[cfg(test)]
#[test]
fn revoked_inbox_access_is_distinct_from_a_transient_failure() {
    for error in [
        "401: Sign in required",
        "403: Inbox message unavailable",
        "Sync authentication: Sign in required",
        "Sync authentication: Session is invalid",
    ] {
        assert_eq!(error_code("read", error), "unavailable");
        assert_eq!(error_code("replies", error), "unavailable");
    }
    for error in [
        "503: Service unavailable",
        "Sync authentication: Session refresh failed: Service unavailable",
    ] {
        assert_eq!(error_code("read", error), "request_failed");
    }
}
