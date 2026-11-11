mod ble;
mod local_server;

use ble::Ble;
use local_server::LocalServer;
use tauri::{Emitter, Manager, State};

// Thin command layer over ble.rs. Names and arguments mirror what
// src/services/ble-tauri.ts invokes.

#[tauri::command]
async fn ble_init(ble: State<'_, Ble>) -> Result<(), String> {
    ble.init().await
}

#[tauri::command]
async fn ble_scan_start(ble: State<'_, Ble>, services: Vec<String>) -> Result<(), String> {
    ble.start_scan(services).await
}

#[tauri::command]
async fn ble_scan_stop(ble: State<'_, Ble>) -> Result<(), String> {
    ble.stop_scan().await
}

#[tauri::command]
async fn ble_connect(ble: State<'_, Ble>, device_id: String, timeout_ms: u64) -> Result<(), String> {
    ble.connect(device_id, timeout_ms).await
}

#[tauri::command]
async fn ble_disconnect(ble: State<'_, Ble>, device_id: String) -> Result<(), String> {
    ble.disconnect(device_id).await
}

#[tauri::command]
async fn ble_write(
    ble: State<'_, Ble>,
    device_id: String,
    service: String,
    characteristic: String,
    value: Vec<u8>,
) -> Result<(), String> {
    ble.write(device_id, service, characteristic, value).await
}

#[tauri::command]
async fn ble_read(
    ble: State<'_, Ble>,
    device_id: String,
    service: String,
    characteristic: String,
) -> Result<Vec<u8>, String> {
    ble.read(device_id, service, characteristic).await
}

#[tauri::command]
async fn ble_start_notifications(
    ble: State<'_, Ble>,
    device_id: String,
    service: String,
    characteristic: String,
) -> Result<(), String> {
    ble.start_notifications(device_id, service, characteristic).await
}

#[tauri::command]
async fn ble_stop_notifications(
    ble: State<'_, Ble>,
    device_id: String,
    service: String,
    characteristic: String,
) -> Result<(), String> {
    ble.stop_notifications(device_id, service, characteristic).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // In-app updates (Windows; see src/services/update.ts) and the
        // restart after one.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Linux update notice: opens the new .flatpak's download.
        .plugin(tauri_plugin_opener::init())
        // Window size, position and maximized state, saved on close and put
        // back on the next launch. Visibility and decorations are left alone
        // so a stored "hidden" can never start the app invisible.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let sink: ble::Sink = std::sync::Arc::new(move |event, payload| {
                let _ = handle.emit(event, payload);
            });
            app.manage(Ble::new(sink));
            // Localhost server for same-machine overlays/scripts (desktop only).
            app.manage(LocalServer::new(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ble_init,
            ble_scan_start,
            ble_scan_stop,
            ble_connect,
            ble_disconnect,
            ble_write,
            ble_read,
            ble_start_notifications,
            ble_stop_notifications,
            local_server::local_publish_state,
            local_server::local_configure,
            local_server::local_command_result,
            local_server::local_call_count,
            local_server::local_set_lan,
            local_server::local_new_pair_code,
            local_server::local_pc_identity,
            local_server::local_paired_devices,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
