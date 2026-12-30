//! The provider echoes the executor attempt ID on the native user message.
//! A local session binding alone does not prove which input ran.
use super::*;

pub(crate) const UNCONFIRMED: &str =
    "The last turn could not be matched to this request. Check the original session.";
pub(crate) const DECISION: &str =
    "A permission request may still be open. Check the original session before continuing.";
pub(crate) const UNFINISHED: &str =
    "The worker has no confirmed interruption or final reply. Check the original session.";

pub(crate) enum Recovery {
    Interrupted,
    Completed(String),
}

impl Runtime {
    /// Inspect under the resumed writer lock, before sending any new input.
    pub(crate) fn recover_inbox(&self, attempt: Uuid) -> Result<Recovery> {
        let mut c = self.connection.lock().map_err(|_| UNCONFIRMED)?;
        c.drain().map_err(|_| UNCONFIRMED)?;
        if c.session.protocol != Protocol::Server
            || c.session.assignment.is_none()
            || !c.session.inbox_thread
            || c.session.joined
            || c.session.id != self.native_id
            || c.session.offline
            || c.session.turn.is_some()
            || c.session.pending.is_some()
            || !c.session.approvals.is_empty()
        {
            return Err(UNCONFIRMED.into());
        }
        let data = app_server::rpc(
            &mut c,
            "thread/read",
            json!({"threadId":self.native_id,"includeTurns":true}),
        )
        .map_err(|_| UNCONFIRMED)?;
        let thread = &data["thread"];
        if thread["id"] != self.native_id || thread["status"]["type"] != "idle" {
            return Err(UNCONFIRMED.into());
        }
        let last = thread["turns"]
            .as_array()
            .and_then(|rows| rows.last())
            .ok_or(UNCONFIRMED)?;
        inspect(last, attempt)
    }
}

fn inspect(turn: &Value, attempt: Uuid) -> Result<Recovery> {
    let items = turn["items"].as_array().ok_or(UNCONFIRMED)?;
    let mut inputs = items.iter().filter(|item| item["type"] == "userMessage");
    let input = inputs.next().ok_or(UNCONFIRMED)?;
    if inputs.next().is_some() || input["clientId"] != json!(attempt) {
        return Err(UNCONFIRMED.into());
    }
    if items.iter().any(|item| {
        matches!(
            item["status"].as_str(),
            Some("inProgress" | "pending" | "declined")
        )
    }) {
        return Err(DECISION.into());
    }
    let final_message = items
        .iter()
        .rev()
        .find(|item| item["type"] == "agentMessage");
    match turn["status"].as_str() {
        Some("completed") if turn["error"].is_null() => {
            let text = final_message
                .filter(|item| item["phase"] == "final_answer")
                .and_then(|item| item["text"].as_str())
                .filter(|text| !text.trim().is_empty())
                .ok_or(UNFINISHED)?;
            Ok(Recovery::Completed(SessionRedactor::text(text)))
        }
        Some("interrupted") if final_message.is_none_or(|item| item["phase"] != "final_answer") => {
            Ok(Recovery::Interrupted)
        }
        _ => Err(UNFINISHED.into()),
    }
}

#[test]
fn only_recover_the_exact_terminal_turn() {
    let attempt = Uuid::new_v4();
    let input = json!({"type":"userMessage","clientId":attempt});
    let progress = json!({"type":"agentMessage","phase":"commentary","text":"private"});
    let mut turn = json!({"status":"interrupted","items":[input,progress]});
    assert!(matches!(inspect(&turn, attempt), Ok(Recovery::Interrupted)));
    assert!(inspect(&turn, Uuid::new_v4()).is_err());
    for status in ["failed", "inProgress", "completed"] {
        turn["status"] = json!(status);
        assert!(inspect(&turn, attempt).is_err());
    }
    let reply = json!({"type":"agentMessage","phase":"final_answer","text":"**Already done**"});
    turn["items"] = json!([input, progress, reply]);
    assert!(
        matches!(inspect(&turn, attempt), Ok(Recovery::Completed(value)) if value=="**Already done**")
    );
    turn["status"] = json!("interrupted");
    assert!(inspect(&turn, attempt).is_err());
    for extra in [
        input.clone(),
        json!({"status":"inProgress"}),
        json!({"status":"declined"}),
    ] {
        turn["items"] = json!([input, extra]);
        assert!(inspect(&turn, attempt).is_err());
    }
    turn["items"] = json!([{"type":"userMessage"}]);
    assert!(inspect(&turn, attempt).is_err());
}
