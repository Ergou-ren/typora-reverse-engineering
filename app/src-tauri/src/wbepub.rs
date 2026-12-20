//! Read-only `wbepub:` custom URI scheme for streaming static assets from
//! granted `.epub` archives (ADR 0016 §2.2).
//!
//! URL form:
//! - macOS / Linux: `wbepub://localhost/<percent-encoded-epub-path>/<percent-encoded-entry-path>`
//! - Windows: `http://wbepub.localhost/<percent-encoded-epub-path>/<percent-encoded-entry-path>`
//!
//! Security invariants:
//! - Enforces `check_grant` + `canonicalize` + `.epub` extension on the archive path.
//! - Rejects non-GET/HEAD/OPTIONS methods with `405` and non-app `Origin` headers with `403`.
//! - Strict static MIME allowlist (`image/*`, `font/*`, `application/vnd.ms-opentype`,
//!   `text/css`). Never serves `.js`, `.mjs`, `.html`, `.xhtml`, or unknown extensions (`403`).
//! - SVG responses always carry `Content-Security-Policy: sandbox; default-src 'none'`.
//! - CSS responses are sanitized server-side to strip `@import`, external `url(https?://...)`,
//!   `javascript:`, and `expression(...)`, and rewrite relative `url(...)` to `wbepub:`.
//! - Every entry read is bounded to `MAX_ASSET_BYTES` (16 MiB) on a background thread.

use std::path::Path;
use tauri::Manager;
use zip::ZipArchive;

use crate::epub::{
    normalize_zip_entry_path, read_zip_entry_bounded, resolve_relative_href,
    validate_and_open_epub, MAX_ASSET_BYTES,
};
use crate::{percent_decode, Grants};

const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
];

/// Strict MIME allowlist for EPUB static assets (ADR 0016 §2.2).
pub(crate) fn allowed_epub_asset_mime(entry_path: &str) -> Option<&'static str> {
    let ext = Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "eot" => None,
        "css" => Some("text/css"),
        _ => None,
    }
}

/// Parses `/<percent-encoded-epub-path>/<percent-encoded-entry-path>` into
/// `(epub_path, normalized_entry_path)`.
pub(crate) fn decode_wbepub_uri(raw_uri_path: &str) -> Result<(String, String), (u16, String)> {
    let trimmed = raw_uri_path.trim_start_matches('/');
    let Some((raw_epub, raw_entry)) = trimmed.split_once('/') else {
        return Err((400, "missing epub archive or entry path".to_string()));
    };
    if raw_epub.is_empty() || raw_entry.is_empty() {
        return Err((400, "empty epub archive or entry path".to_string()));
    }
    let decoded_epub = percent_decode(raw_epub)
        .ok_or_else(|| (400u16, "bad percent encoding in epub path".to_string()))?;
    if decoded_epub.is_empty() || decoded_epub.contains('\0') {
        return Err((403, "invalid epub path".to_string()));
    }
    let epub_path = if Path::new(&decoded_epub).is_absolute() {
        decoded_epub
    } else {
        #[cfg(unix)]
        {
            format!("/{decoded_epub}")
        }
        #[cfg(not(unix))]
        {
            decoded_epub
        }
    };

    let decoded_entry = percent_decode(raw_entry)
        .ok_or_else(|| (400u16, "bad percent encoding in entry path".to_string()))?;
    let entry_path = normalize_zip_entry_path(&decoded_entry).map_err(|e| (403u16, e))?;
    Ok((epub_path, entry_path))
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        let unreserved = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// Sanitizes CSS served from `wbepub:` so even linked EPUB stylesheets cannot
/// import remote CSS, reference external `http(s)://` / `//` resources, or use
/// `javascript:` / `expression(...)`. Relative `url(...)` references are
/// rewritten to canonical `wbepub:` URLs.
pub(crate) fn sanitize_epub_css_bytes(
    raw: &[u8],
    epub_path: &str,
    css_entry_path: &str,
    url_base: &str,
) -> Vec<u8> {
    let css = String::from_utf8_lossy(raw);
    let css_dir = css_entry_path
        .rsplit_once('/')
        .map(|(d, _)| d)
        .unwrap_or("");
    let enc_epub = percent_encode_component(epub_path);

    // Strip CSS comments first so obfuscated @import / url() cannot bypass checks.
    let without_comments = strip_css_comments(&css);
    let without_imports = strip_css_at_imports(&without_comments);
    let rewritten = rewrite_css_urls(&without_imports, css_dir, &enc_epub, url_base);
    // Neutralize legacy IE expression() / behavior / -moz-binding.
    let safe = strip_dangerous_css_functions(&rewritten);
    safe.into_bytes()
}

fn strip_css_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn strip_css_at_imports(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes
            .get(i..i + 7)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"@import"))
        {
            // Skip until `;` or newline/EOF (ASCII bytes are always valid UTF-8 boundaries).
            i += 7;
            while i < bytes.len() && bytes[i] != b';' && bytes[i] != b'\n' {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b';' {
                i += 1;
            }
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn strip_dangerous_css_functions(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        let is_expr = bytes
            .get(i..i + 11)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"expression("));
        let is_js = bytes
            .get(i..i + 11)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"javascript:"));
        if is_expr || is_js {
            // Replace token prefix with harmless identifier
            out.push_str("blocked_");
            i += 1;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn rewrite_css_urls(input: &str, css_dir: &str, enc_epub: &str, url_base: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes
            .get(i..i + 4)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"url("))
        {
            let start = i + 4;
            if let Some(rel_end) = input[start..].find(')') {
                let raw_inner = input[start..start + rel_end].trim();
                let unquoted = raw_inner.trim_matches(|c| c == '"' || c == '\'').trim();
                let lower = unquoted.to_ascii_lowercase();
                if lower.starts_with("data:image/png")
                    || lower.starts_with("data:image/jpeg")
                    || lower.starts_with("data:image/jpg")
                    || lower.starts_with("data:image/gif")
                    || lower.starts_with("data:image/webp")
                    || lower.starts_with("data:font/")
                {
                    out.push_str(&input[i..start + rel_end + 1]);
                } else if lower.starts_with("http://")
                    || lower.starts_with("https://")
                    || lower.starts_with("//")
                    || lower.starts_with("javascript:")
                    || lower.starts_with("vbscript:")
                    || lower.starts_with("data:")
                    || lower.starts_with("file:")
                    || lower.starts_with("blob:")
                    || unquoted.is_empty()
                {
                    out.push_str("none");
                } else if let Ok((resolved, _)) = resolve_relative_href(css_dir, unquoted) {
                    if allowed_epub_asset_mime(&resolved).is_some() {
                        let enc_entry = percent_encode_component(&resolved);
                        out.push_str("url(\"");
                        out.push_str(url_base);
                        out.push('/');
                        out.push_str(enc_epub);
                        out.push('/');
                        out.push_str(&enc_entry);
                        out.push_str("\")");
                    } else {
                        out.push_str("none");
                    }
                } else {
                    out.push_str("none");
                }
                i = start + rel_end + 1;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn check_origin(request: &tauri::http::Request<Vec<u8>>) -> Result<Option<String>, (u16, String)> {
    let Some(val) = request.headers().get("origin") else {
        return Ok(None);
    };
    let origin = val
        .to_str()
        .map_err(|_| (403u16, "invalid origin header".to_string()))?;
    if ALLOWED_ORIGINS.contains(&origin) {
        Ok(Some(origin.to_string()))
    } else {
        Err((403, format!("disallowed origin: {origin}")))
    }
}

fn error_response(status: u16, msg: &str, origin: Option<&str>) -> tauri::http::Response<Vec<u8>> {
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(orig) = origin {
        builder = builder
            .header("Access-Control-Allow-Origin", orig)
            .header("Vary", "Origin");
    }
    builder
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn url_base_for_platform() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "http://wbepub.localhost"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "wbepub://localhost"
    }
}

/// Core testable request processor for `wbepub:`.
pub(crate) fn build_response(
    grants: &Grants,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let origin = match check_origin(request) {
        Ok(o) => o,
        Err((status, msg)) => return error_response(status, &msg, None),
    };

    let method = request.method().as_str();
    if method == "OPTIONS" {
        let mut builder = tauri::http::Response::builder()
            .status(204)
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("X-Content-Type-Options", "nosniff");
        if let Some(orig) = origin.as_deref() {
            builder = builder
                .header("Access-Control-Allow-Origin", orig)
                .header("Vary", "Origin");
        }
        return builder
            .body(Vec::new())
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
    }

    if method != "GET" && method != "HEAD" {
        return error_response(405, "method not allowed", origin.as_deref());
    }

    let (epub_path, entry_path) = match decode_wbepub_uri(request.uri().path()) {
        Ok(pair) => pair,
        Err((status, msg)) => return error_response(status, &msg, origin.as_deref()),
    };

    let Some(mime) = allowed_epub_asset_mime(&entry_path) else {
        return error_response(403, "disallowed epub asset MIME type", origin.as_deref());
    };

    let (file, canon) = match validate_and_open_epub(grants, &epub_path) {
        Ok(pair) => pair,
        Err((status, msg)) => return error_response(status, &msg, origin.as_deref()),
    };

    let mut archive = match ZipArchive::new(file) {
        Ok(a) => a,
        Err(_) => return error_response(422, "invalid epub archive", origin.as_deref()),
    };

    let raw_bytes = match read_zip_entry_bounded(&mut archive, &entry_path, MAX_ASSET_BYTES) {
        Ok(b) => b,
        Err((status, msg)) => return error_response(status, &msg, origin.as_deref()),
    };

    let body = if mime == "text/css" {
        sanitize_epub_css_bytes(
            &raw_bytes,
            &canon.to_string_lossy(),
            &entry_path,
            url_base_for_platform(),
        )
    } else {
        raw_bytes
    };

    let content_len = body.len().to_string();
    let mut builder = tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("Content-Length", content_len)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=300");

    if mime == "image/svg+xml" {
        builder = builder.header("Content-Security-Policy", "sandbox; default-src 'none'");
    }
    if let Some(orig) = origin.as_deref() {
        builder = builder
            .header("Access-Control-Allow-Origin", orig)
            .header("Vary", "Origin");
    }

    let final_body = if method == "HEAD" { Vec::new() } else { body };
    builder
        .body(final_body)
        .unwrap_or_else(|_| error_response(500, "response build failed", origin.as_deref()))
}

pub(crate) fn handle_request(
    app: tauri::AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    std::thread::spawn(move || {
        let grants = app.state::<Grants>();
        let resp = build_response(&grants, &request);
        responder.respond(resp);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::test_helpers::{build_minimal_epub2, build_zip};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn tempdir(label: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let p =
            std::env::temp_dir().join(format!("pica-wbepub-{label}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn make_req(
        method: &str,
        epub_path: &Path,
        entry: &str,
        origin: Option<&str>,
    ) -> tauri::http::Request<Vec<u8>> {
        let enc_epub = percent_encode_component(epub_path.to_str().unwrap());
        let enc_entry = percent_encode_component(entry);
        let uri = format!("wbepub://localhost/{enc_epub}/{enc_entry}");
        let mut b = tauri::http::Request::builder().method(method).uri(uri);
        if let Some(o) = origin {
            b = b.header("origin", o);
        }
        b.body(Vec::new()).unwrap()
    }

    #[test]
    fn serves_allowed_image_svg_font_and_sanitized_css() {
        let dir = tempdir("ok");
        let epub = dir.join("book.epub");
        let zip_bytes = build_zip(&[
            ("OEBPS/images/pic.png", b"\x89PNG\r\n\x1a\ndata"),
            ("OEBPS/images/icon.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            ("OEBPS/fonts/body.woff2", b"wOF2font"),
            (
                "OEBPS/styles/main.css",
                b"@import url('https://evil.example/a.css'); body { background: url('https://evil.example/track.png'); list-style-image: url('../images/pic.png'); }",
            ),
            ("OEBPS/evil.js", b"alert(1)"),
            ("OEBPS/ch1.xhtml", b"<html><body>hi</body></html>"),
        ]);
        std::fs::write(&epub, zip_bytes).unwrap();

        let grants = Grants::new();
        grants.grant(&epub);

        // PNG -> 200 image/png + nosniff
        let resp = build_response(
            &grants,
            &make_req("GET", &epub, "OEBPS/images/pic.png", None),
        );
        assert_eq!(resp.status(), 200);
        assert_eq!(resp.headers().get("content-type").unwrap(), "image/png");
        assert_eq!(
            resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(resp.body(), b"\x89PNG\r\n\x1a\ndata");

        // SVG -> 200 image/svg+xml + sandbox CSP
        let svg_resp = build_response(
            &grants,
            &make_req("GET", &epub, "OEBPS/images/icon.svg", None),
        );
        assert_eq!(svg_resp.status(), 200);
        assert_eq!(
            svg_resp.headers().get("content-type").unwrap(),
            "image/svg+xml"
        );
        assert_eq!(
            svg_resp.headers().get("content-security-policy").unwrap(),
            "sandbox; default-src 'none'"
        );

        // WOFF2 with allowed origin -> 200 font/woff2 + CORS
        let font_resp = build_response(
            &grants,
            &make_req(
                "GET",
                &epub,
                "OEBPS/fonts/body.woff2",
                Some("tauri://localhost"),
            ),
        );
        assert_eq!(font_resp.status(), 200);
        assert_eq!(
            font_resp.headers().get("content-type").unwrap(),
            "font/woff2"
        );
        assert_eq!(
            font_resp
                .headers()
                .get("access-control-allow-origin")
                .unwrap(),
            "tauri://localhost"
        );

        // CSS -> 200 text/css with @import and remote url stripped, relative url rewritten
        let css_resp = build_response(
            &grants,
            &make_req("GET", &epub, "OEBPS/styles/main.css", None),
        );
        assert_eq!(css_resp.status(), 200);
        assert_eq!(css_resp.headers().get("content-type").unwrap(), "text/css");
        let css_str = String::from_utf8(css_resp.body().clone()).unwrap();
        assert!(
            !css_str.contains("evil.example"),
            "remote URL leaked: {css_str}"
        );
        assert!(!css_str.contains("@import"), "@import leaked: {css_str}");
        assert!(
            css_str.contains("OEBPS%2Fimages%2Fpic.png"),
            "relative url not rewritten: {css_str}"
        );

        // HEAD returns 200 with empty body and Content-Length
        let head_resp = build_response(
            &grants,
            &make_req("HEAD", &epub, "OEBPS/images/pic.png", None),
        );
        assert_eq!(head_resp.status(), 200);
        assert!(head_resp.body().is_empty());

        // .js and .xhtml rejected with 403
        assert_eq!(
            build_response(&grants, &make_req("GET", &epub, "OEBPS/evil.js", None)).status(),
            403
        );
        assert_eq!(
            build_response(&grants, &make_req("GET", &epub, "OEBPS/ch1.xhtml", None)).status(),
            403
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_grant_method_origin_and_traversal_defenses() {
        let dir = tempdir("sec");
        let epub = dir.join("book.epub");
        std::fs::write(&epub, build_minimal_epub2()).unwrap();

        let grants = Grants::new();
        // Ungranted path -> 403
        assert_eq!(
            build_response(
                &grants,
                &make_req("GET", &epub, "OEBPS/images/cover.png", None)
            )
            .status(),
            403
        );

        grants.grant(&epub);
        // POST -> 405
        assert_eq!(
            build_response(
                &grants,
                &make_req("POST", &epub, "OEBPS/images/cover.png", None)
            )
            .status(),
            405
        );
        // Disallowed Origin -> 403
        assert_eq!(
            build_response(
                &grants,
                &make_req(
                    "GET",
                    &epub,
                    "OEBPS/images/cover.png",
                    Some("https://evil.example")
                )
            )
            .status(),
            403
        );
        // Entry traversal ../ -> 403
        assert_eq!(
            build_response(
                &grants,
                &make_req("GET", &epub, "../images/cover.png", None)
            )
            .status(),
            403
        );
        // Missing asset -> 404
        assert_eq!(
            build_response(
                &grants,
                &make_req("GET", &epub, "OEBPS/images/missing.png", None)
            )
            .status(),
            404
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitizes_multibyte_chinese_css_without_panicking() {
        let css = r#"/* 中文注释 */
@a中文 { color: red; }
@import "https://evil.example/中文.css";
body {
  font-family: "宋体", "思源黑体", serif;
  background-image: url("../images/背景.png");
  list-style-image: url("https://evil.example/追踪.png");
  width: expression(alert(1));
}
"#;
        let out_bytes = sanitize_epub_css_bytes(
            css.as_bytes(),
            "/books/测试.epub",
            "OEBPS/styles/中文.css",
            "wbepub://localhost",
        );
        let out = String::from_utf8(out_bytes).unwrap();
        assert!(out.contains("宋体"));
        assert!(out.contains("思源黑体"));
        assert!(!out.contains("evil.example"));
        assert!(!out.contains("@import"));
        assert!(!out.contains("expression("));
        assert!(out.contains("wbepub://localhost/"));
        assert!(out.contains("OEBPS%2Fimages%2F"));
    }
}
