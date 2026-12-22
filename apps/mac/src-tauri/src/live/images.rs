//! Image previews are local to a host. Never add project bytes to a room snapshot.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use imagesize::ImageType;
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, Options, Parser, Tag};
use std::{io::Read, path::Path};

const LIMIT: u64 = 8 * 1024 * 1024;
const UNAVAILABLE: &str = "This project image is unavailable.";

pub(super) fn preview(host: &Host, input: &Value) -> Result<Value> {
    let position = input["position"].as_u64().ok_or(UNAVAILABLE)? as usize;
    let text = field(input, "text")?;
    let src = field(input, "src")?;
    if src.len() > 4096 {
        return Err(UNAVAILABLE.into());
    }
    host.checked()?;
    {
        let state = host.lock()?;
        let message = &state.preview()?["messages"][position];
        if state.ending || message["role"] != "assistant" || message["text"] != text {
            return Err(UNAVAILABLE.into());
        }
    }
    // Markdown normalizes URL characters (including spaces) for the renderer.
    // Compare both destinations after decoding once, before resolving a path.
    let destination = percent_decode_str(src)
        .decode_utf8()
        .map_err(|_| UNAVAILABLE)?;
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_MATH;
    if !Parser::new_ext(text, options).any(|event| {
        matches!(event, Event::Start(Tag::Image { dest_url, .. })
            if percent_decode_str(&dest_url).eq(destination.bytes()))
    }) {
        return Err(UNAVAILABLE.into());
    }
    let root = Path::new(field(&host.source, "path")?)
        .canonicalize()
        .map_err(|_| UNAVAILABLE)?;
    let image = read(&root, &destination)?;
    host.checked()?;
    Ok(Value::String(image))
}

fn read(root: &Path, destination: &str) -> Result<String> {
    let path = match destination.strip_prefix("file://") {
        Some(path) if path.starts_with('/') => path,
        Some(_) => return Err(UNAVAILABLE.into()),
        None => destination,
    };
    if path.starts_with("//") || path.contains(['?', '#', '\\']) {
        return Err(UNAVAILABLE.into());
    }
    let path = Path::new(path.strip_prefix("./").unwrap_or(path));
    let relative = if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| UNAVAILABLE)?
    } else {
        path
    };
    let path = crate::packages::portable_relative(relative).map_err(|_| UNAVAILABLE)?;
    let ext = relative
        .extension()
        .and_then(|s| s.to_str())
        .ok_or(UNAVAILABLE)?
        .to_ascii_lowercase();
    let (kind, mime) = match ext.as_str() {
        "png" => (ImageType::Png, "image/png"),
        "jpg" | "jpeg" => (ImageType::Jpeg, "image/jpeg"),
        "gif" => (ImageType::Gif, "image/gif"),
        "webp" => (ImageType::Webp, "image/webp"),
        _ => return Err(UNAVAILABLE.into()),
    };
    let mut bytes = Vec::new();
    evidence::project_file(root, &path, LIMIT)
        .map_err(|_| UNAVAILABLE)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > LIMIT || imagesize::image_type(&bytes).ok() != Some(kind) {
        return Err(UNAVAILABLE.into());
    }
    let size = imagesize::blob_size(&bytes).map_err(|_| UNAVAILABLE)?;
    if !(1..=16_384).contains(&size.width)
        || !(1..=16_384).contains(&size.height)
        || size.width * size.height > 32_000_000
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    const PNG: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQMgn7DwAClAGcHVtGXwAAAABJRU5ErkJggg==";

    #[test]
    fn preview_is_bound_to_a_finalized_local_image_and_does_not_change_the_room() -> Result<()> {
        let f = crate::tests::Fixture::new();
        let scope = crate::live::tests::signed_in_project(&f.root);
        let (_, project) = scope.open()?;
        let host = Arc::new(Host::new(
            scope,
            project,
            "agent".into(),
            "native".into(),
            "Session".into(),
            "resource".into(),
            None,
            None,
        ));
        fs::write(f.root.join("shot one.png"), STANDARD.decode(PNG).unwrap()).unwrap();
        fs::write(f.root.join("other.png"), STANDARD.decode(PNG).unwrap()).unwrap();
        let text = concat!(
            "![Result](<./shot one.png> \"Title\")\n\n",
            "[Link](other.png)\n\n`![Code](other.png)`\n\n$![Math](other.png)$",
        );
        {
            let mut state = host.lock()?;
            state.room = Some("shared".into());
            state.history.messages = vec![
                json!({"role":"user","text":text}),
                json!({"role":"assistant","text":text}),
            ];
        }
        let before = host.lock()?.preview()?;
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let command = |input| runtime.block_on(live_command("preview-image".into(), input));
        let input = json!({
            "projectId":host.scope.project, "accountId":host.scope.account,
            "serviceOrigin":host.scope.origin, "localId":host.id,
            "position":1, "src":"./shot%20one.png", "text":text
        });
        hosts()?.insert(host.id.clone(), host.clone());
        assert_eq!(
            command(input.clone())?,
            format!("data:image/png;base64,{PNG}")
        );
        assert_eq!(host.lock()?.preview()?, before);
        for (key, bad) in [
            ("position", json!(0)),
            ("position", json!(2)),
            ("text", json!("changed")),
            ("src", json!("other.png")),
            ("localId", json!("another")),
            ("accountId", json!("another")),
            ("projectId", json!("another")),
        ] {
            let mut changed = input.clone();
            changed[key] = bad;
            assert!(command(changed).is_err(), "{key}");
        }
        fs::rename(&f.root, f.root.with_file_name("previous")).unwrap();
        fs::create_dir(&f.root).unwrap();
        fs::write(f.root.join("shot one.png"), STANDARD.decode(PNG).unwrap()).unwrap();
        assert!(command(input).is_err());
        hosts()?.remove(&host.id);
        Ok(())
    }

    #[test]
    fn reads_only_bounded_project_raster_images() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        for (file, kind, content) in [
            ("result.PNG", "png", PNG),
            (
                "result.jpeg",
                "jpeg",
                live_runtime::images::PIXEL.split_once(',').unwrap().1,
            ),
            (
                "result.gif",
                "gif",
                "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
            ),
            (
                "result.webp",
                "webp",
                "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
            ),
        ] {
            let path = root.join(file);
            fs::write(&path, STANDARD.decode(content).unwrap()).unwrap();
            for src in [
                file.to_owned(),
                path.display().to_string(),
                format!("file://{}", path.display()),
            ] {
                assert_eq!(
                    read(&root, &src).unwrap(),
                    format!("data:image/{kind};base64,{content}")
                );
            }
        }
        let png = STANDARD.decode(PNG).unwrap();
        for file in ["wrong.jpg", ".hidden.png", "secret.png", "source.png"] {
            fs::write(root.join(file), &png).unwrap();
        }
        let mut huge = png;
        huge[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        fs::write(root.join("huge.png"), huge).unwrap();
        fs::write(root.join("fake.png"), "<svg></svg>").unwrap();
        fs::File::create(root.join("large.png"))
            .unwrap()
            .set_len(LIMIT + 1)
            .unwrap();
        symlink(root.join("result.PNG"), root.join("alias.png")).unwrap();
        symlink(&root, root.join("link")).unwrap();
        fs::hard_link(root.join("source.png"), root.join("copy.png")).unwrap();
        for src in [
            "wrong.jpg",
            "missing.png",
            "large.png",
            "huge.png",
            "fake.png",
            ".hidden.png",
            "secret.png",
            "alias.png",
            "copy.png",
            "link/result.PNG",
            "./../result.PNG",
            "/outside.png",
            "file://remote/result.PNG",
            "//remote/result.PNG",
            "https://example.org/result.PNG",
        ] {
            assert!(read(&root, src).is_err(), "{src}");
        }
    }
}
