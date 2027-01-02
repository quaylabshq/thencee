//! A review refers to one local revision. Its contents stay on this machine
//! until the user chooses an audience and the service confirms access.
mod browser;
mod context;
mod snapshot;

use super::{
    current_checkout,
    local_sessions::{self, Session},
    one_line, Output,
};
use crate::{
    config, credentials,
    error::{Error, Result},
    exclude, files, paths,
};
use chrono::Utc;
use orka_sync::session_redaction::SessionRedactor;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use snapshot::Snapshot;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub enum HandoffAction {
    Preview {
        session: String,
        memory: Option<String>,
        exclude_context: Option<String>,
        no_context: bool,
    },
    Export {
        review: String,
        out: String,
    },
    Create {
        review: String,
        project: Option<String>,
        retry: bool,
    },
    List,
    Revoke(String),
    Status,
}

pub fn handoff(action: HandoffAction) -> Result<Output> {
    match action {
        HandoffAction::Preview {
            session,
            memory,
            exclude_context,
            no_context,
        } => preview(&session, memory, exclude_context, no_context),
        HandoffAction::Export { review, out } => {
            let (_, snapshot) = reviewed(&id(&review)?)?;
            snapshot.export(&out)
        }
        HandoffAction::Create {
            review,
            project,
            retry,
        } => browser::create(
            &id(&review)?,
            project.as_deref().map(id).transpose()?,
            retry,
        ),
        HandoffAction::List => browser::list(),
        HandoffAction::Revoke(key) => browser::revoke(&id(&key)?),
        HandoffAction::Status => browser::status(),
    }
}

fn id(text: &str) -> Result<String> {
    Uuid::try_parse(text)
        .ok()
        .filter(|v| text.len() == 36 && !v.is_nil())
        .map(|v| v.to_string())
        .ok_or_else(|| Error::usage("Use the full ID, in UUID form."))
}

fn describe(s: &Session) -> Value {
    json!({"id": s.id,"title":SessionRedactor::text(&one_line(&s.title)), "branch":s.branch.as_ref().map(|v|SessionRedactor::text(&one_line(v))), "source":s.source,"sizeBytes":s.size,"updatedAt":s.updated_at})
}

fn row(s: &Session, item: &Value) -> String {
    format!(
        "{}  {}  {}  {}  {} bytes  {}\n",
        s.id,
        s.source,
        s.updated_at,
        item["branch"].as_str().unwrap_or("–"),
        s.size,
        item["title"].as_str().unwrap_or_default()
    )
}

fn rows(sessions: &[Session]) -> Output {
    let mut text = String::new();
    let mut left = String::new();
    let mut items = vec![];
    let mut left_checkout = vec![];
    for s in sessions {
        let item = describe(s);
        if s.left_checkout {
            left.push_str(&row(s, &item));
            left_checkout.push(item);
        } else {
            text.push_str(&row(s, &item));
            items.push(item);
        }
    }
    if !items.is_empty() {
        text.push_str("Review one with `thencee handoff preview --session <id>`.\n");
    } else if left.is_empty() {
        text.push_str("No readable local sessions in this checkout. Check the folder and the local history settings.\n");
    }
    if !left.is_empty() {
        text.push_str(&format!("Can’t be handed off, because they also worked in a folder outside this checkout:\n{left}"));
    }
    Output::new(text, json!({"items":items,"leftCheckout":left_checkout}))
}

pub fn sessions() -> Result<Output> {
    Ok(rows(&local_sessions::list(&current_checkout()?)?))
}

fn resolve(root: &Path, query: &str) -> Result<Vec<Session>> {
    let sessions = local_sessions::list(root)?;
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return Err(Error::usage("Choose a session title or ID."));
    }
    // A session that left the checkout is refused when read. Select one only
    // when nothing else matches, so it can't make a title ambiguous.
    let (left, available) = sessions.into_iter().partition(|s| s.left_checkout);
    let found = matching(available, &query);
    Ok(if found.is_empty() {
        matching(left, &query)
    } else {
        found
    })
}

fn matching(sessions: Vec<Session>, query: &str) -> Vec<Session> {
    let by_id = sessions.iter().any(|s| s.id.eq_ignore_ascii_case(query));
    let exact = sessions.iter().any(|s| s.title.to_lowercase() == query);
    sessions
        .into_iter()
        .filter(|s| {
            if by_id {
                s.id.eq_ignore_ascii_case(query)
            } else if exact {
                s.title.to_lowercase() == query
            } else {
                s.title.to_lowercase().contains(query)
            }
        })
        .collect()
}

const STALE:&str="The review expired or the checkout, dialogue or selected memory changed. Run `thencee handoff preview` again.";

// Never persist the transcript, link or credential. One request ID also
// identifies the review, so an interrupted request can be retried unchanged.
#[derive(Serialize, Deserialize)]
struct Review {
    source: String,
    session: String,
    memory: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    selection: Option<context::Selection>,
    fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    complete_bytes: Option<u64>,
    #[serde(default)]
    title_index_bytes: u64,
    identity: Option<String>,
    expires: i64,
    destination: Option<String>,
    unconfirmed: bool,
}

fn directory() -> Result<PathBuf> {
    let state = paths::state_root()?;
    let folder = state.join("handoff-reviews");
    files::safe_directory(&state, &state)?;
    paths::private_dir(&state)?;
    files::safe_directory(&state, &folder)?;
    paths::private_dir(&folder)?;
    Ok(folder)
}

// An unused review contains a local memory path. Discard expired metadata
// at the next preview, including reviews that were never used to publish.
fn discard_expired(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|t| t.is_file())
            || path.extension().is_none_or(|ext| ext != "json")
            || !path
                .file_stem()
                .and_then(|name| name.to_str())
                .is_some_and(|name| id(name).is_ok())
        {
            continue;
        }
        if let Ok(Some(review)) = paths::read_json::<Review>(&path) {
            if review.expires <= Utc::now().timestamp() {
                let _ = paths::remove_file(&path);
            }
        }
    }
}

fn review_file(key: &str) -> Result<PathBuf> {
    Ok(directory()?.join(format!("{key}.json")))
}

fn fingerprint(root: &Path, snapshot: &Snapshot) -> String {
    let checkout = files::digest(root.as_os_str().as_encoded_bytes());
    let bytes = json!([checkout, snapshot.revision, snapshot.body]).to_string();
    files::digest(bytes.as_bytes())
}

// No keychain access during local review. An environment credential overrides
// the saved account in exactly the same way as it does for signed commands.
fn identity(config: &config::Config, linked: Option<&str>) -> Result<Option<String>> {
    let data = if credentials::token_variable_set() {
        let credential =
            credentials::require(config, credentials::system_keyring().as_ref(), linked)?;
        json!([
            credential.server,
            files::digest(credential.secret.expose().as_bytes())
        ])
    } else if let Some(s) = &config.session {
        json!([s.server, s.account_id, s.credential_id, s.signed_in_at])
    } else {
        return Ok(None);
    };
    Ok(Some(files::digest(data.to_string().as_bytes())))
}

fn preview(
    query: &str,
    memory: Option<String>,
    exclude_context: Option<String>,
    no_context: bool,
) -> Result<Output> {
    if (no_context || memory.is_some()) && exclude_context.is_some()
        || (no_context && memory.is_some())
    {
        return Err(Error::usage(
            "Choose automatic context with optional exclusions, --memory, or --no-context.",
        ));
    }
    let excluded = exclude_context
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect();
    let root = current_checkout()?;
    let matches = resolve(&root, query)?;
    let s = match &matches[..] {
        [] => {
            return Err(Error::failed(
                "No matching local session in this checkout. Run `thencee sessions list`.",
            ))
        }
        [s] => s,
        _ => {
            let error = Error::usage("More than one local session matches. Select an ID.");
            let mut output = rows(&matches);
            output.text = format!("{}\n{}", error.message, output.text);
            return Ok(output.failing(error));
        }
    };
    let memory = memory
        .map(|p| snapshot::memory_path(&root, Path::new(&p)))
        .transpose()?;
    let (snapshot, selection) = Snapshot::preview(&root, s, memory, &excluded, no_context)?;
    let context = snapshot.context_details(&selection);
    let key = Uuid::new_v4().to_string();
    let expires = Utc::now().timestamp() + 1800;
    let identity = config::load()
        .and_then(|c| identity(&c, super::linked_here()?.as_deref()))
        .unwrap_or_default();
    let review = Review {
        source: s.source.clone(),
        session: s.id.clone(),
        memory: None,
        selection: Some(selection),
        fingerprint: fingerprint(&root, &snapshot),
        complete_bytes: Some(snapshot.complete_bytes),
        title_index_bytes: s.title_index_bytes,
        identity,
        expires,
        destination: None,
        unconfirmed: false,
    };
    let folder = directory()?;
    discard_expired(&folder);
    paths::write_json(&folder.join(format!("{key}.json")), &review)?;
    let mut details = snapshot.details();
    details["session"] = describe(s);
    details["context"] = context.clone();
    details["reviewId"] = json!(key);
    details["reviewExpiresAt"] =
        json!(chrono::DateTime::from_timestamp(expires, 0).map(|d| d.to_rfc3339()));
    details["state"] = json!("reviewed");
    details["signInPresent"] = json!(review.identity.is_some());
    let next = if !snapshot.fits() {
        "Too large for a browser link. Save a local copy."
    } else if review.identity.is_none() {
        "For a browser link, check `thencee handoff status` and preview again after sign-in."
    } else {
        "To publish after review, use `thencee handoff create --review <id>` with --project <id> for members or --unlisted for anyone with the link."
    };
    let branch = details["session"]["branch"]
        .as_str()
        .unwrap_or("no branch recorded");
    let text = format!(
        "{} · {} · {branch} · {} · {} bytes on disk\n\
         {} messages, {} redactions, {} excluded records, {}. No tools.\n\
         {} of {} bytes for a browser link. Nothing sent.\n\
         Review {key} expires in 30 minutes.\n\
         Inspect with `thencee handoff export --review {key} --out <private-path.md>` outside the checkout.\n{next}\n",
        snapshot.title(),s.id,s.updated_at,s.size,snapshot.count(),snapshot.redactions,
        snapshot.omitted,snapshot.memory_label(),snapshot.bytes,snapshot::LIMIT
    );
    let mut text = text;
    for (key, label) in [("memories", "Memory"), ("skills", "Skill")] {
        for item in context[key].as_array().into_iter().flatten() {
            text.push_str(&format!(
                "{}  {}  {}\n",
                label,
                item["id"].as_str().unwrap_or_default(),
                item["title"].as_str().unwrap_or_default()
            ));
        }
    }
    if context["memories"]
        .as_array()
        .is_some_and(|items| !items.is_empty())
        || context["skills"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
    {
        text.push_str("To remove context, preview again with --exclude-context <comma-separated IDs>, or use --no-context. Review the new snapshot before sharing.\n");
    }
    Ok(Output::new(text, details))
}

fn reviewed(key: &str) -> Result<(Review, Snapshot)> {
    let review: Review = paths::read_json(&review_file(key)?)?.ok_or(STALE)?;
    if review.expires <= Utc::now().timestamp() {
        return Err(STALE.into());
    }
    let root = current_checkout()?;
    let sessions = if let Some(boundary) = review.complete_bytes {
        local_sessions::list_reviewed(&root, &review.session, boundary, review.title_index_bytes)?
    } else {
        resolve(&root, &review.session)?
    };
    let [session] = sessions.as_slice() else {
        return Err(STALE.into());
    };
    if session.id != review.session || session.source != review.source {
        return Err(STALE.into());
    }
    let legacy = context::Selection {
        memories: review.memory.iter().cloned().collect(),
        skills: vec![],
    };
    let snapshot = Snapshot::read(
        &root,
        session,
        review.selection.as_ref().unwrap_or(&legacy),
        review.complete_bytes,
    )?;
    if review.fingerprint != fingerprint(&root, &snapshot) {
        return Err(STALE.into());
    }
    Ok((review, snapshot))
}

fn lock() -> Result<exclude::Lock> {
    exclude::Lock::on(
        &directory()?.join("publish.lock"),
        exclude::WAIT,
        false,
        "Another handoff is being published",
    )?
    .ok_or_else(|| Error::failed("Publishing needs a file system that supports locking."))
}
