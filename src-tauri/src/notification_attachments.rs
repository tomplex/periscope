// Banner image attachments for native macOS notifications (notifications.rs).
// Decodes a base64 PNG sent by the webview, writes it to a per-banner temp
// file, and hands it to UNNotificationAttachment (which moves the file into
// the system notification store on success). Any decode/I/O/attach failure
// logs to shell.log and leaves the banner intact without a picture.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::alphabet::STANDARD;
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::Engine as _;
use objc2_foundation::{NSArray, NSString, NSURL};
use objc2_user_notifications::{UNMutableNotificationContent, UNNotificationAttachment};

/// Cap decoded banner images well above a 544×384 pixel-art PNG (~5 KB) while
/// refusing runaway payloads before allocating or writing to disk.
const MAX_IMAGE_BYTES: usize = 512 * 1024;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const STALE_ATTACHMENT_AGE: Duration = Duration::from_secs(600);

const BASE64: GeneralPurpose = GeneralPurpose::new(
    &STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// Decode a base64 PNG (padded or unpadded, optional `data:image/png;base64,`
/// prefix), enforcing `MAX_IMAGE_BYTES` before allocating and verifying the
/// PNG magic header.
pub(crate) fn decode_png_base64(input: &str) -> Result<Vec<u8>, &'static str> {
    let raw = input
        .trim()
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(input.trim());
    if raw.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("image too large");
    }
    let bytes = BASE64.decode(raw).map_err(|_| "invalid base64")?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("image too large");
    }
    if bytes.len() < PNG_MAGIC.len() || !bytes.starts_with(PNG_MAGIC) {
        return Err("not a PNG");
    }
    Ok(bytes)
}

fn attachment_dir() -> PathBuf {
    std::env::temp_dir().join("periscope-notify")
}

fn write_attachment_in(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(name);
    std::fs::write(&path, bytes)?;
    Ok(path)
}

/// Remove leftover `.png` files older than `max_age`. macOS moves attached
/// files into its own store on success, so this only sweeps files left behind
/// by a crash mid-send.
fn sweep_stale_attachments(dir: &Path, max_age: Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("png") {
            continue;
        }
        let stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age >= max_age);
        if stale {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub(crate) fn sweep_stale() {
    sweep_stale_attachments(&attachment_dir(), STALE_ATTACHMENT_AGE);
}

pub(crate) fn attach_image(content: &UNMutableNotificationContent, image_b64: &str, seq: usize) {
    let bytes = match decode_png_base64(image_b64) {
        Ok(b) => b,
        Err(reason) => {
            crate::recycle::shell_log(&format!("periscope: ignoring banner image: {reason}"));
            return;
        }
    };
    let dir = attachment_dir();
    if seq % 64 == 0 {
        sweep_stale_attachments(&dir, STALE_ATTACHMENT_AGE);
    }
    let name = format!("tama-{}-{seq}.png", std::process::id());
    let path = match write_attachment_in(&dir, &name, &bytes) {
        Ok(p) => p,
        Err(e) => {
            crate::recycle::shell_log(&format!("periscope: failed to write banner image: {e}"));
            return;
        }
    };
    let Some(path_str) = path.to_str() else {
        let _ = std::fs::remove_file(&path);
        return;
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
    let ident = NSString::from_str(&format!("tama-{seq}"));
    // UNNotificationAttachment moves the file into the system notification
    // store on success; only remove the temp file when creation fails.
    match unsafe {
        UNNotificationAttachment::attachmentWithIdentifier_URL_options_error(&ident, &url, None)
    } {
        Ok(att) => {
            content.setAttachments(&NSArray::from_retained_slice(&[att]));
        }
        Err(err) => {
            let _ = std::fs::remove_file(&path);
            crate::recycle::shell_log(&format!(
                "periscope: failed to attach banner image: {}",
                err.localizedDescription()
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEST_SEQ: AtomicUsize = AtomicUsize::new(0);
    const TINY_PNG_B64: &str = "iVBORw0KGgo=";
    const TINY_PNG_UNPADDED_B64: &str = "iVBORw0KGgo";

    #[test]
    fn decode_png_base64_accepts_padded_unpadded_and_data_url_prefix() {
        assert_eq!(decode_png_base64(TINY_PNG_B64).unwrap(), PNG_MAGIC);
        assert_eq!(decode_png_base64(TINY_PNG_UNPADDED_B64).unwrap(), PNG_MAGIC);
        assert_eq!(
            decode_png_base64(&format!("data:image/png;base64,{TINY_PNG_B64}")).unwrap(),
            PNG_MAGIC
        );
    }

    #[test]
    fn decode_png_base64_rejects_invalid_non_png_and_oversized_inputs() {
        // Valid base64 but not PNG ("hello world").
        assert_eq!(decode_png_base64("aGVsbG8gd29ybGQ="), Err("not a PNG"));
        assert_eq!(decode_png_base64("!!!not-base64!!!"), Err("invalid base64"));
        assert_eq!(decode_png_base64("Y"), Err("invalid base64"));
        assert_eq!(decode_png_base64("Y=Q="), Err("invalid base64"));
        assert_eq!(decode_png_base64(""), Err("not a PNG"));

        // Oversized payload: > MAX_IMAGE_BYTES decoded.
        let huge = format!(
            "{TINY_PNG_UNPADDED_B64}{}",
            "AAAA".repeat(MAX_IMAGE_BYTES / 3 + 10)
        );
        assert_eq!(decode_png_base64(&huge), Err("image too large"));
    }

    #[test]
    fn writes_and_sweeps_temp_attachment_files() {
        let dir = std::env::temp_dir().join(format!(
            "periscope-notify-test-{}-{}",
            std::process::id(),
            TEST_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);

        let png_path = write_attachment_in(&dir, "one.png", PNG_MAGIC).unwrap();
        assert_eq!(std::fs::read(&png_path).unwrap(), PNG_MAGIC);
        let txt_path = write_attachment_in(&dir, "keep.txt", b"hi").unwrap();

        // Fresh files stay when max_age is large.
        sweep_stale_attachments(&dir, Duration::from_secs(600));
        assert!(png_path.exists());
        assert!(txt_path.exists());

        // Zero max_age sweeps `.png` files only, leaving non-`.png` untouched.
        sweep_stale_attachments(&dir, Duration::ZERO);
        assert!(!png_path.exists());
        assert!(txt_path.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
