//! Private, readable copies for sessions without a complete native snapshot.
//! They have no native manifest and cannot be used for sharing or resume.
use super::{
    original::{validate_stamp, RecordSequence},
    OriginalTranscript,
};
use crate::{
    db::{self, Result},
    history,
    local_resources::OversizedTranscriptSource,
    scan_cache::FileStamp,
    session_redaction::SessionRedactor,
    session_translation,
};
use orka_sync::{
    session_dialogue::{self, Candidates, View},
    session_lines::MAX_RECORD_BYTES,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    io::{BufRead, BufReader, Read},
    path::Path,
};

const COPY_LIMIT: usize = 8 * 1024 * 1024;
// Limit expansion independently of the file size and of the retained dialogue.
const DECODE_LIMIT: u64 = 512 * 1024 * 1024;
const INVALID_COPY: &str = "The local copy is unavailable. Refresh Sessions to rebuild it.";

#[derive(Default)]
struct Dialogue {
    candidates: Candidates,
    pending: usize,
    recent: VecDeque<String>,
    bytes: usize,
    omitted: bool,
    inherited: bool,
}

impl Dialogue {
    fn record(&mut self, mut record: Value) {
        if record["type"] == "session_meta" {
            self.inherited = !record["payload"]["history_base"].is_null();
        }
        // Strip injected context before combining text blocks. Avoid
        // walking tool outputs, images and other non-dialogue payloads.
        let message = if matches!(
            record["type"].as_str(),
            Some("opencode.message" | "antigravity.step")
        ) {
            orka_sync::session_redaction::without_hook_context(&mut record);
            session_translation::message(&record).map(|(mut m, tier)| {
                m.full_text = String::new();
                (m, tier)
            })
        } else {
            session_dialogue::message(&record, View::Dialogue)
                .filter(|(m, _)| {
                    !m.hidden && matches!(m.role, "user" | "assistant") && !m.text.is_empty()
                })
                .and_then(|_| {
                    orka_sync::session_redaction::without_hook_context(&mut record);
                    session_dialogue::message(&record, View::Dialogue)
                })
        };
        if let Some((message, _)) = &message {
            // Bound the duplicate candidates even in a single long turn.
            self.pending += message.text.len() + 128;
        }
        self.candidates.push(0, &record, message);
        if self.pending >= COPY_LIMIT {
            self.flush();
        }
    }

    fn flush(&mut self) {
        self.pending = 0;
        for (_, message) in std::mem::take(&mut self.candidates).finish() {
            let Some((role, text)) = session_dialogue::readable(message) else {
                continue;
            };
            let text = SessionRedactor::text(&text);
            let turn = format!("## {role}\n\n{text}\n\n");
            if turn.len() > COPY_LIMIT {
                self.omitted = true;
                continue;
            }
            while self.bytes + turn.len() > COPY_LIMIT {
                self.bytes -= self.recent.pop_front().unwrap().len();
                self.omitted = true;
            }
            self.bytes += turn.len();
            self.recent.push_back(turn);
        }
    }

    fn finish(mut self) -> String {
        self.flush();
        let mut text = String::from("Compact local copy. Tool activity is omitted.\n");
        if self.inherited {
            text.push_str("Only this segment is available. Earlier history is omitted.\n");
        }
        if self.omitted {
            text.push_str("Some messages or records were omitted to fit the copy limit.\n");
        }
        if self.recent.is_empty() {
            text.push_str("No readable messages were found in this segment.\n");
        }
        text.push('\n');
        text.extend(self.recent);
        text
    }
}

fn collect(source: OversizedTranscriptSource) -> Result<String> {
    let mut dialogue = Dialogue::default();
    if source.tool == "pi" {
        OriginalTranscript::new(source)?.visit_branch(|record| dialogue.record(record))?;
        return Ok(dialogue.finish());
    }
    let file = &source.file;
    validate_stamp(file, &source.path, &source.stamp)?;
    let compressed = source.path.extension().is_some_and(|ext| ext == "zst");
    let limit = if compressed {
        DECODE_LIMIT
    } else {
        source.stamp.length
    };
    let decoded = history::decoded_reader(&source.path, file.take(source.stamp.length))?;
    let mut input = BufReader::with_capacity(64 * 1024, decoded.take(limit));
    let mut sequence = RecordSequence::default();
    let mut line = Vec::new();
    let mut first = true;
    let mut message_ids = HashSet::new();
    let mut id_bytes = 0;
    let mut last_step = -1;
    loop {
        // Skip runs of empty lines without parsing a record for each one.
        let chunk = input.fill_buf().map_err(history::native_read_error)?;
        if chunk.is_empty() {
            break;
        }
        let blank = chunk.len() - chunk.trim_ascii_start().len();
        if blank > 0 {
            input.consume(blank);
            continue;
        }
        line.clear();
        (&mut input)
            .take(MAX_RECORD_BYTES as u64)
            .read_until(b'\n', &mut line)
            .map_err(history::native_read_error)?;
        if !line.ends_with(b"\n") {
            if line.len() < MAX_RECORD_BYTES {
                break;
            }
            input
                .skip_until(b'\n')
                .map_err(history::native_read_error)?;
            sequence.skip_large_record(source.tool == "codex")?;
            dialogue.omitted = true;
            continue;
        }
        let record: Value = serde_json::from_slice(&line)
            .map_err(|_| "Unknown or corrupt native transcript; source preserved")?;
        match source.tool.as_str() {
            "opencode" | "antigravity" if first => {
                session_translation::format(&source.tool, std::slice::from_ref(&record))?;
                if record["id"] != source.native_id {
                    return Err(super::SNAPSHOT_INVALIDATED.into());
                }
            }
            "opencode" => {
                let id = session_translation::exported_message_id(&record)?;
                id_bytes += id.len() + 32;
                if id_bytes > MAX_RECORD_BYTES {
                    dialogue.omitted = true;
                    break;
                }
                if !message_ids.insert(id.to_owned()) {
                    return Err("Duplicate session message identifier".into());
                }
            }
            "antigravity" => {
                last_step = session_translation::conversation_step_index(&record, last_step)?
            }
            _ => sequence.validate(&record, &source.native_id, source.tool == "codex", true)?,
        }
        first = false;
        dialogue.record(record);
    }
    dialogue.omitted |= compressed && input.get_ref().limit() == 0;
    validate_stamp(file, &source.path, &source.stamp)?;
    Ok(dialogue.finish())
}

pub(crate) fn save(
    db: &Connection,
    id: &str,
    path: &Path,
    stamp: &FileStamp,
    tool: &str,
    native_id: &str,
    previous: &Value,
) -> Result<String> {
    if previous["paths"][0].as_str().map(Path::new) == Some(path)
        && previous["nativeId"] == native_id
        && previous["resource"]["source"] == tool
        && previous["oversizedSessionSource"]["stamp"] == serde_json::json!(stamp)
        && !crate::scan_cache::is_reconciling()
    {
        if let Some(hash) = previous["oversizedSessionSource"]["copyHash"].as_str() {
            if load(db, id, hash)?.is_some() {
                return Ok(hash.to_owned());
            }
        }
    }
    let text = collect(OversizedTranscriptSource {
        path: path.to_owned(),
        file: history::session_file(path)?,
        stamp: stamp.clone(),
        tool: tool.to_owned(),
        native_id: native_id.to_owned(),
    })?;
    let bytes = zstd::bulk::compress(text.as_bytes(), 1).map_err(|e| e.to_string())?;
    let hash = db::digest(&bytes);
    db.execute(
        "INSERT INTO local_transcripts VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash, content=excluded.content",
        params![id,hash,bytes],
    ).map_err(|e| e.to_string())?;
    Ok(hash)
}

pub(crate) fn has_copy(
    db: &Connection,
    project: &Value,
    tool: &str,
    path: &Path,
    stamp: &FileStamp,
) -> Result<bool> {
    let rows = db::rows(
        db,
        "SELECT r.value FROM local_resources r JOIN local_transcripts t ON r.id=t.id
         WHERE r.project=? AND json_extract(r.value,'$.paths[0]')=?
         AND json_extract(r.value,'$.oversizedSessionSource.copyHash')=t.hash",
        &[&project["id"].as_str(), &path.to_str()],
    )?;
    Ok(rows.iter().any(|entry| {
        entry["resource"]["source"] == tool
            && entry["resource"]["sourceId"] == project["sourceId"]
            && entry["path"] == project["path"]
            && entry["folderIdentity"] == project["folderIdentity"]
            && entry["oversizedSessionSource"]["stamp"] == serde_json::json!(stamp)
    }))
}

fn load(db: &Connection, id: &str, hash: &str) -> Result<Option<Vec<u8>>> {
    db.query_row(
        "SELECT content FROM local_transcripts WHERE id=? AND hash=?",
        [id, hash],
        |row| row.get::<_, Vec<u8>>(0),
    )
    .optional()
    .map(|bytes| bytes.filter(|bytes| db::digest(bytes) == hash))
    .map_err(|e| e.to_string())
}

pub(super) fn read(db: &Connection, resource: &Value) -> Result<Vec<u8>> {
    let id = resource["resourceId"].as_str().ok_or(INVALID_COPY)?;
    let hash = resource["localTranscriptHash"]
        .as_str()
        .ok_or(INVALID_COPY)?;
    let bytes = load(db, id, hash)?.ok_or(INVALID_COPY)?;
    zstd::bulk::decompress(&bytes, COPY_LIMIT + 1024).map_err(|_| INVALID_COPY.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compact_local_copy_evicts_whole_messages_and_keeps_recent_utf8() {
        let mut dialogue = Dialogue::default();
        for text in [
            "oldest".into(),
            "🌊".repeat(COPY_LIMIT / 4 - 14),
            "latest reply".into(),
        ] {
            dialogue.record(
                json!({"type":"event_msg","payload":{"type":"agent_message","message":text}}),
            );
        }
        let text = dialogue.finish();
        assert!(text.contains("omitted to fit") && !text.contains("oldest"));
        assert_eq!(text.matches('🌊').count(), COPY_LIMIT / 4 - 14);
        assert!(text.contains("latest reply") && text.len() <= COPY_LIMIT + 1024);
    }

    #[test]
    fn compact_local_copy_validates_mirror_records_and_keeps_visible_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mirror.jsonl");
        let cwd = dir.path();
        let id = uuid::Uuid::new_v4().to_string();
        for (tool, header, message) in [
            (
                "opencode",
                json!({"type":"opencode.session","version":1,"id":"ses_123","cwd":cwd,
                    "info":{"id":"ses_123","location":{"directory":cwd}}}),
                json!({"type":"opencode.message","message":{"id":"msg_123","type":"user","text":"Visible text"}}),
            ),
            (
                "antigravity",
                json!({"type":"antigravity.conversation","version":1,"id":id,"cwd":cwd,"surface":"cli"}),
                json!({"type":"antigravity.step","index":0,"role":"assistant","stepType":15,
                    "text":"Visible text","thinking":"Private reasoning"}),
            ),
        ] {
            let read = |records: &[Value]| {
                std::fs::write(&path, crate::native::encode(records)).unwrap();
                collect(OversizedTranscriptSource {
                    path: path.clone(),
                    file: history::session_file(&path).unwrap(),
                    stamp: FileStamp::of(&path).unwrap(),
                    tool: tool.into(),
                    native_id: header["id"].as_str().unwrap().into(),
                })
            };
            let text = read(&[header.clone(), message.clone()]).unwrap();
            assert!(text.contains("Visible text") && !text.contains("Private reasoning"));
            assert!(read(&[header.clone(), message.clone(), message]).is_err());
        }
    }
}
