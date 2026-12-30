use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

const INITIAL_DELAY: Duration = Duration::from_secs(15);
const CHECK_INTERVAL: Duration = Duration::from_secs(30 * 60);

/// Checks the published desktop release manifest after startup and periodically thereafter.
/// When a newer release is available it is downloaded, verified against the configured public
/// key, installed, and the app relaunches. Debug builds never replace the executable.
pub fn spawn(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("au-outline-updater".into())
        .spawn(move || {
            std::thread::sleep(INITIAL_DELAY);
            loop {
                match tauri::async_runtime::block_on(check_and_install(&app)) {
                    Ok(Some(version)) => {
                        eprintln!("[updater] installed {version}, restarting");
                        app.restart();
                    }
                    Ok(None) => {}
                    Err(error) => eprintln!("[updater] update check failed: {error}"),
                }
                std::thread::sleep(CHECK_INTERVAL);
            }
        });
}

async fn check_and_install(app: &AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let version = update.version.clone();
    eprintln!("[updater] downloading {version}");
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some(version))
}
