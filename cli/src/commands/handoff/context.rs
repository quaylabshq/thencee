use super::{local_sessions::Dialogue, snapshot, Session};
use crate::{
    commands::share,
    error::{Error, Result},
    files, layout, memory, paths,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Selection {
    pub memories: Vec<PathBuf>,
    pub skills: Vec<PathBuf>,
}

pub(super) fn id(path: &Path) -> String {
    files::digest(path.as_os_str().as_encoded_bytes())
}

fn words(text: &str) -> BTreeSet<String> {
    const COMMON: &str = "about after again also and are been before both can could does doing done each file files for from have here into just made make more most need only other our out please same should some than that the their them then there these they this those through use used using want was were what when where which while will with work would you your user assistant session project";
    text.split(|c: char| !c.is_alphanumeric())
        .filter_map(|word| {
            let word = word.to_lowercase();
            (word.chars().count() >= 3 && !COMMON.split_whitespace().any(|common| word == common))
                .then_some(word)
        })
        .collect()
}

/// The title, each user message and each slash command's arguments are separate
/// queries. Pooling them would match context on words from unrelated turns, and
/// a long assistant reply shares two words with almost any note.
fn queries(title: &str, turns: &[Value], command_args: &[String]) -> BTreeSet<BTreeSet<String>> {
    std::iter::once(title)
        .chain(
            turns
                .iter()
                .filter(|turn| turn["role"] == "user")
                .filter_map(|turn| turn["text"].as_str()),
        )
        .chain(command_args.iter().map(String::as_str))
        .map(words)
        .filter(|query| !query.is_empty())
        .collect()
}

fn score(queries: &BTreeSet<BTreeSet<String>>, title: &str, content: &str) -> usize {
    let title = words(title);
    let paragraphs: Vec<_> = memory::paragraphs(content)
        .iter()
        .map(|paragraph| words(paragraph))
        .collect();
    queries
        .iter()
        .map(|query| {
            let title_count = query.intersection(&title).count();
            let best = paragraphs
                .iter()
                .map(|paragraph| query.intersection(paragraph).count())
                .max()
                .unwrap_or_default();
            // A one-word reply such as "continue" needs a matching title.
            if title_count.max(best) < 2 && (query.len() > 1 || title_count == 0) {
                return 0;
            }
            title_count * 2 + best * 3
        })
        .max()
        .unwrap_or_default()
}

fn read_text(path: &Path, limit: u64) -> Option<String> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() <= limit) {
        return None;
    }
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() as u64 <= limit).then_some(text)
}

fn ranked(mut choices: Vec<(usize, PathBuf)>) -> Vec<PathBuf> {
    choices.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    choices.dedup_by(|a, b| a.1 == b.1);
    choices.into_iter().take(4).map(|(_, path)| path).collect()
}

pub(super) fn skill_folders(root: &Path, source: &str) -> Result<Vec<(PathBuf, PathBuf)>> {
    let home = crate::git::canonical_home().ok_or("Can't find your home folder.")?;
    let codex = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let claude = layout::claude_home()?;
    let folders = if source == "claude" {
        [".claude/skills", ".agents/skills"]
    } else {
        layout::SKILL_FOLDERS
    };
    let mut candidates = folders
        .into_iter()
        .map(|folder| (root.to_path_buf(), root.join(folder)))
        .collect::<Vec<_>>();
    let globals = if source == "claude" {
        [&claude, &codex]
    } else {
        [&codex, &claude]
    };
    for global in globals {
        if let Ok(base) = global.canonicalize() {
            candidates.push((base.clone(), base.join("skills")));
        }
    }
    candidates.push((home.clone(), home.join(".agents/skills")));
    let mut seen = BTreeSet::new();
    candidates.retain(|(base, folder)| {
        seen.insert(folder.clone()) && files::check_existing_directory(base, folder).is_ok()
    });
    Ok(candidates)
}

pub(super) fn codex_summary_folders() -> Result<Vec<PathBuf>> {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or(paths::home()?.join(".codex"));
    Ok(["memories", "memories_v2"]
        .into_iter()
        .map(|store| home.join(store).join("rollout_summaries"))
        .filter(|path| files::check_existing_directory(&home, path).is_ok())
        .collect())
}

pub(super) fn native_codex_memory(root: &Path, path: &Path) -> bool {
    let Ok(folders) = codex_summary_folders() else {
        return false;
    };
    if !folders.iter().any(|folder| {
        folder
            .canonicalize()
            .is_ok_and(|folder| path.parent() == Some(folder.as_path()))
    }) {
        return false;
    }
    let Some(content) = read_text(path, 512 * 1024) else {
        return false;
    };
    // Native summaries can cover multiple repositories. Read only summaries
    // explicitly attributed to this checkout, never the mixed durable index.
    content
        .lines()
        .take(32)
        .find_map(|line| line.strip_prefix("cwd:"))
        .is_some_and(|cwd| {
            Path::new(cwd.trim())
                .canonicalize()
                .is_ok_and(|cwd| cwd.starts_with(root))
        })
}

pub(super) fn select(
    root: &Path,
    session: &Session,
    dialogue: &Dialogue,
    excluded: &BTreeSet<String>,
) -> Result<Selection> {
    let used_skills = &dialogue.used_skills;
    let queries = queries(&session.title, &dialogue.turns, &dialogue.command_args);
    let mut memories = Vec::new();
    for name in layout::INSTRUCTION_NAMES {
        let path = root.join(name);
        if let Some(content) = read_text(&path, 512 * 1024) {
            let relevance = score(&queries, name, &content);
            if relevance > 0 && snapshot::memory(root, &path).is_ok() {
                memories.push((relevance, path));
            }
        }
    }
    let mut folders = share::claude_memory_directories(root)?;
    for path in [
        ".thencee/memory/claude",
        ".thencee/memory/resources",
        ".thencee/memory/codex/entries",
        ".thencee/memory/codex/summaries",
    ] {
        folders.push(root.join(path));
    }
    for folder in folders {
        if !fs::symlink_metadata(&folder).is_ok_and(|metadata| metadata.is_dir()) {
            continue;
        }
        // Native memory directories are specific to the selected checkout.
        let Ok(files) = files::walk_files(&folder) else {
            continue;
        };
        for (_, path) in files {
            let Ok(path) = snapshot::memory_path(root, &path) else {
                continue;
            };
            if path.file_name().is_some_and(|name| name == "MEMORY.md") {
                continue;
            }
            let Some(content) = read_text(&path, 512 * 1024) else {
                continue;
            };
            let relevance = score(
                &queries,
                path.file_stem()
                    .and_then(|name| name.to_str())
                    .unwrap_or_default(),
                &content,
            );
            if relevance > 0 && snapshot::memory(root, &path).is_ok() {
                memories.push((relevance, path));
            }
        }
    }
    for folder in codex_summary_folders()? {
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(path) = snapshot::memory_path(root, &path) else {
                continue;
            };
            let Some(content) = read_text(&path, 512 * 1024) else {
                continue;
            };
            let relevance = score(
                &queries,
                path.file_stem()
                    .and_then(|name| name.to_str())
                    .unwrap_or_default(),
                &content,
            );
            if relevance > 0 && snapshot::memory(root, &path).is_ok() {
                memories.push((relevance, path));
            }
        }
    }
    let mut skills = Vec::new();
    let mut seen = BTreeSet::new();
    let explicit_paths: BTreeSet<_> = used_skills
        .iter()
        .filter_map(|evidence| evidence.strip_prefix("path:"))
        .filter_map(|raw| {
            let path = Path::new(raw);
            let path = if path.is_absolute() {
                path.to_path_buf()
            } else {
                root.join(path)
            };
            path.canonicalize().ok()
        })
        .collect();
    for (base, folder) in skill_folders(root, &session.source)? {
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if name.len() > 80 || !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let Some(content) = read_text(&path.join("SKILL.md"), 1_000_000) else {
                continue;
            };
            let exact = path
                .join("SKILL.md")
                .canonicalize()
                .is_ok_and(|path| explicit_paths.contains(&path));
            let named = used_skills.contains(&format!("name:{name}"));
            let has_other_copy = explicit_paths.iter().any(|path| {
                path.parent()
                    .and_then(Path::file_name)
                    .is_some_and(|folder| folder == name)
            });
            // A successful exact read wins over a same-named checkout copy.
            let relevance = if exact {
                2000 + score(&queries, name, &content)
            } else if has_other_copy || seen.contains(name) {
                0
            } else if named {
                1000 + score(&queries, name, &content)
            } else if base == root {
                score(&queries, name, &content)
            } else {
                0
            };
            if relevance > 0 && snapshot::skill(root, &path).is_ok() {
                if seen.insert(name.to_owned()) {
                    skills.push((relevance, path));
                } else if let Some(existing) = skills
                    .iter_mut()
                    .find(|(_, old)| old.file_name() == path.file_name())
                {
                    if relevance > existing.0 {
                        *existing = (relevance, path);
                    }
                }
            }
        }
    }
    let mut memories = ranked(memories);
    let mut skills = ranked(skills);
    let available: BTreeSet<_> = memories
        .iter()
        .chain(&skills)
        .map(|path| id(path))
        .collect();
    if !excluded.is_subset(&available) {
        return Err(Error::usage("A context exclusion does not match this session's current suggestions. Preview the session again."));
    }
    memories.retain(|path| !excluded.contains(&id(path)));
    skills.retain(|path| !excluded.contains(&id(path)));
    Ok(Selection { memories, skills })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn relevance(messages: &[&str], title: &str, content: &str) -> usize {
        let turns: Vec<_> = messages
            .iter()
            .map(|text| json!({"role": "user", "text": text}))
            .collect();
        score(&queries("Untitled", &turns, &[]), title, content)
    }

    #[test]
    fn words_from_separate_messages_do_not_combine_into_a_topic() {
        let memory = "Invoice exports round every currency.";
        let apart = ["Show the invoice page", "Pick a currency symbol"];
        assert_eq!(relevance(&apart, "billing", memory), 0);
        assert!(relevance(&["Round the invoice currency"], "billing", memory) > 0);
    }

    #[test]
    fn assistant_replies_do_not_select_context() {
        let memory = "Invoice exports round every currency.";
        let text = "Round the invoice currency";
        let score = |role| {
            let turns = [json!({"role": role, "text": text})];
            score(&queries("Untitled", &turns, &[]), "billing", memory)
        };
        assert_eq!(score("assistant"), 0);
        assert!(score("user") > 0);
    }

    #[test]
    fn front_matter_is_not_scored_as_content() {
        let memory = "---\nname: billing\nmetadata:\n  type: feedback\n---\n\nRound invoices.";
        assert_eq!(relevance(&["Add a feedback type"], "billing", memory), 0);
    }

    #[test]
    fn a_one_word_message_needs_a_matching_title() {
        let memory = "Continue after the cache is warm.";
        assert_eq!(relevance(&["continue"], "cache", memory), 0);
        assert!(relevance(&["cache"], "cache", memory) > 0);
    }
}
