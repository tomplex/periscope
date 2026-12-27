// macOS menu bar extra (Tauri tray-icon): template mark, waiting count,
// NEEDS YOU / WORKING / DONE panes, usage readout, Open dashboard, and
// 1-hour notification pause.
//
// Like notifications.rs, this shell outlives the webview JS served from
// localhost:17374, so `TrayState` tolerates missing fields, explicit nulls,
// and unknown extra fields across version skew. All menu-layout, dispatch,
// and ID-encoding logic stays pure so `cargo test --offline` covers it
// without an AppKit event loop.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Listener, Wry};

use crate::{bring_to_front, null_to_default};

const TRAY_ID: &str = "periscope-tray";
/// Webview -> Rust: full snapshot of the menu bar extra's state.
const TRAY_STATE_EVENT: &str = "periscope:tray-state";
/// Rust -> webview: user clicked a pane, usage line, or pause/resume item.
const TRAY_ACTION_EVENT: &str = "periscope:tray-action";

const ID_OPEN: &str = "tray:open";
const ID_TOGGLE_PAUSE: &str = "tray:toggle_pause";
const ID_USAGE: &str = "tray:usage";
const ID_EMPTY: &str = "tray:empty";
const REVEAL_PREFIX: &str = "tray:reveal|";

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

// Background tray-state polls must not replace an open NSMenu (doing so
// cancels menu tracking mid-click). Stash the latest snapshot while tracking
// and apply it once AppKit returns to the default run-loop mode.
static PENDING_MENU: Mutex<Option<TrayState>> = Mutex::new(None);
static FLUSH_SCHEDULED: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize, Debug, Default, Clone, PartialEq, Eq)]
pub struct TrayPane {
    #[serde(default, deserialize_with = "null_to_default")]
    pub pid: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub target: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub label: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub subtitle: String,
}

#[derive(Deserialize, Debug, Default, Clone, PartialEq, Eq)]
pub struct TrayState {
    #[serde(default, deserialize_with = "null_to_default")]
    pub badge: u32,
    #[serde(default, deserialize_with = "null_to_default")]
    pub needs_you: Vec<TrayPane>,
    #[serde(default, deserialize_with = "null_to_default")]
    pub working: Vec<TrayPane>,
    #[serde(default, deserialize_with = "null_to_default")]
    pub done: Vec<TrayPane>,
    #[serde(default, deserialize_with = "null_to_default")]
    pub usage: String,
    #[serde(default, deserialize_with = "null_to_default")]
    pub paused_until: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayMenuEntry {
    Item {
        id: String,
        text: String,
        enabled: bool,
    },
    Separator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayAction {
    OpenDashboard,
    TogglePause,
    OpenUsage,
    Reveal { pid: String, target: String },
}

pub fn parse_state(payload: &str) -> Result<TrayState, serde_json::Error> {
    serde_json::from_str(payload)
}

pub fn is_paused(state: &TrayState) -> bool {
    !state.paused_until.is_empty()
}

/// Text shown beside the monochrome template icon in the menu bar. Matches the
/// dock badge: empty when zero, the waiting count when positive.
pub fn tray_title(state: &TrayState) -> String {
    if state.badge > 0 {
        state.badge.to_string()
    } else {
        String::new()
    }
}

pub fn tray_tooltip(state: &TrayState) -> String {
    if is_paused(state) {
        return format!(
            "Periscope — notifications paused until {}",
            state.paused_until
        );
    }
    if state.badge > 0 {
        return format!("Periscope — {} waiting", state.badge);
    }
    "Periscope".to_string()
}

/// Lossless menu-item ID carrying both `pid` and `target` without colliding
/// when `target` contains `|` or `:` or when a malformed payload duplicates a pane.
pub fn encode_reveal_id(index: usize, pid: &str, target: &str) -> String {
    format!("{REVEAL_PREFIX}{index}|{}:{pid}|{target}", pid.len())
}

pub fn decode_action_id(id: &str) -> Option<TrayAction> {
    match id {
        ID_OPEN => return Some(TrayAction::OpenDashboard),
        ID_TOGGLE_PAUSE => return Some(TrayAction::TogglePause),
        ID_USAGE => return Some(TrayAction::OpenUsage),
        _ => {}
    }
    let rest = id.strip_prefix(REVEAL_PREFIX)?;
    let (_idx, encoded) = rest.split_once('|')?;
    let (len_str, body) = encoded.split_once(':')?;
    let pid_len: usize = len_str.parse().ok()?;
    if pid_len > body.len() || !body.is_char_boundary(pid_len) {
        return None;
    }
    let (pid, tail) = body.split_at(pid_len);
    let target = tail.strip_prefix('|')?;
    Some(TrayAction::Reveal {
        pid: pid.to_string(),
        target: target.to_string(),
    })
}

/// Pure dispatch decision for a tray click: `(foreground_app, optional_webview_event)`.
pub fn action_dispatch(action: &TrayAction) -> (bool, Option<serde_json::Value>) {
    match action {
        TrayAction::OpenDashboard => (true, None),
        TrayAction::OpenUsage => (true, Some(serde_json::json!({ "action": "open_usage" }))),
        TrayAction::TogglePause => (
            false,
            Some(serde_json::json!({ "action": "toggle_pause" })),
        ),
        TrayAction::Reveal { pid, target } => (
            true,
            Some(serde_json::json!({ "action": "reveal", "pid": pid, "target": target })),
        ),
    }
}

fn format_pane_item(pane: &TrayPane) -> String {
    let primary = if !pane.label.is_empty() {
        pane.label.as_str()
    } else if !pane.target.is_empty() {
        pane.target.as_str()
    } else {
        "Pane"
    };
    if pane.subtitle.is_empty() {
        primary.to_string()
    } else {
        format!("{primary} · {}", pane.subtitle)
    }
}

fn pause_label(state: &TrayState) -> String {
    if is_paused(state) {
        format!(
            "Notifications paused until {} — Resume",
            state.paused_until
        )
    } else {
        "Pause notifications for 1 hour".to_string()
    }
}

/// Pure menu-item layout derived from `TrayState`. Omitting empty sections
/// keeps the menu tight; when all three are empty a single status line renders.
pub fn build_menu_spec(state: &TrayState) -> Vec<TrayMenuEntry> {
    let mut entries = Vec::new();
    let sections: [(&str, &str, &[TrayPane]); 3] = [
        ("needs", "NEEDS YOU", &state.needs_you),
        ("working", "WORKING", &state.working),
        ("done", "DONE", &state.done),
    ];

    let mut pane_idx = 0usize;
    let mut any_section = false;
    for (key, header, panes) in sections {
        if panes.is_empty() {
            continue;
        }
        if any_section {
            entries.push(TrayMenuEntry::Separator);
        }
        any_section = true;
        entries.push(TrayMenuEntry::Item {
            id: format!("tray:hdr:{key}"),
            text: header.to_string(),
            enabled: false,
        });
        for pane in panes {
            let id = encode_reveal_id(pane_idx, &pane.pid, &pane.target);
            pane_idx += 1;
            entries.push(TrayMenuEntry::Item {
                id,
                text: format_pane_item(pane),
                enabled: !pane.pid.is_empty() || !pane.target.is_empty(),
            });
        }
    }

    if !any_section {
        entries.push(TrayMenuEntry::Item {
            id: ID_EMPTY.to_string(),
            text: "No active sessions".to_string(),
            enabled: false,
        });
    }

    entries.push(TrayMenuEntry::Separator);

    if !state.usage.is_empty() {
        entries.push(TrayMenuEntry::Item {
            id: ID_USAGE.to_string(),
            text: state.usage.clone(),
            enabled: true,
        });
        entries.push(TrayMenuEntry::Separator);
    }

    // No accelerator here: an NSStatusItem menu key equivalent only works while
    // the dropdown is open, so advertising a shortcut would mislead users.
    entries.push(TrayMenuEntry::Item {
        id: ID_OPEN.to_string(),
        text: "Open dashboard".to_string(),
        enabled: true,
    });
    entries.push(TrayMenuEntry::Item {
        id: ID_TOGGLE_PAUSE.to_string(),
        text: pause_label(state),
        enabled: true,
    });

    entries
}

fn build_menu(app: &AppHandle, spec: &[TrayMenuEntry]) -> tauri::Result<Menu<Wry>> {
    let mut builder = MenuBuilder::new(app);
    for entry in spec {
        match entry {
            TrayMenuEntry::Separator => {
                builder = builder.separator();
            }
            TrayMenuEntry::Item { id, text, enabled } => {
                let built = MenuItemBuilder::with_id(id.as_str(), text.as_str())
                    .enabled(*enabled)
                    .build(app)?;
                builder = builder.item(&built);
            }
        }
    }
    builder.build()
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    let Some(action) = decode_action_id(id) else {
        return;
    };
    let (foreground, payload) = action_dispatch(&action);
    if foreground {
        bring_to_front(app);
    }
    if let Some(payload) = payload {
        let _ = app.emit(TRAY_ACTION_EVENT, payload);
    }
}

#[cfg(target_os = "macos")]
fn is_tracking_menu() -> bool {
    objc2::rc::autoreleasepool(|_| {
        let rl = objc2_foundation::NSRunLoop::currentRunLoop();
        rl.currentMode()
            .is_some_and(|mode| mode.to_string() == "NSEventTrackingRunLoopMode")
    })
}

#[cfg(not(target_os = "macos"))]
fn is_tracking_menu() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn schedule_menu_flush(app: &AppHandle) {
    if FLUSH_SCHEDULED.swap(true, Ordering::SeqCst) {
        return;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFRunLoopDefaultMode: *const std::ffi::c_void;
        fn CFRunLoopGetMain() -> *mut std::ffi::c_void;
        fn CFRunLoopPerformBlock(
            rl: *mut std::ffi::c_void,
            mode: *const std::ffi::c_void,
            block: &block2::Block<dyn Fn()>,
        );
        fn CFRunLoopWakeUp(rl: *mut std::ffi::c_void);
    }
    let h = app.clone();
    let block = block2::RcBlock::new(move || {
        FLUSH_SCHEDULED.store(false, Ordering::SeqCst);
        let pending = PENDING_MENU
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(state) = pending {
            apply_state(&h, &state);
        }
    });
    unsafe {
        let rl = CFRunLoopGetMain();
        CFRunLoopPerformBlock(rl, kCFRunLoopDefaultMode, &block);
        CFRunLoopWakeUp(rl);
    }
}

#[cfg(not(target_os = "macos"))]
fn schedule_menu_flush(_app: &AppHandle) {}

fn apply_state(app: &AppHandle, state: &TrayState) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let title = tray_title(state);
    // Always pass `Some`: tray-icon 0.23's macOS backend ignores `None`, so
    // `Some("")` is required to clear a non-zero count back to icon-only width.
    let _ = tray.set_title(Some(title.as_str()));
    let tooltip = tray_tooltip(state);
    let _ = tray.set_tooltip(Some(tooltip.as_str()));

    if is_tracking_menu() {
        *PENDING_MENU.lock().unwrap_or_else(|e| e.into_inner()) = Some(state.clone());
        schedule_menu_flush(app);
        return;
    }
    *PENDING_MENU.lock().unwrap_or_else(|e| e.into_inner()) = None;
    match build_menu(app, &build_menu_spec(state)) {
        Ok(menu) => {
            let _ = tray.set_menu(Some(menu));
        }
        Err(e) => crate::recycle::shell_log(&format!("periscope: tray menu build failed: {e}")),
    }
}

/// Create the macOS menu bar extra and subscribe to webview state snapshots.
/// Call once from `main.rs::setup`.
pub fn init(app: &AppHandle) {
    let initial = TrayState::default();
    let menu = match build_menu(app, &build_menu_spec(&initial)) {
        Ok(m) => m,
        Err(e) => {
            crate::recycle::shell_log(&format!("periscope: initial tray menu failed: {e}"));
            return;
        }
    };
    let icon = match Image::from_bytes(TRAY_ICON_PNG) {
        Ok(img) => img,
        Err(e) => {
            crate::recycle::shell_log(&format!("periscope: tray icon decode failed: {e}"));
            return;
        }
    };
    let build = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(true)
        .tooltip(tray_tooltip(&initial))
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .build(app);
    if let Err(e) = build {
        crate::recycle::shell_log(&format!("periscope: tray icon init failed: {e}"));
        return;
    }

    let handle = app.clone();
    app.listen(TRAY_STATE_EVENT, move |event| {
        match parse_state(event.payload()) {
            Ok(state) => {
                // AppKit requires NSMenu / NSStatusItem updates on the main thread.
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || apply_state(&h, &state));
            }
            Err(e) => {
                crate::recycle::shell_log(&format!("periscope: bad tray-state payload: {e}"));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(pid: &str, target: &str, label: &str, subtitle: &str) -> TrayPane {
        TrayPane {
            pid: pid.into(),
            target: target.into(),
            label: label.into(),
            subtitle: subtitle.into(),
        }
    }

    #[test]
    fn parses_full_empty_null_and_unknown_tray_states() {
        let full = parse_state(
            r#"{
                "badge": 3,
                "needs_you": [{"pid": "p1", "target": "dev:1", "label": "auth", "subtitle": "dev · main", "extra": 9}],
                "working": [{"pid": "p2", "target": "dev:2", "label": "api", "subtitle": ""}],
                "done": [{"pid": "p3", "target": "dev:3", "label": "ui", "subtitle": "feat"}],
                "usage": "Usage: session 42% · week 68%",
                "paused_until": "3:45 PM",
                "future_field": {"nested": [1, 2, 3]}
            }"#,
        )
        .unwrap();
        assert_eq!(full.badge, 3);
        assert_eq!(full.needs_you.len(), 1);
        assert_eq!(full.needs_you[0].pid, "p1");
        assert_eq!(full.working.len(), 1);
        assert_eq!(full.done.len(), 1);
        assert_eq!(full.usage, "Usage: session 42% · week 68%");
        assert!(is_paused(&full));
        assert_eq!(full.paused_until, "3:45 PM");

        let empty = parse_state("{}").unwrap();
        assert_eq!(empty, TrayState::default());
        assert!(!is_paused(&empty));

        let nulls = parse_state(
            r#"{
                "badge": null,
                "needs_you": null,
                "working": [{"pid": null, "target": null, "label": null, "subtitle": null}],
                "done": null,
                "usage": null,
                "paused_until": null
            }"#,
        )
        .unwrap();
        assert_eq!(nulls.badge, 0);
        assert!(nulls.needs_you.is_empty());
        assert_eq!(nulls.working, vec![TrayPane::default()]);
        assert!(nulls.done.is_empty());
        assert!(nulls.usage.is_empty());
        assert!(!is_paused(&nulls));
        assert!(nulls.paused_until.is_empty());
    }

    #[test]
    fn tray_title_matches_badge_count() {
        assert_eq!(tray_title(&TrayState::default()), "");
        assert_eq!(
            tray_title(&TrayState {
                badge: 3,
                ..TrayState::default()
            }),
            "3"
        );
        // Paused state still keeps the count aligned with the dock badge.
        assert_eq!(
            tray_title(&TrayState {
                badge: 2,
                paused_until: "4:15 PM".into(),
                ..TrayState::default()
            }),
            "2"
        );
    }

    #[test]
    fn tray_tooltip_reflects_pause_and_waiting_count() {
        assert_eq!(tray_tooltip(&TrayState::default()), "Periscope");
        assert_eq!(
            tray_tooltip(&TrayState {
                badge: 4,
                ..TrayState::default()
            }),
            "Periscope — 4 waiting"
        );
        assert_eq!(
            tray_tooltip(&TrayState {
                badge: 4,
                paused_until: "3:45 PM".into(),
                ..TrayState::default()
            }),
            "Periscope — notifications paused until 3:45 PM"
        );
    }

    #[test]
    fn build_menu_spec_renders_sections_enabled_flags_fallbacks_and_distinct_duplicate_ids() {
        let state = TrayState {
            badge: 1,
            needs_you: vec![
                pane("p1", "work:1", "auth", "work · fix-login"),
                pane("p1", "work:1", "auth", "work · fix-login"),
            ],
            working: vec![
                pane("p2", "work:2", "", ""),
                pane("", "", "", ""),
            ],
            done: vec![pane("p3", "work:3", "docs", "main")],
            usage: "Usage: session 42% · week 68%".into(),
            paused_until: String::new(),
        };
        let spec = build_menu_spec(&state);
        let summary: Vec<(&str, Option<bool>)> = spec
            .iter()
            .map(|e| match e {
                TrayMenuEntry::Separator => ("---", None),
                TrayMenuEntry::Item { text, enabled, .. } => (text.as_str(), Some(*enabled)),
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                ("NEEDS YOU", Some(false)),
                ("auth · work · fix-login", Some(true)),
                ("auth · work · fix-login", Some(true)),
                ("---", None),
                ("WORKING", Some(false)),
                ("work:2", Some(true)),
                ("Pane", Some(false)),
                ("---", None),
                ("DONE", Some(false)),
                ("docs · main", Some(true)),
                ("---", None),
                ("Usage: session 42% · week 68%", Some(true)),
                ("---", None),
                ("Open dashboard", Some(true)),
                ("Pause notifications for 1 hour", Some(true)),
            ]
        );

        // Duplicate panes still receive distinct menu item IDs that round-trip identically.
        let ids: Vec<&str> = spec
            .iter()
            .filter_map(|e| match e {
                TrayMenuEntry::Item { id, .. } if id.starts_with(REVEAL_PREFIX) => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_ne!(ids[0], ids[1]);
        assert_eq!(decode_action_id(ids[0]), decode_action_id(ids[1]));
    }

    #[test]
    fn build_menu_spec_omits_empty_sections_and_shows_disabled_fallback_when_all_empty() {
        let only_working = TrayState {
            working: vec![pane("p2", "s:1", "build", "main")],
            ..TrayState::default()
        };
        let working_spec = build_menu_spec(&only_working);
        let texts: Vec<&str> = working_spec
            .iter()
            .map(|e| match e {
                TrayMenuEntry::Separator => "---",
                TrayMenuEntry::Item { text, .. } => text.as_str(),
            })
            .collect();
        assert_eq!(
            texts,
            vec![
                "WORKING",
                "build · main",
                "---",
                "Open dashboard",
                "Pause notifications for 1 hour",
            ]
        );

        let all_empty = TrayState::default();
        let empty_spec = build_menu_spec(&all_empty);
        assert_eq!(
            empty_spec[0],
            TrayMenuEntry::Item {
                id: ID_EMPTY.into(),
                text: "No active sessions".into(),
                enabled: false,
            }
        );
    }

    #[test]
    fn build_menu_spec_shows_paused_state_with_one_click_resume() {
        let paused = TrayState {
            paused_until: "3:45 PM".into(),
            ..TrayState::default()
        };
        let spec = build_menu_spec(&paused);
        assert_eq!(
            spec.last(),
            Some(&TrayMenuEntry::Item {
                id: ID_TOGGLE_PAUSE.into(),
                text: "Notifications paused until 3:45 PM — Resume".into(),
                enabled: true,
            })
        );
    }

    #[test]
    fn action_ids_round_trip_with_pipes_colons_and_unicode() {
        assert_eq!(decode_action_id(ID_OPEN), Some(TrayAction::OpenDashboard));
        assert_eq!(decode_action_id(ID_TOGGLE_PAUSE), Some(TrayAction::TogglePause));
        assert_eq!(decode_action_id(ID_USAGE), Some(TrayAction::OpenUsage));
        assert_eq!(decode_action_id("tray:hdr:needs"), None);
        assert_eq!(decode_action_id(ID_EMPTY), None);
        assert_eq!(decode_action_id("reload"), None);

        let cases = [
            ("p1", "dev:1"),
            ("pid|with:chars", "sess|a:b|2"),
            ("", "orphan|target:9"),
            ("p-emoji-🚀", "repo/feat:0"),
        ];
        for (i, (pid, target)) in cases.iter().enumerate() {
            let encoded = encode_reveal_id(i, pid, target);
            assert_eq!(
                decode_action_id(&encoded),
                Some(TrayAction::Reveal {
                    pid: (*pid).into(),
                    target: (*target).into(),
                })
            );
        }

        // Malformed or out-of-bounds lengths fail safely without panicking.
        assert_eq!(decode_action_id("tray:reveal|0|999:short|t"), None);
        assert_eq!(decode_action_id("tray:reveal|0|1:🚀|t"), None);
        assert_eq!(decode_action_id("tray:reveal|0|abc:p|t"), None);
    }

    #[test]
    fn action_dispatch_routes_all_four_variants() {
        assert_eq!(action_dispatch(&TrayAction::OpenDashboard), (true, None));
        assert_eq!(
            action_dispatch(&TrayAction::OpenUsage),
            (true, Some(serde_json::json!({ "action": "open_usage" })))
        );
        assert_eq!(
            action_dispatch(&TrayAction::TogglePause),
            (false, Some(serde_json::json!({ "action": "toggle_pause" })))
        );
        assert_eq!(
            action_dispatch(&TrayAction::Reveal {
                pid: "p1".into(),
                target: "dev:2".into(),
            }),
            (
                true,
                Some(serde_json::json!({ "action": "reveal", "pid": "p1", "target": "dev:2" }))
            )
        );
    }

    #[test]
    fn embedded_tray_icon_decodes_as_44x44_png() {
        let img = Image::from_bytes(TRAY_ICON_PNG).expect("valid embedded tray PNG");
        assert_eq!(img.width(), 44);
        assert_eq!(img.height(), 44);
    }
}
