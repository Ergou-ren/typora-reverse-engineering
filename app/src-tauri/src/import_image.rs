//! Image import for paste/drop: copies image bytes into the document's
//! `assets/` folder with sanitization, dedupe and collision rules. This is
//! the only write path into `assets/`; it does not widen general grants.
use crate::{atomic_write_bytes, check_grant, percent_decode, Grants, IMAGE_EXTENSIONS};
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
}
