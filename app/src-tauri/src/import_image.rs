//! Image import for paste/drop: copies image bytes into the document's
//! `assets/` folder with sanitization, dedupe and collision rules. This is
//! the only write path into `assets/`; it does not widen general grants.
use crate::{
    atomic_write_bytes, canonicalize_strict, check_grant, mime_for_extension, percent_decode,
    Grants, IMAGE_EXTENSIONS,
};
use std::io::Read;
use std::path::Path;

const MAX_IMAGE_BYTES: usize = 50 * 1024 * 1024;

/// Strips path components and characters that are unsafe in file names.
/// Keeps Unicode and spaces. Returns None when nothing usable remains.
pub(crate) fn sanitize_file_name(raw: &str) -> Option<String> {
    // Take only the final path component, for both separators.
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim_start_matches('.')
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '\0'))
        .collect::<String>()
        .trim()
        .to_string();
    if base.is_empty() {
        return None;
    }
    Some(base)
}

fn extension_of(name: &str) -> Option<String> {
    let ext = Path::new(name)
        .extension()?
        .to_string_lossy()
        .to_lowercase();
    if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

/// Core logic, split out for tests. Returns the relative `assets/<name>`.
pub(crate) fn import_image_impl(
    grants: &Grants,
    doc_path: &str,
    bytes: &[u8],
    file_name: &str,
) -> Result<String, String> {
    let doc = check_grant(grants, doc_path)?;
    if bytes.is_empty() {
        return Err("empty image data".to_string());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "image is too large ({} bytes, limit {})",
            bytes.len(),
            MAX_IMAGE_BYTES
        ));
    }
    let ext = extension_of(file_name)
        .ok_or_else(|| "file extension is not a supported image type".to_string())?;
    let base_name =
        sanitize_file_name(file_name).ok_or_else(|| "no usable file name".to_string())?;
    // The sanitized name may carry a different (valid) extension — keep it.
    let doc_dir = doc
        .parent()
        .ok_or_else(|| "document path has no parent directory".to_string())?;
    let assets = doc_dir.join("assets");
    if !assets.exists() {
        std::fs::create_dir_all(&assets).map_err(|e| format!("create assets dir: {e}"))?;
    }
    // Dedupe / collision suffixes.
    let (stem, ext_part) = match base_name.rsplit_once('.') {
        Some((s, e)) => (s.to_string(), e.to_string()),
        None => (base_name.clone(), ext.clone()),
    };
    for i in 1..1000 {
        let candidate = if i == 1 {
            format!("{}.{}", stem, ext_part)
        } else {
            format!("{}-{}.{}", stem, i, ext_part)
        };
        let target = assets.join(&candidate);
        if !target.exists() {
            atomic_write_bytes(&target, bytes, None)?;
            return Ok(format!("assets/{}", candidate));
        }
        let existing = std::fs::read(&target).map_err(|e| format!("read existing asset: {e}"))?;
        if existing == bytes {
            return Ok(format!("assets/{}", candidate));
        }
    }
    Err("too many name collisions in assets/".to_string())
}

#[tauri::command]
pub async fn import_image(
    request: tauri::ipc::Request<'_>,
    grants: tauri::State<'_, Grants>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".to_string());
    };
    let headers = request.headers();
    let header_str = |name: &str| -> Option<String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
    };
    let doc_path = header_str("x-doc-path")
        .and_then(|enc| percent_decode(&enc))
        .ok_or_else(|| "missing or bad x-doc-path header".to_string())?;
    let file_name = header_str("x-file-name")
        .and_then(|enc| percent_decode(&enc))
        .ok_or_else(|| "missing or bad x-file-name header".to_string())?;
    import_image_impl(&grants, &doc_path, bytes, &file_name)
}

/// Validates and opens a local image associated with an authorized document so
/// embedded HTML export can inline it without widening CSP `connect-src`.
///
/// Security checks:
/// - `doc_path` must pass `check_grant` and canonicalize to an existing
///   regular file (a granted directory cannot be passed to promote its parent
///   into the document-adjacent scope).
/// - `image_path` must be absolute, pass `canonicalize_strict` (rejecting
///   unresolved `..` tails), and canonicalize to an existing regular file.
/// - The canonicalized image target must reside inside the document's parent
///   directory (document-adjacent assets) OR share the same granted directory
///   root as the document (e.g. a sibling folder inside an authorized
///   workspace). Unrelated granted directories are rejected.
/// - The canonicalized target's extension must be in `IMAGE_EXTENSIONS`
///   (prevents `.png` symlinks pointing to non-image files).
/// - Checks `std::fs::metadata` for a regular file within `MAX_IMAGE_BYTES`
///   before opening (avoids blocking indefinitely on FIFOs / special files),
///   then re-checks the opened handle's metadata (no reopen TOCTOU) and caps
///   reads at `MAX_IMAGE_BYTES`.
pub(crate) fn open_doc_image_impl(
    grants: &Grants,
    doc_path: &str,
    image_path: &str,
) -> Result<(std::fs::File, &'static str), String> {
    let checked_doc = check_grant(grants, doc_path)?;
    canonicalize_strict(&checked_doc)
        .ok_or_else(|| "cannot resolve authorized document path".to_string())?;
    let canon_doc = checked_doc
        .canonicalize()
        .map_err(|e| format!("canonicalize authorized document: {e}"))?;
    let doc_meta =
        std::fs::metadata(&canon_doc).map_err(|e| format!("stat authorized document: {e}"))?;
    if !doc_meta.is_file() {
        return Err("authorized document path is not a regular file".to_string());
    }
    let doc_dir = canon_doc
        .parent()
        .ok_or_else(|| "document path has no parent directory".to_string())?
        .canonicalize()
        .map_err(|e| format!("canonicalize document directory: {e}"))?;

    let img_p = Path::new(image_path);
    if !img_p.is_absolute() {
        return Err("image path must be absolute".to_string());
    }
    // Reject unresolved `.`/`..` tails before resolving on disk.
    canonicalize_strict(img_p).ok_or_else(|| "invalid image path".to_string())?;
    let canon_img = img_p
        .canonicalize()
        .map_err(|e| format!("canonicalize image: {e}"))?;

    let in_doc_dir = canon_img.starts_with(&doc_dir);
    let in_shared_grant = grants.share_granted_root(&canon_doc, &canon_img);
    if !in_doc_dir && !in_shared_grant {
        return Err(
            "access denied: image is outside the authorized document directory".to_string(),
        );
    }

    let ext = canon_img
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("image extension not allowed: {ext}"));
    }

    // Stat before opening so opening a FIFO or other special file cannot block.
    let pre_meta =
        std::fs::metadata(&canon_img).map_err(|e| format!("stat {}: {e}", canon_img.display()))?;
    if !pre_meta.is_file() {
        return Err("image target is not a regular file".to_string());
    }
    if pre_meta.len() > MAX_IMAGE_BYTES as u64 {
        return Err(format!(
            "image is too large ({} bytes, limit {})",
            pre_meta.len(),
            MAX_IMAGE_BYTES
        ));
    }

    let file = std::fs::File::open(&canon_img)
        .map_err(|e| format!("open {}: {e}", canon_img.display()))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("stat {}: {e}", canon_img.display()))?;
    if !meta.is_file() {
        return Err("image target is not a regular file".to_string());
    }
    if meta.len() > MAX_IMAGE_BYTES as u64 {
        return Err(format!(
            "image is too large ({} bytes, limit {})",
            meta.len(),
            MAX_IMAGE_BYTES
        ));
    }
    Ok((file, mime_for_extension(&ext)))
}

fn read_opened_image(mut file: std::fs::File) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.by_ref()
        .take((MAX_IMAGE_BYTES as u64) + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("read image: {e}"))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!("image exceeds limit ({MAX_IMAGE_BYTES} bytes)"));
    }
    Ok(bytes)
}

#[cfg(test)]
pub(crate) fn read_doc_image_impl(
    grants: &Grants,
    doc_path: &str,
    image_path: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    let (file, mime) = open_doc_image_impl(grants, doc_path, image_path)?;
    let bytes = read_opened_image(file)?;
    Ok((bytes, mime))
}

/// Read-only IPC command returning `[mime_len: u8][mime_utf8][image_bytes]` as
/// a raw binary response for embedded HTML export.
#[tauri::command]
pub async fn read_doc_image(
    grants: tauri::State<'_, Grants>,
    doc_path: String,
    image_path: String,
) -> Result<tauri::ipc::Response, String> {
    let (file, mime) = open_doc_image_impl(&grants, &doc_path, &image_path)?;
    let payload = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let bytes = read_opened_image(file)?;
        let mime_bytes = mime.as_bytes();
        let mut out = Vec::with_capacity(1 + mime_bytes.len() + bytes.len());
        out.push(mime_bytes.len() as u8);
        out.extend_from_slice(mime_bytes);
        out.extend_from_slice(&bytes);
        Ok(out)
    })
    .await
    .map_err(|e| format!("read image task: {e}"))??;
    Ok(tauri::ipc::Response::new(payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    use std::sync::atomic::{AtomicUsize, Ordering};
    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn setup() -> (PathBuf, PathBuf, Grants) {
        let dir = std::env::temp_dir().join(format!(
            "workbench-imgtest-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let doc = dir.join("doc.md");
        std::fs::write(&doc, b"# hi").unwrap();
        let g = Grants::new();
        g.grant(&doc);
        (dir, doc, g)
    }

    #[test]
    fn sanitize_strips_traversal_and_components() {
        assert_eq!(sanitize_file_name("../../x.png"), Some("x.png".to_string()));
        assert_eq!(sanitize_file_name("a/b.png"), Some("b.png".to_string()));
        assert_eq!(sanitize_file_name("..x.png"), Some("x.png".to_string()));
        assert_eq!(
            sanitize_file_name(".hidden.png"),
            Some("hidden.png".to_string())
        );
        assert_eq!(sanitize_file_name("a\\b.png"), Some("b.png".to_string()));
        assert_eq!(sanitize_file_name("..."), None);
    }

    #[test]
    fn sanitize_preserves_unicode_and_spaces() {
        assert_eq!(
            sanitize_file_name("截图 1.png"),
            Some("截图 1.png".to_string())
        );
        assert_eq!(
            sanitize_file_name("my photo (final).png"),
            Some("my photo (final).png".to_string())
        );
    }

    #[test]
    fn import_creates_assets_and_writes() {
        let (dir, doc, g) = setup();
        let rel = import_image_impl(&g, doc.to_str().unwrap(), b"\x89PNGxx", "shot.png").unwrap();
        assert_eq!(rel, "assets/shot.png");
        assert_eq!(
            std::fs::read(dir.join("assets/shot.png")).unwrap(),
            b"\x89PNGxx"
        );
    }

    #[test]
    fn identical_bytes_reuse_same_file() {
        let (dir, doc, g) = setup();
        let a = import_image_impl(&g, doc.to_str().unwrap(), b"data", "s.png").unwrap();
        let b = import_image_impl(&g, doc.to_str().unwrap(), b"data", "s.png").unwrap();
        assert_eq!(a, b);
        assert_eq!(std::fs::read_dir(dir.join("assets")).unwrap().count(), 1);
    }

    #[test]
    fn different_bytes_get_numeric_suffix() {
        let (dir, doc, g) = setup();
        import_image_impl(&g, doc.to_str().unwrap(), b"one", "s.png").unwrap();
        let second = import_image_impl(&g, doc.to_str().unwrap(), b"two", "s.png").unwrap();
        assert_eq!(second, "assets/s-2.png");
        // original untouched
        assert_eq!(std::fs::read(dir.join("assets/s.png")).unwrap(), b"one");
    }

    #[test]
    fn ungranted_doc_rejected() {
        let (_dir, doc, _g) = setup();
        let g = Grants::new();
        assert!(import_image_impl(&g, doc.to_str().unwrap(), b"x", "s.png").is_err());
    }

    #[test]
    fn non_image_extension_rejected() {
        let (_dir, doc, g) = setup();
        assert!(import_image_impl(&g, doc.to_str().unwrap(), b"x", "evil.exe").is_err());
    }

    #[test]
    fn oversize_rejected() {
        let (_dir, doc, g) = setup();
        let big = vec![0u8; MAX_IMAGE_BYTES + 1];
        assert!(import_image_impl(&g, doc.to_str().unwrap(), &big, "s.png").is_err());
    }

    #[test]
    fn traversal_name_becomes_plain() {
        let (_dir, doc, g) = setup();
        let rel = import_image_impl(&g, doc.to_str().unwrap(), b"x", "../../evil.png").unwrap();
        assert_eq!(rel, "assets/evil.png");
    }

    #[test]
    fn read_doc_image_allows_adjacent_assets_and_returns_mime() {
        let (dir, doc, g) = setup();
        let assets = dir.join("assets/my images");
        std::fs::create_dir_all(&assets).unwrap();
        let img = assets.join("blue square.PNG");
        std::fs::write(&img, b"\x89PNGdata").unwrap();

        let (bytes, mime) =
            read_doc_image_impl(&g, doc.to_str().unwrap(), img.to_str().unwrap()).unwrap();
        assert_eq!(bytes, b"\x89PNGdata");
        assert_eq!(mime, "image/png");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_doc_image_rejects_ungranted_doc_and_outside_paths() {
        let (dir, doc, g) = setup();
        let outside = std::env::temp_dir().join(format!(
            "workbench-imgout-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&outside).unwrap();
        let outside_img = outside.join("secret.png");
        std::fs::write(&outside_img, b"\x89PNGsecret").unwrap();

        // Ungranted doc rejected
        let empty = Grants::new();
        assert!(
            read_doc_image_impl(&empty, doc.to_str().unwrap(), outside_img.to_str().unwrap())
                .is_err()
        );

        // Outside image rejected even with granted doc
        assert!(
            read_doc_image_impl(&g, doc.to_str().unwrap(), outside_img.to_str().unwrap()).is_err()
        );

        // `..` escape outside document dir rejected
        let traversal = dir
            .join("..")
            .join(outside.file_name().unwrap())
            .join("secret.png");
        assert!(
            read_doc_image_impl(&g, doc.to_str().unwrap(), traversal.to_str().unwrap()).is_err()
        );

        // Relative path rejected
        assert!(read_doc_image_impl(&g, doc.to_str().unwrap(), "assets/red.png").is_err());

        // Non-image inside doc dir rejected
        let txt = dir.join("secret.txt");
        std::fs::write(&txt, b"nope").unwrap();
        assert!(read_doc_image_impl(&g, doc.to_str().unwrap(), txt.to_str().unwrap()).is_err());

        // Directory named *.png rejected
        let fake_dir = dir.join("folder.png");
        std::fs::create_dir_all(&fake_dir).unwrap();
        assert!(
            read_doc_image_impl(&g, doc.to_str().unwrap(), fake_dir.to_str().unwrap()).is_err()
        );

        #[cfg(unix)]
        {
            // Symlink escaping doc dir to an outside image rejected
            let link_out = dir.join("escape.png");
            std::os::unix::fs::symlink(&outside_img, &link_out).unwrap();
            assert!(
                read_doc_image_impl(&g, doc.to_str().unwrap(), link_out.to_str().unwrap()).is_err()
            );

            // Symlink named .png pointing to non-image inside doc dir rejected
            let link_txt = dir.join("disguised.png");
            std::os::unix::fs::symlink(&txt, &link_txt).unwrap();
            assert!(
                read_doc_image_impl(&g, doc.to_str().unwrap(), link_txt.to_str().unwrap()).is_err()
            );

            // FIFO named .png inside doc dir rejected without blocking on open
            let fifo = dir.join("pipe.png");
            let status = std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .expect("mkfifo should run on unix");
            assert!(status.success(), "mkfifo failed");
            let err = read_doc_image_impl(&g, doc.to_str().unwrap(), fifo.to_str().unwrap())
                .expect_err("FIFO must be rejected");
            assert!(
                err.contains("not a regular file"),
                "unexpected error for FIFO: {err}"
            );
        }

        // Granting an unrelated outside directory still does not associate it
        // with `doc`, so reading from it must remain rejected.
        g.grant(&outside);
        assert!(
            read_doc_image_impl(&g, doc.to_str().unwrap(), outside_img.to_str().unwrap()).is_err()
        );

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn read_doc_image_allows_shared_workspace_grant_but_rejects_unrelated_grant() {
        let base = std::env::temp_dir().join(format!(
            "workbench-imgws-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let workspace = base.join("workspace");
        let notes = workspace.join("notes");
        let images = workspace.join("images");
        let unrelated = base.join("unrelated");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::create_dir_all(&images).unwrap();
        std::fs::create_dir_all(&unrelated).unwrap();

        let doc = notes.join("a.md");
        let ws_img = images.join("fig.png");
        let other_img = unrelated.join("private.png");
        std::fs::write(&doc, b"# note").unwrap();
        std::fs::write(&ws_img, b"\x89PNGws").unwrap();
        std::fs::write(&other_img, b"\x89PNGother").unwrap();

        let g = Grants::new();
        g.grant(&workspace);
        g.grant(&unrelated);

        // Sibling image inside the same granted workspace root is allowed.
        let (bytes, mime) =
            read_doc_image_impl(&g, doc.to_str().unwrap(), ws_img.to_str().unwrap()).unwrap();
        assert_eq!(bytes, b"\x89PNGws");
        assert_eq!(mime, "image/png");

        // Image inside a separate granted directory is rejected.
        assert!(
            read_doc_image_impl(&g, doc.to_str().unwrap(), other_img.to_str().unwrap()).is_err()
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_doc_image_rejects_granted_directory_as_doc_path() {
        let base = std::env::temp_dir().join(format!(
            "workbench-imgdir-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let workspace = base.join("work");
        let parent_photos = base.join("Photos");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&parent_photos).unwrap();

        let parent_secret = parent_photos.join("secret.png");
        let ws_doc = workspace.join("doc.md");
        let ws_img = workspace.join("ok.png");
        std::fs::write(&parent_secret, b"\x89PNGsecret").unwrap();
        std::fs::write(&ws_doc, b"# real doc").unwrap();
        std::fs::write(&ws_img, b"\x89PNGok").unwrap();

        let g = Grants::new();
        g.grant(&workspace);

        // Passing the granted workspace root itself as doc_path must NOT
        // treat its parent (`base`) as the document-adjacent directory.
        let err = read_doc_image_impl(
            &g,
            workspace.to_str().unwrap(),
            parent_secret.to_str().unwrap(),
        )
        .expect_err("directory doc_path must be rejected");
        assert!(
            err.contains("not a regular file"),
            "unexpected error for directory doc_path: {err}"
        );

        // Real document inside the granted workspace still reads workspace images,
        // and still cannot read images in the workspace's parent.
        let (bytes, mime) =
            read_doc_image_impl(&g, ws_doc.to_str().unwrap(), ws_img.to_str().unwrap()).unwrap();
        assert_eq!(bytes, b"\x89PNGok");
        assert_eq!(mime, "image/png");
        assert!(read_doc_image_impl(
            &g,
            ws_doc.to_str().unwrap(),
            parent_secret.to_str().unwrap()
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&base);
    }
}
