// Card-area snapshots for the shelf (ADR 0004 §2.9). macOS uses
// WKWebView.takeSnapshotWithConfiguration; other platforms return an error
// and the frontend falls back to the type-icon tile.
#![cfg(target_os = "macos")]

use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSDictionary, NSError};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

/// Captures a rect (logical CSS px, relative to the webview's top-left) of
/// the main webview and returns PNG bytes. Never blocks the caller's UI:
/// the completion handler runs on the main thread and forwards the result
/// over a channel that a blocking task waits on.
#[tauri::command]
pub async fn snapshot_rect(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<tauri::ipc::Response, String> {
    if w < 1.0 || h < 1.0 {
        return Err("snapshot rect too small".to_string());
    }
    eprintln!("[snapshot] rect x={x} y={y} w={w} h={h}");
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    window
        .with_webview(move |webview| unsafe {
            let ptr = webview.inner();
            let wk: &WKWebView = &*(ptr as *const WKWebView);
            let mtm = objc2_foundation::MainThreadMarker::new().expect("main thread");
            let config = WKSnapshotConfiguration::new(mtm);
            config.setRect(CGRect {
                origin: CGPoint { x, y },
                size: CGSize {
                    width: w,
                    height: h,
                },
            });
            let handler = block2::RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let result = if !error.is_null() {
                    let err = &*error;
                    let desc = err.localizedDescription();
                    eprintln!(
                        "[snapshot] NSError domain={} code={} desc={}",
                        err.domain(),
                        err.code(),
                        desc
                    );
                    Err(format!("snapshot error: {desc}"))
                } else if image.is_null() {
                    eprintln!("[snapshot] completion fired with null image");
                    Err("snapshot returned no image".to_string())
                } else {
                    png_bytes(&*image)
                };
                if let Ok(ref bytes) = result {
                    eprintln!("[snapshot] captured {} bytes", bytes.len());
                } else if let Err(ref e) = result {
                    eprintln!("[snapshot] failed: {e}");
                }
                let _ = tx.send(result);
            });
            wk.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler);
        })
        .map_err(|e| format!("with_webview: {e}"))?;
    let result = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("join: {e}"))?
        .map_err(|_| "snapshot channel dropped".to_string())??;
    Ok(tauri::ipc::Response::new(result))
}

fn png_bytes(image: &NSImage) -> Result<Vec<u8>, String> {
    unsafe {
        let tiff = image
            .TIFFRepresentation()
            .ok_or_else(|| "tiff conversion failed".to_string())?;
        let rep = NSBitmapImageRep::imageRepWithData(&tiff)
            .ok_or_else(|| "bitmap rep failed".to_string())?;
        let png = rep
            .representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::<
                    objc2_app_kit::NSBitmapImageRepPropertyKey,
                    objc2::runtime::AnyObject,
                >::new(),
            )
            .ok_or_else(|| "png conversion failed".to_string())?;
        Ok(png.to_vec())
    }
}
