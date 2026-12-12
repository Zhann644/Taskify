use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::{SinkExt, StreamExt};
use http::HeaderValue;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

const KEYRING_SERVICE: &str = "taskify-desktop";
const KEYRING_USER: &str = "server";
const APP_ID: &str = "dev.taskify.desktop";
static QUITTING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct StoredConfig {
    server_url: String,
    token: String,
}

#[derive(Serialize, Deserialize)]
struct ConfigFile {
    #[serde(rename = "serverUrl")]
    server_url: String,
}

#[derive(Serialize)]
struct ConfigView {
    #[serde(rename = "serverUrl")]
    server_url: Option<String>,
    #[serde(rename = "hasToken")]
    has_token: bool,
}

#[derive(Serialize)]
struct LogChunk {
    text: String,
    offset: u64,
    size: u64,
}

enum AttachCommand {
    Input(Vec<u8>),
    Resize(u16, u16),
    Close,
}

struct AttachHandle {
    tx: mpsc::UnboundedSender<AttachCommand>,
    task: tauri::async_runtime::JoinHandle<()>,
}

struct AppState {
    http: reqwest::Client,
    config: Mutex<Option<StoredConfig>>,
    events: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    attach: Mutex<Option<AttachHandle>>,
}

impl AppState {
    fn new() -> Self {
        let http = reqwest::Client::builder()
            .user_agent(format!("TaskifyDesktop/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("failed to build HTTP client");
        Self {
            http,
            config: Mutex::new(None),
            events: Mutex::new(None),
            attach: Mutex::new(None),
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin: a second process hands off to this instance
        // and exits before it can create a tray icon, SSE loop or window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main(app, "tasks");
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            clear_config,
            server_info,
            list_tasks,
            create_task,
            get_task,
            task_logs,
            ack_task,
            remove_task,
            stop_task,
            kill_task,
            list_units,
            get_unit,
            list_directories,
            create_directory,
            start_events,
            stop_events,
            attach_open,
            attach_input,
            attach_resize,
            attach_close,
            notify
        ])
        .setup(|app| {
            setup_tray(app.handle())?;
            if !std::env::args().any(|arg| arg == "--hidden") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running taskify desktop");
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开任务列表", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "开机自启",
        true,
        autostart_enabled,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::new(app)?;
    menu.append(&show)?;
    menu.append(&settings)?;
    menu.append(&autostart)?;
    menu.append(&separator)?;
    menu.append(&quit)?;

    let autostart_for_event = autostart.clone();
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?;

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Taskify")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => show_main(app, "tasks"),
            "settings" => show_main(app, "settings"),
            "autostart" => {
                let checked = autostart_for_event.is_checked().unwrap_or(false);
                let result = if checked {
                    app.autolaunch().disable()
                } else {
                    app.autolaunch().enable()
                };
                if result.is_ok() {
                    let _ = autostart_for_event.set_checked(!checked);
                }
            }
            "quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle(), "tasks");
            }
        })
        .build(app)?;

    Ok(())
}

fn show_main<R: tauri::Runtime>(app: &AppHandle<R>, view: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = app.emit("taskify-open-view", view);
}

#[tauri::command]
fn notify(title: String, body: String) -> Result<(), String> {
    notify_impl(title, body)
}

#[cfg(target_os = "windows")]
fn notify_impl(title: String, body: String) -> Result<(), String> {
    use tauri_winrt_notification::{Duration as ToastDuration, Toast};

    let make = |app_id: &str| {
        Toast::new(app_id)
            .title(&title)
            .text1(&body)
            .sound(None)
            .duration(ToastDuration::Short)
    };

    match make(APP_ID).show() {
        Ok(()) => Ok(()),
        Err(first) => make(Toast::POWERSHELL_APP_ID)
            .show()
            .map_err(|error| format!("notification failed: {first}; fallback failed: {error}")),
    }
}

#[cfg(not(target_os = "windows"))]
fn notify_impl(_title: String, _body: String) -> Result<(), String> {
    Ok(())
}

fn config_view(server_url: Option<String>, has_token: bool) -> ConfigView {
    ConfigView {
        server_url,
        has_token,
    }
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("config directory: {error}"))?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("create config directory: {error}"))?;
    Ok(dir.join("config.json"))
}

fn read_config_file(app: &AppHandle) -> Result<Option<ConfigFile>, String> {
    let path = config_path(app)?;
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|error| format!("read config: {error}"))?;
    let file = serde_json::from_str::<ConfigFile>(&text).map_err(|error| format!("parse config: {error}"))?;
    Ok(Some(file))
}

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|error| format!("credential store: {error}"))
}

fn load_token() -> Option<String> {
    keyring_entry().ok()?.get_password().ok()
}

fn save_token(token: &str) -> Result<(), String> {
    keyring_entry()?
        .set_password(token)
        .map_err(|error| format!("save token: {error}"))
}

fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("server URL is required".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|error| format!("invalid server URL: {error}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("server URL must start with http:// or https://".into());
    }
    if parsed.host_str().is_none() {
        return Err("server URL must include a host".into());
    }
    Ok(trimmed.to_string())
}

async fn ensure_config(app: &AppHandle, state: &AppState) -> Result<StoredConfig, String> {
    let mut guard = state.config.lock().await;
    if let Some(config) = guard.as_ref() {
        return Ok(config.clone());
    }
    let file = read_config_file(app)?.ok_or_else(|| "Taskify is not configured".to_string())?;
    let token = load_token().ok_or_else(|| "token missing; open Settings and save it again".to_string())?;
    let config = StoredConfig {
        server_url: file.server_url,
        token,
    };
    *guard = Some(config.clone());
    Ok(config)
}

#[tauri::command]
async fn get_config(app: AppHandle) -> Result<ConfigView, String> {
    let state = app.state::<AppState>();
    let mut guard = state.config.lock().await;
    if let Some(config) = guard.as_ref() {
        return Ok(config_view(Some(config.server_url.clone()), true));
    }
    let Some(file) = read_config_file(&app)? else {
        return Ok(config_view(None, false));
    };
    if let Some(token) = load_token() {
        *guard = Some(StoredConfig {
            server_url: file.server_url.clone(),
            token,
        });
        return Ok(config_view(Some(file.server_url), true));
    }
    Ok(config_view(Some(file.server_url), false))
}

#[tauri::command]
async fn save_config(app: AppHandle, server_url: String, token: Option<String>) -> Result<ConfigView, String> {
    let normalized = normalize_server_url(&server_url)?;
    let state = app.state::<AppState>();
    let mut guard = state.config.lock().await;

    let token = match token {
        Some(value) if !value.trim().is_empty() => Some(value.trim().to_string()),
        _ => guard
            .as_ref()
            .map(|config| config.token.clone())
            .or_else(load_token),
    };
    let token = token.ok_or_else(|| "token is required".to_string())?;
    save_token(&token)?;

    let path = config_path(&app)?;
    let text = serde_json::to_string_pretty(&ConfigFile {
        server_url: normalized.clone(),
    })
    .map_err(|error| format!("serialize config: {error}"))?;
    std::fs::write(&path, text).map_err(|error| format!("write config: {error}"))?;

    *guard = Some(StoredConfig {
        server_url: normalized.clone(),
        token,
    });
    Ok(config_view(Some(normalized), true))
}

#[tauri::command]
async fn clear_config(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let mut config = state.config.lock().await;
        *config = None;
    }
    {
        let mut events = state.events.lock().await;
        if let Some(handle) = events.take() {
            handle.abort();
        }
    }
    {
        let mut attach = state.attach.lock().await;
        if let Some(handle) = attach.take() {
            handle.task.abort();
        }
    }
    let path = config_path(&app)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|error| format!("remove config: {error}"))?;
    }
    if let Ok(entry) = keyring_entry() {
        let _ = entry.delete_credential();
    }
    Ok(())
}

fn parse_api_error(body: &str) -> Option<String> {
    let value = serde_json::from_str::<Value>(body).ok()?;
    value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| value.get("error").and_then(Value::as_str).map(str::to_string))
}

async fn api_json(
    app: &AppHandle,
    state: &AppState,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let config = ensure_config(app, state).await?;
    let url = format!("{}{}", config.server_url, path);
    let mut request = state
        .http
        .request(method, &url)
        .bearer_auth(&config.token)
        .header("accept", "application/json");
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|error| format!("request failed: {error}"))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("read response: {error}"))?;
    if !status.is_success() {
        let text = String::from_utf8_lossy(&bytes);
        let message = parse_api_error(&text).unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(format!("{message} (HTTP {})", status.as_u16()));
    }
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("decode response: {error}"))
}

#[tauri::command]
async fn server_info(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(&app, state.inner(), reqwest::Method::GET, "/v1/info", None).await
}

#[tauri::command]
async fn list_tasks(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let value = api_json(
        &app,
        state.inner(),
        reqwest::Method::GET,
        "/v1/tasks?all=1",
        None,
    )
    .await?;
    Ok(value.get("tasks").cloned().unwrap_or_else(|| json!([])))
}

#[tauri::command]
async fn create_task(app: AppHandle, payload: Value) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(
        &app,
        state.inner(),
        reqwest::Method::POST,
        "/v1/tasks",
        Some(payload),
    )
    .await
}

#[tauri::command]
async fn get_task(app: AppHandle, id: String) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(
        &app,
        state.inner(),
        reqwest::Method::GET,
        &format!("/v1/tasks/{id}"),
        None,
    )
    .await
}

#[tauri::command]
async fn task_logs(
    app: AppHandle,
    id: String,
    offset: Option<u64>,
    tail: Option<u64>,
) -> Result<LogChunk, String> {
    let config = ensure_config(&app, &app.state::<AppState>()).await?;
    let mut path = format!("/v1/tasks/{id}/logs");
    let mut query: Vec<String> = Vec::new();
    if let Some(offset) = offset {
        query.push(format!("offset={offset}"));
    }
    if let Some(tail) = tail {
        query.push(format!("tail={tail}"));
    }
    if !query.is_empty() {
        path.push('?');
        path.push_str(&query.join("&"));
    }
    let response = app
        .state::<AppState>()
        .http
        .get(format!("{}{}", config.server_url, path))
        .bearer_auth(&config.token)
        .send()
        .await
        .map_err(|error| format!("request failed: {error}"))?;
    let status = response.status();
    let offset_header = response
        .headers()
        .get("x-taskify-offset")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let size_header = response
        .headers()
        .get("x-taskify-size")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("read logs: {error}"))?;
    if !status.is_success() {
        let text = String::from_utf8_lossy(&bytes);
        let message = parse_api_error(&text).unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(format!("{message} (HTTP {})", status.as_u16()));
    }
    Ok(LogChunk {
        text: String::from_utf8_lossy(&bytes).to_string(),
        offset: offset_header,
        size: size_header,
    })
}

#[tauri::command]
async fn ack_task(app: AppHandle, id: String) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(
        &app,
        state.inner(),
        reqwest::Method::POST,
        &format!("/v1/tasks/{id}/ack"),
        Some(json!({})),
    )
    .await
}

#[tauri::command]
async fn remove_task(app: AppHandle, id: String) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(
        &app,
        state.inner(),
        reqwest::Method::DELETE,
        &format!("/v1/tasks/{id}?force=1"),
        None,
    )
    .await
}

async fn signal_task(app: &AppHandle, id: &str, signal: &str) -> Result<Value, String> {
    let state = app.state::<AppState>();
    api_json(
        app,
        state.inner(),
        reqwest::Method::POST,
        &format!("/v1/tasks/{id}/signal"),
        Some(json!({ "signal": signal, "escalate": true })),
    )
    .await
}

#[tauri::command]
async fn stop_task(app: AppHandle, id: String) -> Result<Value, String> {
    signal_task(&app, &id, "SIGTERM").await
}

#[tauri::command]
async fn kill_task(app: AppHandle, id: String) -> Result<Value, String> {
    signal_task(&app, &id, "SIGKILL").await
}

#[tauri::command]
async fn list_units(app: AppHandle) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let value = api_json(
        &app,
        state.inner(),
        reqwest::Method::GET,
        "/v1/units",
        None,
    )
    .await?;
    Ok(value.get("units").cloned().unwrap_or_else(|| json!([])))
}

#[tauri::command]
async fn get_unit(app: AppHandle, name: String) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let value = api_json(
        &app,
        state.inner(),
        reqwest::Method::GET,
        &format!("/v1/units/{name}"),
        None,
    )
    .await?;
    Ok(value.get("unit").cloned().unwrap_or(Value::Null))
}

#[tauri::command]
async fn list_directories(
    app: AppHandle,
    path: Option<String>,
    hidden: bool,
) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let route = {
        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        if let Some(path) = path.as_deref().filter(|value| !value.trim().is_empty()) {
            serializer.append_pair("path", path);
        }
        if hidden {
            serializer.append_pair("hidden", "1");
        }
        let query = serializer.finish();
        if query.is_empty() {
            "/v1/fs".to_string()
        } else {
            format!("/v1/fs?{query}")
        }
    };
    api_json(&app, state.inner(), reqwest::Method::GET, &route, None).await
}

#[tauri::command]
async fn create_directory(app: AppHandle, parent: String, name: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let value = api_json(
        &app,
        state.inner(),
        reqwest::Method::POST,
        "/v1/fs/mkdir",
        Some(json!({ "parent": parent, "name": name })),
    )
    .await?;
    value
        .get("path")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "create directory: server did not return a path".to_string())
}

fn emit_events_status(app: &AppHandle, status: &str, message: Option<String>) {
    let _ = app.emit(
        "taskify-events-status",
        json!({ "status": status, "message": message }),
    );
}

async fn sse_loop(app: AppHandle) {
    let mut last_id: Option<String> = None;
    loop {
        let state = app.state::<AppState>();
        let config = match ensure_config(&app, state.inner()).await {
            Ok(config) => config,
            Err(error) => {
                emit_events_status(&app, "error", Some(error));
                return;
            }
        };
        let url = format!("{}/v1/events", config.server_url);
        let mut request = state
            .http
            .get(&url)
            .bearer_auth(&config.token)
            .header("accept", "text/event-stream");
        if let Some(id) = last_id.as_deref() {
            request = request.header("last-event-id", id);
        }
        emit_events_status(&app, "connecting", None);
        match request.send().await {
            Ok(response) if response.status().is_success() => {
                emit_events_status(&app, "connected", None);
                let mut stream = response.bytes_stream();
                let mut buffer: Vec<u8> = Vec::new();
                while let Some(chunk) = stream.next().await {
                    match chunk {
                        Ok(bytes) => buffer.extend_from_slice(&bytes),
                        Err(error) => {
                            emit_events_status(&app, "error", Some(format!("event stream: {error}")));
                            break;
                        }
                    }
                    while let Some(position) = buffer
                        .windows(2)
                        .position(|window| window[0] == b'\n' && window[1] == b'\n')
                    {
                        let frame = String::from_utf8_lossy(&buffer[..position]).to_string();
                        buffer.drain(..position + 2);
                        let mut data_lines: Vec<String> = Vec::new();
                        for line in frame.lines() {
                            let line = line.trim_end_matches('\r');
                            if let Some(value) = line.strip_prefix("data:") {
                                data_lines.push(value.strip_prefix(' ').unwrap_or(value).to_string());
                            } else if let Some(value) = line.strip_prefix("id:") {
                                last_id = Some(value.trim().to_string());
                            }
                        }
                        if data_lines.is_empty() {
                            continue;
                        }
                        let data = data_lines.join("\n");
                        if let Ok(event) = serde_json::from_str::<Value>(&data) {
                            let _ = app.emit("taskify-event", event);
                        }
                    }
                }
                emit_events_status(&app, "disconnected", None);
            }
            Ok(response) => {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                let message =
                    parse_api_error(&body).unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
                emit_events_status(&app, "error", Some(message));
                if status == reqwest::StatusCode::UNAUTHORIZED {
                    return;
                }
            }
            Err(error) => {
                emit_events_status(&app, "disconnected", Some(error.to_string()));
            }
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

#[tauri::command]
async fn start_events(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    ensure_config(&app, state.inner()).await?;
    let mut events = state.events.lock().await;
    if let Some(handle) = events.take() {
        handle.abort();
    }
    let app_for_loop = app.clone();
    *events = Some(tauri::async_runtime::spawn(async move {
        sse_loop(app_for_loop).await;
    }));
    Ok(())
}

#[tauri::command]
async fn stop_events(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut events = state.events.lock().await;
    if let Some(handle) = events.take() {
        handle.abort();
    }
    Ok(())
}

async fn attach_loop<S>(
    app: AppHandle,
    ws: tokio_tungstenite::WebSocketStream<S>,
    mut rx: mpsc::UnboundedReceiver<AttachCommand>,
    task_id: String,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut sink, mut stream) = ws.split();
    let mut close_reason: Option<String> = None;

    loop {
        tokio::select! {
            command = rx.recv() => {
                match command {
                    Some(AttachCommand::Input(bytes)) => {
                        if sink.send(Message::Binary(bytes.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(AttachCommand::Resize(cols, rows)) => {
                        let payload = json!({ "type": "resize", "cols": cols, "rows": rows }).to_string();
                        if sink.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Some(AttachCommand::Close) | None => {
                        let _ = sink.close().await;
                        break;
                    }
                }
            }
            message = stream.next() => {
                match message {
                    Some(Ok(Message::Binary(data))) => {
                        let encoded = BASE64.encode(&data[..]);
                        let _ = app.emit(
                            "taskify-attach",
                            json!({ "kind": "output", "taskId": task_id.as_str(), "data": encoded }),
                        );
                    }
                    Some(Ok(Message::Text(text))) => {
                        let raw = text.as_str().to_string();
                        let value = serde_json::from_str::<Value>(&raw)
                            .unwrap_or_else(|_| json!({ "type": "raw", "text": raw }));
                        let is_exit = value.get("type").and_then(Value::as_str) == Some("exit");
                        let _ = app.emit(
                            "taskify-attach",
                            json!({ "kind": "message", "taskId": task_id.as_str(), "message": value }),
                        );
                        if is_exit {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        close_reason = frame.map(|frame| frame.reason.as_str().to_string());
                        break;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(error)) => {
                        let _ = app.emit(
                            "taskify-attach",
                            json!({ "kind": "error", "taskId": task_id.as_str(), "message": error.to_string() }),
                        );
                        break;
                    }
                    None => break,
                }
            }
        }
    }

    let _ = app.emit(
        "taskify-attach",
        json!({ "kind": "closed", "taskId": task_id, "reason": close_reason }),
    );
}

#[tauri::command]
async fn attach_open(
    app: AppHandle,
    task_id: String,
    cols: u16,
    rows: u16,
    read_only: bool,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let config = ensure_config(&app, state.inner()).await?;
    let mut attach = state.attach.lock().await;
    if let Some(handle) = attach.take() {
        let _ = handle.tx.send(AttachCommand::Close);
        handle.task.abort();
    }

    let mut url = url::Url::parse(&format!(
        "{}/v1/tasks/{}/attach",
        config.server_url, task_id
    ))
    .map_err(|error| format!("invalid attach URL: {error}"))?;
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme)
        .map_err(|_| "invalid attach scheme".to_string())?;
    url.query_pairs_mut().append_pair("replay", "65536");
    if read_only {
        url.query_pairs_mut().append_pair("readonly", "1");
    }

    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|error| format!("attach request: {error}"))?;
    request.headers_mut().insert(
        "authorization",
        HeaderValue::from_bytes(format!("Bearer {}", config.token).as_bytes())
            .map_err(|error| format!("attach token: {error}"))?,
    );

    let (ws, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|error| format!("attach failed: {error}"))?;
    let (tx, rx) = mpsc::unbounded_channel();
    let resize = tx.clone();
    let _ = resize.send(AttachCommand::Resize(cols, rows));

    let app_for_loop = app.clone();
    let task_id_for_loop = task_id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        attach_loop(app_for_loop, ws, rx, task_id_for_loop).await;
    });
    *attach = Some(AttachHandle { tx, task: handle });
    Ok(())
}

#[tauri::command]
async fn attach_input(app: AppHandle, data: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let attach = state.attach.lock().await;
    let handle = attach.as_ref().ok_or_else(|| "not attached".to_string())?;
    handle
        .tx
        .send(AttachCommand::Input(data.into_bytes()))
        .map_err(|_| "attach channel closed".to_string())
}

#[tauri::command]
async fn attach_resize(app: AppHandle, cols: u16, rows: u16) -> Result<(), String> {
    let state = app.state::<AppState>();
    let attach = state.attach.lock().await;
    let handle = attach.as_ref().ok_or_else(|| "not attached".to_string())?;
    handle
        .tx
        .send(AttachCommand::Resize(cols, rows))
        .map_err(|_| "attach channel closed".to_string())
}

#[tauri::command]
async fn attach_close(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut attach = state.attach.lock().await;
    if let Some(handle) = attach.take() {
        let _ = handle.tx.send(AttachCommand::Close);
        handle.task.abort();
    }
    Ok(())
}
