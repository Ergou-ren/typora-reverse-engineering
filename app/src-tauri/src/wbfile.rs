//! Read-only `wbfile:` custom URI scheme for streaming granted PDF files with
//! HTTP `Range` support (ADR 0009 §2.2).
//!
//! URL form: `wbfile://localhost/<percent-encoded absolute path>`.
//!
//! Security & HTTP invariants:
//! - Only paths passing `check_grant` (and resolving via canonicalization to an
//!   existing regular `.pdf` file inside a granted path) are served.
//! - Ungranted paths, `..` traversal escapes, non-PDF files, directories, and
//!   symlinks resolving to non-PDF or ungranted targets return `403`.
//! - Missing granted `.pdf` files return `404`.
//! - Read-only: only `GET`, `HEAD`, and CORS preflight `OPTIONS` (for app
//!   origins) are permitted; other methods return `405`.
//! - Supports a single byte range (`Range: bytes=a-b`, `bytes=a-`, or
//!   `bytes=-n` per RFC 9110 §14.1.2). Multi-range headers (`bytes=0-1, 2-3`),
//!   malformed syntax, and unsatisfiable ranges return `416` with
//!   `Content-Range: bytes */<len>`.
//! - Range reads execute in a background thread using `seek` + bounded `take`
//!   so large PDFs are never loaded entirely into memory.

use std::fs::File;
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;
use tauri::Manager;

use crate::{check_grant, percent_decode, Grants};

const CONTENT_TYPE_PDF: &str = "application/pdf";
const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
];

/// Parsed inclusive byte range `[start, end]` resolved against a file length.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    pub fn len(self) -> u64 {
        self.end - self.start + 1
    }
}

/// Parses a single HTTP `Range` header value against `file_len` (RFC 9110 §14.1.2).
///
/// Supported single-range forms:
/// - `bytes=a-b` (clamps `b` to `file_len - 1` when `a < file_len <= b`)
/// - `bytes=a-` (from `a` through `file_len - 1`)
/// - `bytes=-n` (last `n` bytes; `n == 0` is unsatisfiable)
///
/// Rejects multiple ranges (comma-separated), non-`bytes` units, malformed
/// numbers, inverted ranges (`a > b`), empty files (`file_len == 0`), and
/// ranges starting at or beyond `file_len`.
pub(crate) fn parse_single_range(header: &str, file_len: u64) -> Result<ByteRange, String> {
    let trimmed = header.trim();
    let Some((prefix, rest)) = trimmed.split_at_checked(6) else {
        return Err("range unit must be bytes=".to_string());
    };
    if !prefix.eq_ignore_ascii_case("bytes=") {
        return Err("range unit must be bytes=".to_string());
    }
    let spec = rest.trim();
    if spec.is_empty() || spec.contains(',') {
        return Err("only a single byte range is supported".to_string());
    }
    let (start_str, end_str) = spec
        .split_once('-')
        .ok_or_else(|| "missing '-' in byte range".to_string())?;
    if end_str.contains('-') {
        return Err("unexpected extra '-' in byte range".to_string());
    }

    let start_opt = parse_optional_u64(start_str)?;
    let end_opt = parse_optional_u64(end_str)?;

    if file_len == 0 {
        return Err("empty file has no satisfiable byte range".to_string());
    }

    match (start_opt, end_opt) {
        (Some(start), Some(end)) => {
            if start > end {
                return Err("range start exceeds end".to_string());
            }
            if start >= file_len {
                return Err("range start beyond EOF".to_string());
            }
            Ok(ByteRange {
                start,
                end: end.min(file_len - 1),
            })
        }
        (Some(start), None) => {
            if start >= file_len {
                return Err("range start beyond EOF".to_string());
            }
            Ok(ByteRange {
                start,
                end: file_len - 1,
            })
        }
        (None, Some(suffix_len)) => {
            if suffix_len == 0 {
                return Err("zero-length suffix range".to_string());
            }
            let start = file_len.saturating_sub(suffix_len);
            Ok(ByteRange {
                start,
                end: file_len - 1,
            })
        }
        (None, None) => Err("empty byte range bounds".to_string()),
    }
}

fn parse_optional_u64(s: &str) -> Result<Option<u64>, String> {
    if s.is_empty() {
        return Ok(None);
    }
    if !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err("non-digit in byte range".to_string());
    }
    s.parse::<u64>()
        .map(Some)
        .map_err(|_| "byte range overflow".to_string())
}

fn is_pdf_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

/// Decodes `wbfile://localhost/<percent-encoded absolute path>` into a path
/// string. Returns `400` on malformed percent-encoding and `403` on empty or
/// NUL-containing paths.
pub(crate) fn decode_wbfile_path(raw_uri_path: &str) -> Result<String, (u16, String)> {
    let trimmed = raw_uri_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Err((403, "empty path".to_string()));
    }
    let decoded =
        percent_decode(trimmed).ok_or_else(|| (400u16, "bad percent encoding".to_string()))?;
    if decoded.is_empty() || decoded.contains('\0') {
        return Err((403, "invalid path".to_string()));
    }
    if Path::new(&decoded).is_absolute() {
        return Ok(decoded);
    }
    // The frontend encodes the absolute path; if a leading slash was consumed
    // as the URL path separator on Unix, restore it.
    #[cfg(unix)]
    {
        Ok(format!("/{decoded}"))
    }
    #[cfg(not(unix))]
    {
        Ok(decoded)
    }
}

/// Validates grant containment and `.pdf` extension (resolved through symlinks)
/// and opens the file once. Returns `(open_file, file_len)` or `(status, msg)`.
pub(crate) fn validate_and_open_pdf(
    grants: &Grants,
    path: &str,
) -> Result<(File, u64), (u16, String)> {
    let checked = check_grant(grants, path).map_err(|e| (403u16, e))?;

    let canon = match checked.canonicalize() {
        Ok(c) => c,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if !is_pdf_extension(&checked) {
                return Err((403, "only .pdf files are allowed".to_string()));
            }
            return Err((404, format!("not found: {}", checked.display())));
        }
        Err(e) => return Err((403, format!("cannot access path: {e}"))),
    };

    // Re-check grants on the canonicalized target so no symlink can escape.
    if !grants.is_granted_pub(&canon) {
        return Err((
            403,
            "access denied: target outside granted path".to_string(),
        ));
    }
    if !is_pdf_extension(&canon) {
        return Err((403, "only .pdf files are allowed".to_string()));
    }

    let file = File::open(&canon).map_err(|e| match e.kind() {
        ErrorKind::NotFound => (404u16, format!("not found: {}", canon.display())),
        _ => (403u16, format!("open failed: {e}")),
    })?;
    let meta = file
        .metadata()
        .map_err(|e| (500u16, format!("stat failed: {e}")))?;
    if !meta.is_file() {
        return Err((403, "target is not a regular file".to_string()));
    }
    Ok((file, meta.len()))
}

/// Seeks to `range.start` and reads only `[range.start, range.end]` inclusive.
pub(crate) fn read_file_range(
    file: &mut File,
    range: ByteRange,
) -> Result<Vec<u8>, std::io::Error> {
    let len = usize::try_from(range.len())
        .map_err(|_| std::io::Error::new(ErrorKind::InvalidInput, "range exceeds memory size"))?;
    file.seek(SeekFrom::Start(range.start))?;
    let mut buf = Vec::with_capacity(len);
    file.take(range.len()).read_to_end(&mut buf)?;
    Ok(buf)
}

fn allowed_cors_origin(request: &tauri::http::Request<Vec<u8>>) -> Option<String> {
    let origin = request.headers().get("origin")?.to_str().ok()?;
    if ALLOWED_ORIGINS.contains(&origin) {
        Some(origin.to_string())
    } else {
        None
    }
}

fn apply_cors_headers(
    mut builder: tauri::http::response::Builder,
    origin: Option<&str>,
) -> tauri::http::response::Builder {
    builder = builder.header(
        "Access-Control-Expose-Headers",
        "Accept-Ranges, Content-Range, Content-Length",
    );
    if let Some(orig) = origin {
        builder = builder
            .header("Access-Control-Allow-Origin", orig)
            .header("Vary", "Origin");
    }
    builder
}

fn error_response(
    status: u16,
    msg: &str,
    origin: Option<&str>,
    content_range: Option<&str>,
) -> tauri::http::Response<Vec<u8>> {
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", "text/plain")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(cr) = content_range {
        builder = builder
            .header("Content-Range", cr)
            .header("Accept-Ranges", "bytes");
    }
    builder = apply_cors_headers(builder, origin);
    builder.body(msg.as_bytes().to_vec()).unwrap()
}

/// Core synchronous request handler (executed on a background thread by
/// `handle_request`, and called directly by unit tests).
pub(crate) fn serve_request(
    grants: &Grants,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let origin = allowed_cors_origin(request);
    let method = request.method().as_str();

    if method == "OPTIONS" {
        if request.headers().contains_key("origin") && origin.is_none() {
            return error_response(403, "origin not allowed", None, None);
        }
        let builder = apply_cors_headers(
            tauri::http::Response::builder()
                .status(204)
                .header("Access-Control-Allow-Methods", "GET, HEAD")
                .header("Access-Control-Allow-Headers", "Range")
                .header("Access-Control-Max-Age", "600"),
            origin.as_deref(),
        );
        return builder.body(Vec::new()).unwrap();
    }

    if method != "GET" && method != "HEAD" {
        return error_response(
            405,
            "method not allowed: wbfile is read-only",
            origin.as_deref(),
            None,
        );
    }

    let path = match decode_wbfile_path(request.uri().path()) {
        Ok(p) => p,
        Err((status, msg)) => return error_response(status, &msg, origin.as_deref(), None),
    };

    let (mut file, file_len) = match validate_and_open_pdf(grants, &path) {
        Ok(pair) => pair,
        Err((status, msg)) => return error_response(status, &msg, origin.as_deref(), None),
    };

    let range_header = match request.headers().get("range") {
        None => None,
        Some(v) => match v.to_str() {
            Ok(s) => Some(s),
            Err(_) => {
                let cr = format!("bytes */{file_len}");
                return error_response(
                    416,
                    "invalid Range header encoding",
                    origin.as_deref(),
                    Some(&cr),
                );
            }
        },
    };

    if let Some(raw_range) = range_header {
        let range = match parse_single_range(raw_range, file_len) {
            Ok(r) => r,
            Err(msg) => {
                let cr = format!("bytes */{file_len}");
                return error_response(416, &msg, origin.as_deref(), Some(&cr));
            }
        };

        let body = if method == "HEAD" {
            Vec::new()
        } else {
            match read_file_range(&mut file, range) {
                Ok(b) => b,
                Err(e) => {
                    return error_response(
                        500,
                        &format!("read range: {e}"),
                        origin.as_deref(),
                        None,
                    );
                }
            }
        };

        let (content_len, content_range) = if method == "HEAD" {
            (
                range.len(),
                format!("bytes {}-{}/{file_len}", range.start, range.end),
            )
        } else if body.is_empty() {
            let cr = format!("bytes */{file_len}");
            return error_response(416, "range beyond EOF", origin.as_deref(), Some(&cr));
        } else {
            let actual_end = range.start + (body.len() as u64) - 1;
            (
                body.len() as u64,
                format!("bytes {}-{actual_end}/{file_len}", range.start),
            )
        };

        let builder = apply_cors_headers(
            tauri::http::Response::builder()
                .status(206)
                .header("Content-Type", CONTENT_TYPE_PDF)
                .header("Content-Range", content_range)
                .header("Content-Length", content_len.to_string())
                .header("Accept-Ranges", "bytes")
                .header("X-Content-Type-Options", "nosniff"),
            origin.as_deref(),
        );
        return builder.body(body).unwrap();
    }

    // No Range header: return 200 with the whole file (empty body on HEAD).
    let body = if method == "HEAD" {
        Vec::new()
    } else {
        let mut buf = Vec::with_capacity(usize::try_from(file_len).unwrap_or(0));
        if let Err(e) = file.read_to_end(&mut buf) {
            return error_response(500, &format!("read file: {e}"), origin.as_deref(), None);
        }
        buf
    };
    let content_len = if method == "HEAD" {
        file_len
    } else {
        body.len() as u64
    };
    let builder = apply_cors_headers(
        tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", CONTENT_TYPE_PDF)
            .header("Content-Length", content_len.to_string())
            .header("Accept-Ranges", "bytes")
            .header("X-Content-Type-Options", "nosniff"),
        origin.as_deref(),
    );
    builder.body(body).unwrap()
}

pub(crate) fn handle_request(
    app: tauri::AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    // Use Tokio's bounded blocking pool instead of spawning an OS thread per
    // range request during fast PDF scrolling.
    drop(tauri::async_runtime::spawn_blocking(move || {
        let grants = app.state::<Grants>();
        let response = serve_request(&grants, &request);
        responder.respond(response);
    }));
}

#[cfg(test)]
fn encode_path_for_url(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut out = String::with_capacity(raw.len() * 2);
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    format!("wbfile://localhost/{out}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn testdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "wb-wbfile-test-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap()
    }

    fn make_req(method: &str, url: &str, range: Option<&str>) -> tauri::http::Request<Vec<u8>> {
        let mut b = tauri::http::Request::builder().method(method).uri(url);
        if let Some(r) = range {
            b = b.header("Range", r);
        }
        b.body(Vec::new()).unwrap()
    }

    // ---- Range header parser tests ----

    #[test]
    fn range_parse_bounded_valid_and_clamped() {
        assert_eq!(
            parse_single_range("bytes=0-0", 100).unwrap(),
            ByteRange { start: 0, end: 0 }
        );
        assert_eq!(
            parse_single_range("bytes=0-9", 100).unwrap(),
            ByteRange { start: 0, end: 9 }
        );
        assert_eq!(
            parse_single_range("bytes=50-99", 100).unwrap(),
            ByteRange { start: 50, end: 99 }
        );
        // End beyond EOF clamps to file_len - 1 per RFC 9110 §14.1.2.
        assert_eq!(
            parse_single_range("bytes=90-500", 100).unwrap(),
            ByteRange { start: 90, end: 99 }
        );
        assert_eq!(
            parse_single_range("BYTES=0-65535", 128).unwrap(),
            ByteRange { start: 0, end: 127 }
        );
    }

    #[test]
    fn range_parse_open_ended_and_suffix() {
        assert_eq!(
            parse_single_range("bytes=25-", 100).unwrap(),
            ByteRange { start: 25, end: 99 }
        );
        assert_eq!(
            parse_single_range("bytes=99-", 100).unwrap(),
            ByteRange { start: 99, end: 99 }
        );
        assert_eq!(
            parse_single_range("bytes=-10", 100).unwrap(),
            ByteRange { start: 90, end: 99 }
        );
        // Suffix larger than file returns entire file.
        assert_eq!(
            parse_single_range("bytes=-500", 100).unwrap(),
            ByteRange { start: 0, end: 99 }
        );
    }

    #[test]
    fn range_parse_invalid_and_unsatisfiable() {
        for bad in [
            "",
            "items=0-10",
            "bytes=",
            "bytes=-",
            "bytes=-0",
            "bytes=10-5",
            "bytes=100-110",
            "bytes=100-",
            "bytes=0-10, 20-30",
            "bytes=0-10-20",
            "bytes=abc-def",
            "bytes=+0-10",
            "bytes=0-+10",
            "bytes=0- 10",
            "bytes=99999999999999999999999999-100",
            // Non-ASCII strings where byte offset 6 falls mid-UTF-8 character
            "b字节=0-10",
            "éééé=0-10",
            "字节=0-10",
        ] {
            assert!(
                parse_single_range(bad, 100).is_err(),
                "expected error for Range header {bad:?}"
            );
        }
        // Empty file has no satisfiable range.
        assert!(parse_single_range("bytes=0-0", 0).is_err());
        assert!(parse_single_range("bytes=0-", 0).is_err());
        assert!(parse_single_range("bytes=-1", 0).is_err());
    }

    // ---- Permission, extension, symlink, and traversal tests ----

    #[test]
    fn permissions_extensions_symlinks_traversal_and_missing() {
        let root = testdir("perms");
        let ws = root.join("ws");
        let outside = root.join("outside");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let granted_pdf = ws.join("Paper.PDF");
        let granted_txt = ws.join("notes.txt");
        let outside_pdf = outside.join("secret.pdf");
        let subdir_pdf = ws.join("sub.pdf");
        std::fs::write(&granted_pdf, b"%PDF-1.7 hello").unwrap();
        std::fs::write(&granted_txt, b"plain text").unwrap();
        std::fs::write(&outside_pdf, b"%PDF-1.7 secret").unwrap();
        std::fs::create_dir_all(&subdir_pdf).unwrap();

        let grants = Grants::new();
        grants.grant(&ws);

        // Granted .PDF (case-insensitive) -> 200
        let ok_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&granted_pdf), None),
        );
        assert_eq!(ok_res.status(), 200);
        assert_eq!(
            ok_res.headers().get("Content-Type").unwrap(),
            CONTENT_TYPE_PDF
        );
        assert_eq!(ok_res.body(), b"%PDF-1.7 hello");

        // Ungranted .pdf -> 403
        let ungranted = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&outside_pdf), None),
        );
        assert_eq!(ungranted.status(), 403);

        // Granted non-PDF -> 403
        let non_pdf = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&granted_txt), None),
        );
        assert_eq!(non_pdf.status(), 403);

        // Directory named *.pdf inside granted dir -> 403
        let dir_pdf = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&subdir_pdf), None),
        );
        assert_eq!(dir_pdf.status(), 403);

        // `..` traversal escaping workspace -> 403
        let traversal = ws.join("../outside/secret.pdf");
        let trav_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&traversal), None),
        );
        assert_eq!(trav_res.status(), 403);

        // `..` after non-existent component -> 403
        let bogus_trav = ws.join("nonexist/../../outside/secret.pdf");
        let bogus_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&bogus_trav), None),
        );
        assert_eq!(bogus_res.status(), 403);

        // Missing .pdf inside granted dir -> 404
        let missing_pdf = ws.join("missing.pdf");
        let missing_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&missing_pdf), None),
        );
        assert_eq!(missing_res.status(), 404);

        // Missing non-PDF inside granted dir -> 403
        let missing_txt = ws.join("missing.txt");
        let missing_txt_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&missing_txt), None),
        );
        assert_eq!(missing_txt_res.status(), 403);

        // Missing .pdf outside granted dir -> 403 (must not leak existence)
        let missing_outside = outside.join("nope.pdf");
        let missing_out_res = serve_request(
            &grants,
            &make_req("GET", &encode_path_for_url(&missing_outside), None),
        );
        assert_eq!(missing_out_res.status(), 403);

        // Read-only enforcement: POST/PUT/DELETE rejected with 405
        for method in ["POST", "PUT", "DELETE"] {
            let res = serve_request(
                &grants,
                &make_req(method, &encode_path_for_url(&granted_pdf), None),
            );
            assert_eq!(res.status(), 405, "{method} must be rejected");
        }

        #[cfg(unix)]
        {
            // Symlink named .pdf pointing to non-PDF inside workspace -> 403
            let link_to_txt = ws.join("evil.pdf");
            std::os::unix::fs::symlink(&granted_txt, &link_to_txt).unwrap();
            let res = serve_request(
                &grants,
                &make_req("GET", &encode_path_for_url(&link_to_txt), None),
            );
            assert_eq!(res.status(), 403, "symlink to non-PDF must be 403");

            // Symlink named .pdf pointing to ungranted PDF outside workspace -> 403
            let link_outside = ws.join("escape.pdf");
            std::os::unix::fs::symlink(&outside_pdf, &link_outside).unwrap();
            let res = serve_request(
                &grants,
                &make_req("GET", &encode_path_for_url(&link_outside), None),
            );
            assert_eq!(res.status(), 403, "symlink outside workspace must be 403");

            // Symlink inside workspace pointing to granted PDF inside workspace -> 200
            let link_ok = ws.join("alias.pdf");
            std::os::unix::fs::symlink(&granted_pdf, &link_ok).unwrap();
            let res = serve_request(
                &grants,
                &make_req("GET", &encode_path_for_url(&link_ok), None),
            );
            assert_eq!(res.status(), 200, "symlink to granted PDF must succeed");
            assert_eq!(res.body(), b"%PDF-1.7 hello");
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    // ---- Byte-exact Range serving tests ----

    #[test]
    fn range_serving_start_middle_end_beyond_eof_and_416() {
        let dir = testdir("ranges");
        let pdf = dir.join("sample with spaces.pdf");
        let payload: Vec<u8> = (0u8..=255).cycle().take(1000).collect();
        std::fs::write(&pdf, &payload).unwrap();

        let grants = Grants::new();
        grants.grant(&dir);
        let url = encode_path_for_url(&pdf);

        // No Range -> 200 + whole file + Accept-Ranges: bytes
        let full = serve_request(&grants, &make_req("GET", &url, None));
        assert_eq!(full.status(), 200);
        assert_eq!(full.headers().get("Accept-Ranges").unwrap(), "bytes");
        assert_eq!(full.headers().get("Content-Length").unwrap(), "1000");
        assert_eq!(full.body(), &payload);

        // HEAD without Range -> 200, empty body, full Content-Length
        let head = serve_request(&grants, &make_req("HEAD", &url, None));
        assert_eq!(head.status(), 200);
        assert_eq!(head.headers().get("Content-Length").unwrap(), "1000");
        assert!(head.body().is_empty());

        // Start of file
        let r_start = serve_request(&grants, &make_req("GET", &url, Some("bytes=0-99")));
        assert_eq!(r_start.status(), 206);
        assert_eq!(
            r_start.headers().get("Content-Range").unwrap(),
            "bytes 0-99/1000"
        );
        assert_eq!(r_start.headers().get("Content-Length").unwrap(), "100");
        assert_eq!(r_start.headers().get("Accept-Ranges").unwrap(), "bytes");
        assert_eq!(r_start.body(), &payload[0..100]);

        // Middle of file
        let r_mid = serve_request(&grants, &make_req("GET", &url, Some("bytes=300-499")));
        assert_eq!(r_mid.status(), 206);
        assert_eq!(
            r_mid.headers().get("Content-Range").unwrap(),
            "bytes 300-499/1000"
        );
        assert_eq!(r_mid.body(), &payload[300..500]);

        // Exact end of file
        let r_end = serve_request(&grants, &make_req("GET", &url, Some("bytes=950-999")));
        assert_eq!(r_end.status(), 206);
        assert_eq!(
            r_end.headers().get("Content-Range").unwrap(),
            "bytes 950-999/1000"
        );
        assert_eq!(r_end.body(), &payload[950..1000]);

        // End beyond EOF clamps to EOF (common pdf.js chunk request)
        let r_clamp = serve_request(&grants, &make_req("GET", &url, Some("bytes=900-5000")));
        assert_eq!(r_clamp.status(), 206);
        assert_eq!(
            r_clamp.headers().get("Content-Range").unwrap(),
            "bytes 900-999/1000"
        );
        assert_eq!(r_clamp.headers().get("Content-Length").unwrap(), "100");
        assert_eq!(r_clamp.body(), &payload[900..1000]);

        // Open-ended and suffix ranges
        let r_open = serve_request(&grants, &make_req("GET", &url, Some("bytes=990-")));
        assert_eq!(r_open.status(), 206);
        assert_eq!(r_open.body(), &payload[990..1000]);

        let r_suffix = serve_request(&grants, &make_req("GET", &url, Some("bytes=-16")));
        assert_eq!(r_suffix.status(), 206);
        assert_eq!(
            r_suffix.headers().get("Content-Range").unwrap(),
            "bytes 984-999/1000"
        );
        assert_eq!(r_suffix.body(), &payload[984..1000]);

        // Start at/beyond EOF -> 416 with Content-Range: bytes */1000
        let r_oob = serve_request(&grants, &make_req("GET", &url, Some("bytes=1000-1010")));
        assert_eq!(r_oob.status(), 416);
        assert_eq!(
            r_oob.headers().get("Content-Range").unwrap(),
            "bytes */1000"
        );

        // Multi-range and malformed -> 416
        for bad in ["bytes=0-10, 20-30", "bytes=50-10", "invalid"] {
            let r_bad = serve_request(&grants, &make_req("GET", &url, Some(bad)));
            assert_eq!(r_bad.status(), 416, "expected 416 for {bad}");
            assert_eq!(
                r_bad.headers().get("Content-Range").unwrap(),
                "bytes */1000"
            );
        }

        // Non-ASCII Range header bytes must return 416 without panicking
        let non_ascii_req = tauri::http::Request::builder()
            .method("GET")
            .uri(&url)
            .header(
                "Range",
                tauri::http::HeaderValue::from_bytes("b字节=0-10".as_bytes()).unwrap(),
            )
            .body(Vec::new())
            .unwrap();
        let non_ascii_res = serve_request(&grants, &non_ascii_req);
        assert_eq!(non_ascii_res.status(), 416);
        assert_eq!(
            non_ascii_res.headers().get("Content-Range").unwrap(),
            "bytes */1000"
        );

        // Malformed percent-encoding -> 400
        let bad_enc = serve_request(
            &grants,
            &make_req("GET", "wbfile://localhost/%2Fbad%2", None),
        );
        assert_eq!(bad_enc.status(), 400);

        // CORS preflight: app origin allowed (204), foreign origin rejected (403)
        let preflight_ok = tauri::http::Request::builder()
            .method("OPTIONS")
            .uri(&url)
            .header("Origin", "tauri://localhost")
            .body(Vec::new())
            .unwrap();
        let preflight_ok_res = serve_request(&grants, &preflight_ok);
        assert_eq!(preflight_ok_res.status(), 204);
        assert_eq!(
            preflight_ok_res
                .headers()
                .get("Access-Control-Allow-Origin")
                .unwrap(),
            "tauri://localhost"
        );
        assert_eq!(
            preflight_ok_res
                .headers()
                .get("Access-Control-Allow-Headers")
                .unwrap(),
            "Range"
        );

        let preflight_bad = tauri::http::Request::builder()
            .method("OPTIONS")
            .uri(&url)
            .header("Origin", "https://evil.example")
            .body(Vec::new())
            .unwrap();
        assert_eq!(serve_request(&grants, &preflight_bad).status(), 403);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Manual/acceptance verification helper: writes a real 200 MiB PDF and
    /// reads only the first 64 KiB via `serve_request`, confirming the response
    /// is bounded to 64 KiB without loading the full 200 MiB file.
    /// Run with:
    ///   cargo test wbfile::tests::measure_200mb_first_64kb_range -- --ignored --nocapture
    #[test]
    #[ignore]
    fn measure_200mb_first_64kb_range() {
        let dir = testdir("200mb");
        let pdf = dir.join("big.pdf");
        let total_bytes: u64 = 200 * 1024 * 1024;
        {
            let mut f = File::create(&pdf).unwrap();
            let header = b"%PDF-1.7\n";
            f.write_all(header).unwrap();
            let block = vec![b'A'; 1024 * 1024];
            f.write_all(&block[header.len()..]).unwrap();
            for _ in 1..200 {
                f.write_all(&block).unwrap();
            }
            f.sync_all().unwrap();
        }
        assert_eq!(std::fs::metadata(&pdf).unwrap().len(), total_bytes);

        let grants = Grants::new();
        grants.grant(&dir);
        let url = encode_path_for_url(&pdf);

        let req = make_req("GET", &url, Some("bytes=0-65535"));
        let res = serve_request(&grants, &req);

        assert_eq!(res.status(), 206);
        assert_eq!(res.body().len(), 65_536);
        assert_eq!(&res.body()[..9], b"%PDF-1.7\n");
        assert_eq!(
            res.headers().get("Content-Range").unwrap(),
            &format!("bytes 0-65535/{total_bytes}")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
