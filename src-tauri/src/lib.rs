#[cfg(target_os = "android")]
mod android;
mod bridge;
mod files;
mod keychain;
mod net;

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State};

struct Startup {
    t0: Instant,
    log_path: Mutex<Option<PathBuf>>,
}

fn log_line(state: &Startup, stage: &str, extra: &str) {
    let elapsed = state.t0.elapsed().as_millis();
    let line = if extra.is_empty() {
        format!("[startup] {stage:<16} t=+{elapsed}ms")
    } else {
        format!("[startup] {stage:<16} t=+{elapsed}ms {extra}")
    };
    println!("{line}");
    if let Some(path) = state.log_path.lock().unwrap().as_ref() {
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{line}");
        }
    }
}

fn allowed_external_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let scheme_ok = lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:");
    scheme_ok && !url.is_empty() && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

#[tauri::command]
fn set_system_bars(background: String, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        crate::android::set_system_bars(&background, dark)?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (background, dark);
    }
    Ok(())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !allowed_external_url(&url) {
        return Err("unsupported URL".into());
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "android")]
    let result = crate::android::open_url(&url);
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "android"))))]
    let result = std::process::Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::allowed_external_url;

    #[test]
    fn allows_only_web_and_mailto_urls() {
        assert!(allowed_external_url("https://example.com/a"));
        assert!(allowed_external_url("http://localhost:8787"));
        assert!(allowed_external_url("mailto:a@example.com"));
        assert!(!allowed_external_url("javascript:alert(1)"));
        assert!(!allowed_external_url("data:text/html,hi"));
        assert!(!allowed_external_url("https://example.com/a b"));
        assert!(!allowed_external_url("https://example.com/\n"));
    }
}

#[tauri::command]
fn startup_mark(stage: String, frontend_ms: Option<f64>, state: State<'_, Startup>) -> u64 {
    let extra = match frontend_ms {
        Some(ms) => format!("frontend=+{ms:.1}ms"),
        None => String::new(),
    };
    log_line(&state, &stage, &extra);
    state.t0.elapsed().as_millis() as u64
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let startup = Startup {
        t0: Instant::now(),
        log_path: Mutex::new(None),
    };
    log_line(&startup, "main", "");

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build());
    builder
        .manage(startup)
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            app.manage(files::DataDir(dir.clone()));
            app.manage(net::HttpClient::new()?);
            app.manage(bridge::AppOutlineLock::default());
            #[cfg(desktop)]
            app.manage(
                bridge::McpBridge::start(app.handle().clone(), dir.clone())
                    .map_err(std::io::Error::other)?,
            );
            let log_path = dir.join("startup.log");
            {
                let mut f = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&log_path)?;
                let secs = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or_default();
                writeln!(f, "--- launch {secs} ---")?;
            }
            let state = app.state::<Startup>();
            *state.log_path.lock().unwrap() = Some(log_path);
            log_line(&state, "window_created", "");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup_mark,
            set_system_bars,
            open_url,
            files::outline_open,
            files::outline_append,
            files::outline_compact,
            files::outline_delete,
            files::outline_trash,
            files::index_read,
            files::index_write,
            files::write_text_file,
            files::read_text_file,
            files::file_display_name,
            files::settings_read,
            files::settings_write,
            files::outline_history_read,
            files::outline_history_write,
            files::outline_sync_read,
            files::outline_sync_write,
            keychain::sync_token_read,
            keychain::sync_token_write,
            keychain::sync_token_delete,
            keychain::sync_e2e_key_read,
            keychain::sync_e2e_key_write,
            keychain::sync_e2e_key_delete,
            net::sync_http,
            bridge::mcp_bridge_status,
            bridge::mcp_sidecar_path,
            bridge::mcp_bridge_set_enabled,
            bridge::mcp_bridge_respond,
            bridge::outline_lock_acquire,
            bridge::outline_lock_heartbeat,
            bridge::outline_lock_release
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
