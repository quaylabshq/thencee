//! A private comparison between checkouts. Only one digest leaves this
//! machine. Never execute repository filters or follow links for a snapshot.
use super::*;
use orka_core::paths;
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};

pub(super) const CHANGED: &str =
    "Could not verify the same project files. Check the checkout and any changes, then retry.";
const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: u64 = 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 100_000;

fn include(name: &str, directory: bool) -> bool {
    let name = name.to_ascii_lowercase();
    // Respect checkout ignore rules for build outputs. Sensitive file
    // patterns must not hide entire source directories.
    if matches!(
        name.as_str(),
        ".git" | ".hg" | ".svn" | ".ssh" | ".aws" | ".gnupg"
    ) {
        return false;
    }
    if directory {
        return true;
    }
    if matches!(
        name.as_str(),
        ".npmrc"
            | ".netrc"
            | ".pypirc"
            | "auth.json"
            | "tokens.json"
            | "token.json"
            | "service-account.json"
            | "settings.local.json"
            | "cookies.txt"
            | "id_rsa"
            | "id_dsa"
            | "id_ecdsa"
            | "id_ed25519"
    ) || paths::is_env_path(&name)
        || [
            ".pem",
            ".p12",
            ".pfx",
            ".key",
            ".keystore",
            ".kdbx",
            ".keychain",
            ".sqlite",
            ".log",
        ]
        .iter()
        .any(|s| name.ends_with(s))
    {
        return false;
    }
    let bare = name.trim_start_matches('.');
    let (stem, ext) = bare.rsplit_once('.').unwrap_or((bare, ""));
    !(matches!(
        ext,
        "" | "json" | "jsonl" | "txt" | "toml" | "cfg" | "ini" | "conf" | "yml" | "yaml"
    ) && (stem.contains("private_key")
        || stem.contains("private-key")
        || stem.split(['.', '-', '_']).any(|part| {
            matches!(
                part,
                "credential" | "credentials" | "secret" | "secrets" | "password" | "passwords"
            )
        })))
}

fn tree(root: &Path) -> Result<Vec<String>> {
    let walk = ignore::WalkBuilder::new(root)
        .hidden(false)
        .follow_links(false)
        .require_git(false)
        .parents(false)
        .git_global(false)
        .git_exclude(false)
        .ignore(false)
        .filter_entry(|entry| {
            entry.depth() == 0
                || (!entry.path_is_symlink()
                    && entry.file_name().to_str().is_none_or(|name| {
                        include(name, entry.file_type().is_some_and(|t| t.is_dir()))
                    }))
        })
        .build();
    let mut files = vec![];
    for (count, entry) in walk.enumerate() {
        let entry = entry.map_err(|_| CHANGED)?;
        if count >= MAX_ENTRIES || entry.error().is_some() || entry.depth() > 128 {
            return Err(CHANGED.into());
        }
        if entry.depth() == 0 || entry.file_type().is_some_and(|t| t.is_dir()) {
            continue;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            return Err(CHANGED.into());
        }
        let relative = entry.path().strip_prefix(root).map_err(|_| CHANGED)?;
        if !paths::is_os_metadata_path(relative) {
            files.push(paths::portable_relative(relative).map_err(|_| CHANGED)?);
        }
    }
    files.sort_unstable();
    Ok(files)
}

pub(super) fn capture(folder: &Folder) -> Result<String> {
    let root = &folder.root;
    if !indexer::folder_identity_matches(root, &folder.identity)?
        || root.canonicalize().as_deref().ok() != Some(root)
    {
        return Err(CHANGED.into());
    }
    let mut remaining = MAX_TOTAL;
    let mut digest = Sha256::new();
    let mut buf = [0u8; 65536];
    for name in tree(root)? {
        let mut file = crate::live::checked_file(root, Path::new(&name), MAX_FILE.min(remaining))?;
        let meta = file.metadata().map_err(|_| CHANGED)?;
        remaining = remaining.checked_sub(meta.len()).ok_or(CHANGED)?;
        digest.update((name.len() as u64).to_be_bytes());
        digest.update(name.as_bytes());
        #[cfg(unix)]
        let executable = {
            use std::os::unix::fs::PermissionsExt;
            meta.permissions().mode() & 0o111 != 0
        };
        #[cfg(not(unix))]
        let executable = false;
        digest.update([u8::from(executable)]);
        digest.update(meta.len().to_be_bytes());
        let mut left = meta.len();
        loop {
            let n = file.read(&mut buf).map_err(|_| CHANGED)?;
            if n == 0 {
                break;
            }
            left = left.checked_sub(n as u64).ok_or(CHANGED)?;
            digest.update(&buf[..n]);
        }
        if left != 0
            || file
                .metadata()
                .and_then(|m| m.modified())
                .map_err(|_| CHANGED)?
                != meta.modified().map_err(|_| CHANGED)?
        {
            return Err(CHANGED.into());
        }
    }
    Ok(db::hex(&digest.finalize()))
}
