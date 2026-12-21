//! Streaming EPUB 2 / EPUB 3 parser and authorized chapter reader (ADR 0016).
//!
//! Security & memory invariants:
//! - Every path passes `check_grant` + `canonicalize` + re-check against `Grants`,
//!   and must resolve to an existing regular `.epub` file.
//! - Archive-internal paths are strictly normalized; `..` root escapes, leading
//!   `/`, backslashes `\`, and NUL bytes are rejected.
//! - Every ZIP entry read is bounded via `Read::take(limit + 1)` (never trusting
//!   declared ZIP header sizes alone) to defeat ZIP bombs:
//!   - XML metadata/OPF/NCX/Nav: <= 2 MiB
//!   - Single chapter XHTML: <= 4 MiB
//!   - Static asset (`wbepub:`): <= 16 MiB
//! - `META-INF/encryption.xml` is inspected; non-font-obfuscation encryption
//!   (DRM) is rejected with a clear error.
//! - Chapters are read on demand per `spine_index`; the whole book is never
//!   loaded into JS memory at once.

use quick_xml::escape::unescape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use tauri::State;
use zip::ZipArchive;

use crate::{check_grant, percent_decode, Grants};

pub(crate) const MAX_XML_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const MAX_CHAPTER_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;

const IDPF_FONT_OBFUSCATION: &str = "http://www.idpf.org/2008/embedding";
const ADOBE_FONT_OBFUSCATION: &str = "http://ns.adobe.com/pdf/enc#RC";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubBookMeta {
    pub path: String,
    pub title: String,
    pub authors: Vec<String>,
    pub language: Option<String>,
    pub identifier: Option<String>,
    pub cover_href: Option<String>,
    pub spine: Vec<EpubSpineItem>,
    pub toc: Vec<EpubTocItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubSpineItem {
    pub spine_index: usize,
    pub idref: String,
    pub href: String,
    pub media_type: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubTocItem {
    pub title: String,
    pub href: String,
    pub spine_index: Option<usize>,
    pub fragment: Option<String>,
    pub children: Vec<EpubTocItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpubChapterContent {
    pub spine_index: usize,
    pub href: String,
    pub media_type: String,
    pub xhtml: String,
}

#[derive(Debug, Clone)]
struct ManifestItem {
    href: String,
    media_type: String,
    properties: Vec<String>,
}

fn is_epub_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("epub"))
        .unwrap_or(false)
}

/// Validates grant containment, `.epub` extension (resolved through symlinks),
/// and regular-file status, then opens the archive file once.
pub(crate) fn validate_and_open_epub(
    grants: &Grants,
    path: &str,
) -> Result<(File, PathBuf), (u16, String)> {
    let checked = check_grant(grants, path).map_err(|e| (403u16, e))?;

    let canon = match checked.canonicalize() {
        Ok(c) => c,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if !is_epub_extension(&checked) {
                return Err((403, "only .epub files are allowed".to_string()));
            }
            return Err((404, format!("not found: {}", checked.display())));
        }
        Err(e) => return Err((403, format!("cannot access path: {e}"))),
    };

    if !grants.is_granted_pub(&canon) {
        return Err((
            403,
            "access denied: target outside granted path".to_string(),
        ));
    }
    if !is_epub_extension(&canon) {
        return Err((403, "only .epub files are allowed".to_string()));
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
    Ok((file, canon))
}

/// Normalizes a raw ZIP-internal entry path (rejecting leading `/`, backslashes,
/// NUL bytes, empty paths, and any `..` segment).
pub(crate) fn normalize_zip_entry_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.contains('\0') || raw.contains('\\') {
        return Err("invalid archive entry path".to_string());
    }
    if raw.starts_with('/') {
        return Err("absolute archive entry path is not allowed".to_string());
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in raw.split('/') {
        match seg {
            "" | "." => continue,
            ".." => return Err("path traversal outside archive is not allowed".to_string()),
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return Err("empty archive entry path".to_string());
    }
    Ok(parts.join("/"))
}

/// Resolves a relative href inside an EPUB against `base_dir` (which is a
/// normalized directory prefix like `""` or `"OEBPS/text"`).
/// Returns `(normalized_entry_path, optional_fragment)`.
pub(crate) fn resolve_relative_href(
    base_dir: &str,
    href: &str,
) -> Result<(String, Option<String>), String> {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\\') {
        return Err("invalid epub href".to_string());
    }
    // Reject URL schemes like http:, https:, javascript:, file:, etc.
    if let Some(colon) = trimmed.find(':') {
        let before = &trimmed[..colon];
        if !before.is_empty()
            && !before.contains('/')
            && !before.contains('#')
            && !before.contains('?')
        {
            return Err("external or scheme href is not an archive path".to_string());
        }
    }
    let (without_frag, fragment) = match trimmed.split_once('#') {
        Some((p, f)) => (
            p,
            if f.is_empty() {
                None
            } else {
                Some(f.to_string())
            },
        ),
        None => (trimmed, None),
    };
    let path_only = without_frag
        .split_once('?')
        .map(|(p, _)| p)
        .unwrap_or(without_frag);
    if path_only.is_empty() {
        return Err("href has no path component".to_string());
    }
    if path_only.starts_with('/') {
        return Err("absolute href inside epub is not allowed".to_string());
    }
    let decoded = percent_decode(path_only).unwrap_or_else(|| path_only.to_string());
    if decoded.contains('\0') || decoded.contains('\\') || decoded.starts_with('/') {
        return Err("invalid decoded epub href".to_string());
    }

    let mut stack: Vec<String> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir
            .split('/')
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect()
    };

    for seg in decoded.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                if stack.pop().is_none() {
                    return Err("relative href escapes epub archive root".to_string());
                }
            }
            other => stack.push(other.to_string()),
        }
    }
    if stack.is_empty() {
        return Err("resolved epub href is empty".to_string());
    }
    Ok((stack.join("/"), fragment))
}

fn entry_dir(entry_path: &str) -> &str {
    match entry_path.rsplit_once('/') {
        Some((dir, _)) => dir,
        None => "",
    }
}

/// Reads a single entry from `archive` with a strict uncompressed byte cap.
/// Never trusts the ZIP header's declared size alone (`take(max_bytes + 1)`).
pub(crate) fn read_zip_entry_bounded<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    entry_path: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, (u16, String)> {
    let normalized = normalize_zip_entry_path(entry_path).map_err(|e| (403u16, e))?;
    let entry = archive
        .by_name(&normalized)
        .map_err(|_| (404u16, format!("archive entry not found: {normalized}")))?;
    if entry.is_dir() {
        return Err((403, format!("archive entry is a directory: {normalized}")));
    }
    if entry.size() > max_bytes as u64 {
        return Err((
            413,
            format!("archive entry exceeds maximum allowed size ({max_bytes} bytes): {normalized}"),
        ));
    }
    let cap = (entry.size() as usize).min(max_bytes);
    let mut buf = Vec::with_capacity(cap);
    entry
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| {
            (
                500u16,
                format!("failed reading archive entry {normalized}: {e}"),
            )
        })?;
    if buf.len() > max_bytes {
        return Err((
            413,
            format!("archive entry exceeds maximum allowed size ({max_bytes} bytes): {normalized}"),
        ));
    }
    Ok(buf)
}

fn read_zip_text_bounded<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    entry_path: &str,
    max_bytes: usize,
) -> Result<String, (u16, String)> {
    let bytes = read_zip_entry_bounded(archive, entry_path, max_bytes)?;
    let s = String::from_utf8(bytes)
        .map_err(|_| (422u16, format!("entry is not valid UTF-8: {entry_path}")))?;
    Ok(s.strip_prefix('\u{feff}').unwrap_or(&s).to_string())
}

fn attr_value(e: &BytesStart<'_>, local_name: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.local_name().as_ref() == local_name {
            let raw: &str = attr.value.as_ref();
            return Some(
                unescape(raw)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| raw.to_string()),
            );
        }
    }
    None
}

fn check_encryption_xml<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<(), String> {
    let xml = match read_zip_text_bounded(archive, "META-INF/encryption.xml", MAX_XML_BYTES) {
        Ok(s) => s,
        Err((404, _)) => return Ok(()),
        Err((_, msg)) => return Err(msg),
    };

    let mut reader = Reader::from_str(&xml);
    let mut in_encrypted_data = false;
    let mut current_algo: Option<String> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => match e.name().local_name().as_ref() {
                "EncryptedData" => {
                    in_encrypted_data = true;
                    current_algo = None;
                }
                "EncryptionMethod" if in_encrypted_data => {
                    current_algo = attr_value(e, "Algorithm");
                }
                _ => {}
            },
            Ok(Event::Empty(ref e)) => {
                if in_encrypted_data && e.name().local_name().as_ref() == "EncryptionMethod" {
                    current_algo = attr_value(e, "Algorithm");
                }
            }
            Ok(Event::End(ref e)) => {
                if e.name().local_name().as_ref() == "EncryptedData" && in_encrypted_data {
                    let allowed = matches!(
                        current_algo.as_deref(),
                        Some(IDPF_FONT_OBFUSCATION) | Some(ADOBE_FONT_OBFUSCATION)
                    );
                    if !allowed {
                        return Err("DRM-encrypted EPUB files are not supported".to_string());
                    }
                    in_encrypted_data = false;
                    current_algo = None;
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("invalid META-INF/encryption.xml: {e}")),
            _ => {}
        }
    }
    Ok(())
}

fn parse_container_opf_path(container_xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(container_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if e.name().local_name().as_ref() == "rootfile" {
                    if let Some(full_path) = attr_value(e, "full-path") {
                        return normalize_zip_entry_path(full_path.trim());
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("invalid META-INF/container.xml: {e}")),
            _ => {}
        }
    }
    Err("META-INF/container.xml is missing rootfile full-path".to_string())
}

struct ParsedOpf {
    title: Option<String>,
    authors: Vec<String>,
    language: Option<String>,
    identifier: Option<String>,
    cover_meta_id: Option<String>,
    manifest: HashMap<String, ManifestItem>,
    spine_idrefs: Vec<String>,
    spine_toc_id: Option<String>,
}

fn parse_opf(opf_xml: &str, opf_dir: &str) -> Result<ParsedOpf, String> {
    let mut reader = Reader::from_str(opf_xml);
    let mut in_metadata = false;
    let mut in_manifest = false;
    let mut in_spine = false;
    let mut current_dc: Option<&'static str> = None;
    let mut dc_buf = String::new();

    let mut title: Option<String> = None;
    let mut authors: Vec<String> = Vec::new();
    let mut seen_authors: HashSet<String> = HashSet::new();
    let mut language: Option<String> = None;
    let mut identifier: Option<String> = None;
    let mut cover_meta_id: Option<String> = None;
    let mut manifest: HashMap<String, ManifestItem> = HashMap::new();
    let mut spine_idrefs: Vec<String> = Vec::new();
    let mut spine_toc_id: Option<String> = None;

    let mut handle_item = |e: &BytesStart<'_>| -> Result<(), String> {
        let Some(id) = attr_value(e, "id") else {
            return Ok(());
        };
        let Some(raw_href) = attr_value(e, "href") else {
            return Ok(());
        };
        let (href, _) = resolve_relative_href(opf_dir, &raw_href)?;
        let media_type = attr_value(e, "media-type").unwrap_or_default();
        let properties = attr_value(e, "properties")
            .map(|p| p.split_whitespace().map(ToString::to_string).collect())
            .unwrap_or_default();
        manifest.insert(
            id,
            ManifestItem {
                href,
                media_type,
                properties,
            },
        );
        Ok(())
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => match e.name().local_name().as_ref() {
                "metadata" => in_metadata = true,
                "manifest" => in_manifest = true,
                "spine" => {
                    in_spine = true;
                    if let Some(toc) = attr_value(e, "toc") {
                        if !toc.trim().is_empty() {
                            spine_toc_id = Some(toc.trim().to_string());
                        }
                    }
                }
                "title" if in_metadata => {
                    current_dc = Some("title");
                    dc_buf.clear();
                }
                "creator" if in_metadata => {
                    current_dc = Some("creator");
                    dc_buf.clear();
                }
                "language" if in_metadata => {
                    current_dc = Some("language");
                    dc_buf.clear();
                }
                "identifier" if in_metadata => {
                    current_dc = Some("identifier");
                    dc_buf.clear();
                }
                "meta" if in_metadata => {
                    if attr_value(e, "name").as_deref() == Some("cover") {
                        if let Some(content) = attr_value(e, "content") {
                            let c = content.trim();
                            if !c.is_empty() {
                                cover_meta_id = Some(c.to_string());
                            }
                        }
                    }
                }
                "item" if in_manifest => handle_item(e)?,
                "itemref" if in_spine => {
                    if let Some(idref) = attr_value(e, "idref") {
                        let r = idref.trim();
                        if !r.is_empty() {
                            spine_idrefs.push(r.to_string());
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(ref e)) => match e.name().local_name().as_ref() {
                "meta" if in_metadata => {
                    if attr_value(e, "name").as_deref() == Some("cover") {
                        if let Some(content) = attr_value(e, "content") {
                            let c = content.trim();
                            if !c.is_empty() {
                                cover_meta_id = Some(c.to_string());
                            }
                        }
                    }
                }
                "item" if in_manifest => handle_item(e)?,
                "itemref" if in_spine => {
                    if let Some(idref) = attr_value(e, "idref") {
                        let r = idref.trim();
                        if !r.is_empty() {
                            spine_idrefs.push(r.to_string());
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Text(ref t)) => {
                if current_dc.is_some() {
                    let raw: &str = t.as_ref();
                    let text = unescape(raw)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw.to_string());
                    dc_buf.push_str(&text);
                }
            }
            Ok(Event::CData(ref c)) => {
                if current_dc.is_some() {
                    let text: &str = c.as_ref();
                    dc_buf.push_str(text);
                }
            }
            Ok(Event::End(ref e)) => match e.name().local_name().as_ref() {
                "metadata" => {
                    in_metadata = false;
                    current_dc = None;
                }
                "manifest" => in_manifest = false,
                "spine" => in_spine = false,
                "title" | "creator" | "language" | "identifier" if in_metadata => {
                    let val = dc_buf.trim().to_string();
                    if !val.is_empty() {
                        match current_dc {
                            Some("title") if title.is_none() => title = Some(val),
                            Some("creator") => {
                                if seen_authors.insert(val.clone()) {
                                    authors.push(val);
                                }
                            }
                            Some("language") if language.is_none() => language = Some(val),
                            Some("identifier") if identifier.is_none() => identifier = Some(val),
                            _ => {}
                        }
                    }
                    current_dc = None;
                    dc_buf.clear();
                }
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("invalid OPF XML: {e}")),
            _ => {}
        }
    }

    Ok(ParsedOpf {
        title,
        authors,
        language,
        identifier,
        cover_meta_id,
        manifest,
        spine_idrefs,
        spine_toc_id,
    })
}

fn parse_ncx_toc(
    ncx_xml: &str,
    ncx_dir: &str,
    href_to_spine: &HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    struct NavPointBuilder {
        title: String,
        href: String,
        spine_index: Option<usize>,
        fragment: Option<String>,
        children: Vec<EpubTocItem>,
    }

    let mut reader = Reader::from_str(ncx_xml);
    let mut in_nav_map = false;
    let mut in_nav_label = false;
    let mut in_text = false;
    let mut text_buf = String::new();
    let mut stack: Vec<NavPointBuilder> = Vec::new();
    let mut roots: Vec<EpubTocItem> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => match e.name().local_name().as_ref() {
                "navMap" => in_nav_map = true,
                "navPoint" if in_nav_map => {
                    stack.push(NavPointBuilder {
                        title: String::new(),
                        href: String::new(),
                        spine_index: None,
                        fragment: None,
                        children: Vec::new(),
                    });
                }
                "navLabel" if !stack.is_empty() => in_nav_label = true,
                "text" if in_nav_label => {
                    in_text = true;
                    text_buf.clear();
                }
                "content" if !stack.is_empty() => {
                    if let Some(src) = attr_value(e, "src") {
                        if let Ok((norm, frag)) = resolve_relative_href(ncx_dir, &src) {
                            if let Some(top) = stack.last_mut() {
                                top.spine_index = href_to_spine.get(&norm).copied();
                                top.href = norm;
                                top.fragment = frag;
                            }
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(ref e)) => {
                if !stack.is_empty() && e.name().local_name().as_ref() == "content" {
                    if let Some(src) = attr_value(e, "src") {
                        if let Ok((norm, frag)) = resolve_relative_href(ncx_dir, &src) {
                            if let Some(top) = stack.last_mut() {
                                top.spine_index = href_to_spine.get(&norm).copied();
                                top.href = norm;
                                top.fragment = frag;
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(ref t)) if in_text => {
                let raw: &str = t.as_ref();
                let s = unescape(raw)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| raw.to_string());
                text_buf.push_str(&s);
            }
            Ok(Event::CData(ref c)) if in_text => {
                let s: &str = c.as_ref();
                text_buf.push_str(s);
            }
            Ok(Event::End(ref e)) => match e.name().local_name().as_ref() {
                "navMap" => in_nav_map = false,
                "navLabel" => {
                    in_nav_label = false;
                    in_text = false;
                }
                "text" if in_text => {
                    in_text = false;
                    if let Some(top) = stack.last_mut() {
                        if top.title.is_empty() {
                            top.title = collapse_ws(&text_buf);
                        }
                    }
                    text_buf.clear();
                }
                "navPoint" => {
                    if let Some(done) = stack.pop() {
                        let item = EpubTocItem {
                            title: done.title,
                            href: done.href,
                            spine_index: done.spine_index,
                            fragment: done.fragment,
                            children: done.children,
                        };
                        if let Some(parent) = stack.last_mut() {
                            parent.children.push(item);
                        } else {
                            roots.push(item);
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    roots
}

fn parse_nav_toc(
    nav_xml: &str,
    nav_dir: &str,
    href_to_spine: &HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    struct LiBuilder {
        title: String,
        href: String,
        spine_index: Option<usize>,
        fragment: Option<String>,
        children: Vec<EpubTocItem>,
    }

    let mut reader = Reader::from_str(nav_xml);
    let mut in_toc_nav = false;
    let mut nav_depth = 0usize;
    let mut li_stack: Vec<LiBuilder> = Vec::new();
    let mut in_label = false; // inside <a> or <span> of the current <li>
    let mut label_tag: Option<String> = None;
    let mut label_buf = String::new();
    let mut roots: Vec<EpubTocItem> = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let name = e.name().local_name();
                let local = name.as_ref();
                if local == "nav" {
                    if in_toc_nav {
                        nav_depth += 1;
                    } else {
                        let epub_type = attr_value(e, "type").unwrap_or_default();
                        let role = attr_value(e, "role").unwrap_or_default();
                        let is_toc = epub_type.split_whitespace().any(|t| t == "toc")
                            || role.split_whitespace().any(|r| r == "doc-toc");
                        if is_toc {
                            in_toc_nav = true;
                            nav_depth = 1;
                        }
                    }
                    continue;
                }
                if !in_toc_nav {
                    continue;
                }
                match local {
                    "li" => {
                        li_stack.push(LiBuilder {
                            title: String::new(),
                            href: String::new(),
                            spine_index: None,
                            fragment: None,
                            children: Vec::new(),
                        });
                    }
                    "a" if !li_stack.is_empty() && !in_label => {
                        if let Some(top) = li_stack.last_mut() {
                            if top.href.is_empty() {
                                if let Some(raw_href) = attr_value(e, "href") {
                                    if let Ok((norm, frag)) =
                                        resolve_relative_href(nav_dir, &raw_href)
                                    {
                                        top.spine_index = href_to_spine.get(&norm).copied();
                                        top.href = norm;
                                        top.fragment = frag;
                                    }
                                }
                            }
                        }
                        in_label = true;
                        label_tag = Some("a".to_string());
                        label_buf.clear();
                    }
                    "span"
                        if !li_stack.is_empty()
                            && !in_label
                            && li_stack.last().is_some_and(|top| top.title.is_empty()) =>
                    {
                        in_label = true;
                        label_tag = Some("span".to_string());
                        label_buf.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref t)) if in_toc_nav && in_label => {
                let raw: &str = t.as_ref();
                let s = unescape(raw)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| raw.to_string());
                label_buf.push_str(&s);
            }
            Ok(Event::CData(ref c)) if in_toc_nav && in_label => {
                let s: &str = c.as_ref();
                label_buf.push_str(s);
            }
            Ok(Event::End(ref e)) => {
                let name = e.name().local_name();
                let local = name.as_ref();
                if local == "nav" && in_toc_nav {
                    nav_depth = nav_depth.saturating_sub(1);
                    if nav_depth == 0 {
                        break;
                    }
                    continue;
                }
                if !in_toc_nav {
                    continue;
                }
                if in_label && label_tag.as_deref() == Some(local) {
                    if let Some(top) = li_stack.last_mut() {
                        if top.title.is_empty() {
                            top.title = collapse_ws(&label_buf);
                        }
                    }
                    in_label = false;
                    label_tag = None;
                    label_buf.clear();
                } else if local == "li" {
                    if let Some(done) = li_stack.pop() {
                        if !done.title.is_empty() || !done.children.is_empty() {
                            let item = EpubTocItem {
                                title: done.title,
                                href: done.href,
                                spine_index: done.spine_index,
                                fragment: done.fragment,
                                children: done.children,
                            };
                            if let Some(parent) = li_stack.last_mut() {
                                parent.children.push(item);
                            } else {
                                roots.push(item);
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    roots
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn collect_spine_titles(items: &[EpubTocItem], out: &mut HashMap<usize, String>) {
    for item in items {
        if let Some(idx) = item.spine_index {
            if !item.title.is_empty() {
                out.entry(idx).or_insert_with(|| item.title.clone());
            }
        }
        collect_spine_titles(&item.children, out);
    }
}

/// Core EPUB metadata/spine/TOC parser operating on any seekable reader.
pub(crate) fn parse_epub_archive<R: Read + std::io::Seek>(
    reader: R,
    display_path: &str,
) -> Result<EpubBookMeta, String> {
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("invalid EPUB archive: {e}"))?;
    check_encryption_xml(&mut archive)?;

    let container_xml =
        read_zip_text_bounded(&mut archive, "META-INF/container.xml", MAX_XML_BYTES)
            .map_err(|(_, msg)| format!("missing or invalid META-INF/container.xml: {msg}"))?;
    let opf_path = parse_container_opf_path(&container_xml)?;
    let opf_dir = entry_dir(&opf_path).to_string();
    let opf_xml = read_zip_text_bounded(&mut archive, &opf_path, MAX_XML_BYTES)
        .map_err(|(_, msg)| format!("failed reading OPF {opf_path}: {msg}"))?;
    let parsed = parse_opf(&opf_xml, &opf_dir)?;

    // Resolve cover image href: EPUB 3 cover-image property first, else EPUB 2 meta cover id.
    let cover_href = parsed
        .manifest
        .values()
        .find(|item| item.properties.iter().any(|p| p == "cover-image"))
        .map(|item| item.href.clone())
        .or_else(|| {
            parsed
                .cover_meta_id
                .as_ref()
                .and_then(|id| parsed.manifest.get(id))
                .map(|item| item.href.clone())
        });

    // Build spine items and href -> spine_index map.
    let mut spine: Vec<EpubSpineItem> = Vec::new();
    let mut href_to_spine: HashMap<String, usize> = HashMap::new();
    for idref in &parsed.spine_idrefs {
        if let Some(item) = parsed.manifest.get(idref) {
            let spine_index = spine.len();
            href_to_spine
                .entry(item.href.clone())
                .or_insert(spine_index);
            spine.push(EpubSpineItem {
                spine_index,
                idref: idref.clone(),
                href: item.href.clone(),
                media_type: item.media_type.clone(),
                title: String::new(),
            });
        }
    }
    if spine.is_empty() {
        return Err("EPUB spine contains no readable chapters".to_string());
    }

    // Parse TOC: EPUB 3 Nav preferred, fallback to EPUB 2 NCX.
    let nav_href = parsed
        .manifest
        .values()
        .find(|item| item.properties.iter().any(|p| p == "nav"))
        .map(|item| item.href.clone());

    let mut toc = Vec::new();
    if let Some(href) = nav_href {
        if let Ok(nav_xml) = read_zip_text_bounded(&mut archive, &href, MAX_XML_BYTES) {
            toc = parse_nav_toc(&nav_xml, entry_dir(&href), &href_to_spine);
        }
    }
    if toc.is_empty() {
        let ncx_href = parsed
            .spine_toc_id
            .as_ref()
            .and_then(|id| parsed.manifest.get(id))
            .map(|item| item.href.clone())
            .or_else(|| {
                parsed
                    .manifest
                    .values()
                    .find(|item| {
                        item.media_type
                            .eq_ignore_ascii_case("application/x-dtbncx+xml")
                    })
                    .map(|item| item.href.clone())
            });
        if let Some(href) = ncx_href {
            if let Ok(ncx_xml) = read_zip_text_bounded(&mut archive, &href, MAX_XML_BYTES) {
                toc = parse_ncx_toc(&ncx_xml, entry_dir(&href), &href_to_spine);
            }
        }
    }

    let mut spine_titles: HashMap<usize, String> = HashMap::new();
    collect_spine_titles(&toc, &mut spine_titles);
    for item in &mut spine {
        if let Some(t) = spine_titles.get(&item.spine_index) {
            item.title = t.clone();
        }
    }

    let fallback_title = Path::new(display_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("EPUB")
        .to_string();

    Ok(EpubBookMeta {
        path: display_path.to_string(),
        title: parsed.title.unwrap_or(fallback_title),
        authors: parsed.authors,
        language: parsed.language,
        identifier: parsed.identifier,
        cover_href,
        spine,
        toc,
    })
}

/// Reads a single chapter XHTML on demand by `spine_index`.
pub(crate) fn read_epub_chapter_from_archive<R: Read + std::io::Seek>(
    reader: R,
    display_path: &str,
    spine_index: usize,
) -> Result<EpubChapterContent, String> {
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("invalid EPUB archive: {e}"))?;
    check_encryption_xml(&mut archive)?;

    let container_xml =
        read_zip_text_bounded(&mut archive, "META-INF/container.xml", MAX_XML_BYTES)
            .map_err(|(_, msg)| format!("missing or invalid META-INF/container.xml: {msg}"))?;
    let opf_path = parse_container_opf_path(&container_xml)?;
    let opf_dir = entry_dir(&opf_path).to_string();
    let opf_xml = read_zip_text_bounded(&mut archive, &opf_path, MAX_XML_BYTES)
        .map_err(|(_, msg)| format!("failed reading OPF {opf_path}: {msg}"))?;
    let parsed = parse_opf(&opf_xml, &opf_dir)?;

    let mut spine_items: Vec<&ManifestItem> = Vec::new();
    for idref in &parsed.spine_idrefs {
        if let Some(item) = parsed.manifest.get(idref) {
            spine_items.push(item);
        }
    }
    let target = spine_items.get(spine_index).ok_or_else(|| {
        format!(
            "spine index {spine_index} out of range (book {display_path} has {} chapters)",
            spine_items.len()
        )
    })?;

    let xhtml = read_zip_text_bounded(&mut archive, &target.href, MAX_CHAPTER_BYTES)
        .map_err(|(_, msg)| msg)?;

    Ok(EpubChapterContent {
        spine_index,
        href: target.href.clone(),
        media_type: target.media_type.clone(),
        xhtml,
    })
}

#[cfg(test)]
pub(crate) fn epub_open_checked(grants: &Grants, path: &str) -> Result<EpubBookMeta, String> {
    let (file, canon) = validate_and_open_epub(grants, path).map_err(|(_, msg)| msg)?;
    let canon_str = canon.to_string_lossy().to_string();
    parse_epub_archive(file, &canon_str)
}

#[cfg(test)]
pub(crate) fn epub_read_chapter_checked(
    grants: &Grants,
    path: &str,
    spine_index: usize,
) -> Result<EpubChapterContent, String> {
    let (file, canon) = validate_and_open_epub(grants, path).map_err(|(_, msg)| msg)?;
    let canon_str = canon.to_string_lossy().to_string();
    read_epub_chapter_from_archive(file, &canon_str, spine_index)
}

#[tauri::command]
pub async fn epub_open(grants: State<'_, Grants>, path: String) -> Result<EpubBookMeta, String> {
    let (file, canon) = validate_and_open_epub(&grants, &path).map_err(|(_, msg)| msg)?;
    let canon_str = canon.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || parse_epub_archive(file, &canon_str))
        .await
        .map_err(|e| format!("epub_open task failed: {e}"))?
}

#[tauri::command]
pub async fn epub_read_chapter(
    grants: State<'_, Grants>,
    path: String,
    spine_index: usize,
) -> Result<EpubChapterContent, String> {
    let (file, canon) = validate_and_open_epub(&grants, &path).map_err(|(_, msg)| msg)?;
    let canon_str = canon.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        read_epub_chapter_from_archive(file, &canon_str, spine_index)
    })
    .await
    .map_err(|e| format!("epub_read_chapter task failed: {e}"))?
}

#[cfg(test)]
pub(crate) mod test_helpers {
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    pub fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, data) in entries {
                writer.start_file(*name, opts).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    pub fn build_minimal_epub2() -> Vec<u8> {
        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>EPUB 2 Sample Book</dc:title>
    <dc:creator>Ada Lovelace</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="uid">urn:uuid:epub2-sample</dc:identifier>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>"#;
        let ncx = br#"<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>Chapter 1: Intro</text></navLabel>
      <content src="text/ch1.xhtml"/>
      <navPoint id="np1a" playOrder="2">
        <navLabel><text>Section 1.1</text></navLabel>
        <content src="text/ch1.xhtml#sec-1-1"/>
      </navPoint>
    </navPoint>
    <navPoint id="np2" playOrder="3">
      <navLabel><text>Chapter 2: Deep Dive</text></navLabel>
      <content src="text/ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>"#;
        let ch1 = br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 1</h1><p>Hello EPUB 2</p></body></html>"#;
        let ch2 = br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 2</h1><p>Second chapter</p></body></html>"#;
        let png = b"\x89PNG\r\n\x1a\nfake-png-bytes";
        let css = b"body { color: #222; background: url('../images/cover.png'); }";
        build_zip(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", container),
            ("OEBPS/content.opf", opf),
            ("OEBPS/toc.ncx", ncx),
            ("OEBPS/text/ch1.xhtml", ch1),
            ("OEBPS/text/ch2.xhtml", ch2),
            ("OEBPS/images/cover.png", png),
            ("OEBPS/styles/book.css", css),
        ])
    }

    pub fn build_minimal_epub3() -> Vec<u8> {
        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;
        let opf = br#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>EPUB 3 Modern Guide</dc:title>
    <dc:creator>Grace Hopper</dc:creator>
    <dc:creator>Alan Turing</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="pub-id">isbn:9780000000001</dc:identifier>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="img/cover.webp" media-type="image/webp" properties="cover-image"/>
    <item id="c1" href="chapters/01.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="chapters/02.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
  </spine>
</package>"#;
        let nav = br#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc">
    <ol>
      <li>
        <a href="chapters/01.xhtml">Part One</a>
        <ol>
          <li><a href="chapters/01.xhtml#details">Details</a></li>
        </ol>
      </li>
      <li><a href="chapters/02.xhtml">Part Two</a></li>
    </ol>
  </nav>
</body>
</html>"#;
        let c1 = br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1 id="details">Part One</h1></body></html>"#;
        let c2 =
            br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Part Two</h1></body></html>"#;
        build_zip(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", container),
            ("OPS/package.opf", opf),
            ("OPS/nav.xhtml", nav),
            ("OPS/chapters/01.xhtml", c1),
            ("OPS/chapters/02.xhtml", c2),
            ("OPS/img/cover.webp", b"RIFFxxxxWEBP"),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::test_helpers::*;
    use super::*;
    use std::io::Cursor;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn tempdir(label: &str) -> PathBuf {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!("pica-epub-{label}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn parses_epub2_ncx_metadata_spine_toc_and_chapters() {
        let bytes = build_minimal_epub2();
        let meta = parse_epub_archive(Cursor::new(&bytes), "/books/sample2.epub").unwrap();
        assert_eq!(meta.title, "EPUB 2 Sample Book");
        assert_eq!(meta.authors, vec!["Ada Lovelace"]);
        assert_eq!(meta.language.as_deref(), Some("zh-CN"));
        assert_eq!(meta.identifier.as_deref(), Some("urn:uuid:epub2-sample"));
        assert_eq!(meta.cover_href.as_deref(), Some("OEBPS/images/cover.png"));
        assert_eq!(meta.spine.len(), 2);
        assert_eq!(meta.spine[0].href, "OEBPS/text/ch1.xhtml");
        assert_eq!(meta.spine[0].title, "Chapter 1: Intro");
        assert_eq!(meta.spine[1].title, "Chapter 2: Deep Dive");

        assert_eq!(meta.toc.len(), 2);
        assert_eq!(meta.toc[0].spine_index, Some(0));
        assert_eq!(meta.toc[0].children.len(), 1);
        assert_eq!(meta.toc[0].children[0].title, "Section 1.1");
        assert_eq!(meta.toc[0].children[0].fragment.as_deref(), Some("sec-1-1"));
        assert_eq!(meta.toc[0].children[0].spine_index, Some(0));

        let ch0 =
            read_epub_chapter_from_archive(Cursor::new(&bytes), "/books/sample2.epub", 0).unwrap();
        assert_eq!(ch0.spine_index, 0);
        assert_eq!(ch0.href, "OEBPS/text/ch1.xhtml");
        assert!(ch0.xhtml.contains("Hello EPUB 2"));
        assert!(
            read_epub_chapter_from_archive(Cursor::new(&bytes), "/books/sample2.epub", 5).is_err()
        );
    }

    #[test]
    fn parses_epub3_nav_metadata_spine_and_nested_toc() {
        let bytes = build_minimal_epub3();
        let meta = parse_epub_archive(Cursor::new(&bytes), "/books/sample3.epub").unwrap();
        assert_eq!(meta.title, "EPUB 3 Modern Guide");
        assert_eq!(meta.authors, vec!["Grace Hopper", "Alan Turing"]);
        assert_eq!(meta.language.as_deref(), Some("en"));
        assert_eq!(meta.cover_href.as_deref(), Some("OPS/img/cover.webp"));
        assert_eq!(meta.spine.len(), 2);
        assert_eq!(meta.spine[0].title, "Part One");
        assert_eq!(meta.spine[1].title, "Part Two");

        assert_eq!(meta.toc.len(), 2);
        assert_eq!(meta.toc[0].title, "Part One");
        assert_eq!(meta.toc[0].children.len(), 1);
        assert_eq!(meta.toc[0].children[0].title, "Details");
        assert_eq!(meta.toc[0].children[0].fragment.as_deref(), Some("details"));
        assert_eq!(meta.toc[0].children[0].spine_index, Some(0));
    }

    #[test]
    fn rejects_traversal_absolute_and_backslash_entry_paths() {
        assert!(normalize_zip_entry_path("../secret.txt").is_err());
        assert!(normalize_zip_entry_path("OEBPS/../../secret.txt").is_err());
        assert!(normalize_zip_entry_path("/etc/passwd").is_err());
        assert!(normalize_zip_entry_path("OEBPS\\text\\ch1.xhtml").is_err());
        assert!(resolve_relative_href("OEBPS/text", "../../../outside.png").is_err());
        assert!(resolve_relative_href("OEBPS/text", "https://evil.example/a.png").is_err());
        assert_eq!(
            resolve_relative_href("OEBPS/text", "../images/pic%201.png#top").unwrap(),
            (
                "OEBPS/images/pic 1.png".to_string(),
                Some("top".to_string())
            )
        );
    }

    #[test]
    fn rejects_drm_encryption_xml_but_allows_idpf_font_obfuscation() {
        let drm_xml = br#"<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
  </enc:EncryptedData>
</encryption>"#;
        let container =
            br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#;
        let opf = br#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>DRM</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#;
        let drm_zip = build_zip(&[
            ("META-INF/container.xml", container),
            ("META-INF/encryption.xml", drm_xml),
            ("content.opf", opf),
            ("c1.xhtml", b"<html><body>secret</body></html>"),
        ]);
        let err = parse_epub_archive(Cursor::new(&drm_zip), "/drm.epub").unwrap_err();
        assert!(err.contains("DRM"), "unexpected error: {err}");

        // IDPF font obfuscation must be allowed.
        let font_obf = br#"<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
  </enc:EncryptedData>
</encryption>"#;
        let ok_zip = build_zip(&[
            ("META-INF/container.xml", container),
            ("META-INF/encryption.xml", font_obf),
            ("content.opf", opf),
            ("c1.xhtml", b"<html><body>ok</body></html>"),
        ]);
        assert!(parse_epub_archive(Cursor::new(&ok_zip), "/obf.epub").is_ok());
    }

    #[test]
    fn rejects_oversized_zip_bomb_chapter() {
        // Compress a 5 MiB repetitive chapter (tiny compressed payload, exceeds 4 MiB cap).
        let huge_chapter = vec![b'A'; MAX_CHAPTER_BYTES + 1024];
        let container =
            br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#;
        let opf = br#"<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Bomb</dc:title></metadata><manifest><item id="c1" href="bomb.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#;
        let zip_bytes = build_zip(&[
            ("META-INF/container.xml", container),
            ("content.opf", opf),
            ("bomb.xhtml", &huge_chapter),
        ]);
        let err =
            read_epub_chapter_from_archive(Cursor::new(&zip_bytes), "/bomb.epub", 0).unwrap_err();
        assert!(
            err.contains("exceeds maximum allowed size"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn enforces_grant_and_epub_extension_on_filesystem() {
        let dir = tempdir("grants");
        let book = dir.join("book.epub");
        let txt = dir.join("notes.txt");
        std::fs::write(&book, build_minimal_epub2()).unwrap();
        std::fs::write(&txt, b"plain").unwrap();

        let grants = Grants::new();
        // Ungranted epub rejected
        assert!(epub_open_checked(&grants, book.to_str().unwrap()).is_err());

        // Grant dir: epub allowed, non-epub rejected
        grants.grant(&dir);
        let meta = epub_open_checked(&grants, book.to_str().unwrap()).unwrap();
        assert_eq!(meta.title, "EPUB 2 Sample Book");
        let ch = epub_read_chapter_checked(&grants, book.to_str().unwrap(), 0).unwrap();
        assert!(ch.xhtml.contains("Hello EPUB 2"));
        assert!(epub_open_checked(&grants, txt.to_str().unwrap()).is_err());
        assert!(epub_open_checked(&grants, dir.to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validates_committed_clean_room_epub_fixtures_and_security_defenses() {
        let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("fixtures")
            .join("epub");

        // 1. EPUB 3 CJK fixture: nested Nav TOC, PNG/SVG figures, FTS5 plain-text extraction.
        let epub3_path = fixture_dir.join("sample-epub3-cjk.epub");
        let epub3_file = File::open(&epub3_path).expect("open sample-epub3-cjk.epub");
        let meta3 = parse_epub_archive(epub3_file, epub3_path.to_str().unwrap()).unwrap();
        assert_eq!(meta3.title, "分布式系统设计与工程笔记");
        assert_eq!(meta3.spine.len(), 4);
        assert_eq!(meta3.toc.len(), 4);
        assert_eq!(meta3.toc[0].children.len(), 2);
        assert_eq!(
            meta3.toc[0].children[0].fragment.as_deref(),
            Some("sec-rsm")
        );

        let extracted3 = crate::metadata::epub_search::extract_epub_chapters_from_reader(
            File::open(&epub3_path).unwrap(),
            epub3_path.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(extracted3.len(), 4);
        assert!(extracted3[0].text.contains("分布式共识算法"));
        assert!(extracted3[3].text.contains("pica-epub3-acceptance-token"));

        // 2. EPUB 2 NCX fixture: OPF 2.0 + nested navMap backward compatibility.
        let epub2_path = fixture_dir.join("sample-epub2-ncx.epub");
        let meta2 = parse_epub_archive(
            File::open(&epub2_path).expect("open sample-epub2-ncx.epub"),
            epub2_path.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(meta2.title, "EPUB 2 Classic Compatibility Guide");
        assert_eq!(meta2.spine.len(), 2);
        assert_eq!(meta2.toc.len(), 2);
        assert_eq!(meta2.toc[0].children.len(), 1);
        assert_eq!(
            meta2.toc[0].children[0].fragment.as_deref(),
            Some("ncx-sec")
        );

        let extracted2 = crate::metadata::epub_search::extract_epub_chapters_from_reader(
            File::open(&epub2_path).unwrap(),
            epub2_path.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(extracted2.len(), 2);
        assert!(extracted2[1].text.contains("pica-epub2-ncx-token"));

        // 3. Security regression fixture: CSS sanitization strips @import/remote url,
        //    FTS5 extraction strips <script>/<style>, and traversal paths are rejected.
        let sec_path = fixture_dir.join("security-malicious.epub");
        let meta_sec = parse_epub_archive(
            File::open(&sec_path).expect("open security-malicious.epub"),
            sec_path.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(meta_sec.spine.len(), 1);

        let mut sec_zip = ZipArchive::new(File::open(&sec_path).unwrap()).unwrap();
        let raw_css =
            read_zip_entry_bounded(&mut sec_zip, "OEBPS/styles/evil.css", MAX_ASSET_BYTES).unwrap();
        let clean_css = String::from_utf8(crate::wbepub::sanitize_epub_css_bytes(
            &raw_css,
            sec_path.to_str().unwrap(),
            "OEBPS/styles/evil.css",
            "wbepub://localhost",
        ))
        .unwrap();
        assert!(!clean_css.contains("@import"));
        assert!(!clean_css.contains("example.invalid"));
        assert!(clean_css.contains(".safe-note"));

        assert!(normalize_zip_entry_path("../../../../etc/passwd").is_err());

        let extracted_sec = crate::metadata::epub_search::extract_epub_chapters_from_reader(
            File::open(&sec_path).unwrap(),
            sec_path.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(extracted_sec.len(), 1);
        assert!(extracted_sec[0]
            .text
            .contains("Benign body text must remain readable"));
        assert!(!extracted_sec[0].text.contains("__picaPwn"));
        assert!(!extracted_sec[0].text.contains("inline-tracker.png"));
    }
}
