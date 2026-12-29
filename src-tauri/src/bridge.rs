#![cfg_attr(target_os = "android", allow(dead_code))]

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::files::DataDir;

const BRIDGE_FILE: &str = "mcp-bridge.json";
const LOCK_LEASE_MS: u64 = 30_000;
const MAX_HTTP_HEADER: usize = 64 * 1024;
const MAX_HTTP_BODY: usize = 8 * 1024 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), now_ms()));
    let mut file = File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    file.write_all(bytes)
        .map_err(|e| format!("write {}: {e}", tmp.display()))?;
    file.sync_all()
        .map_err(|e| format!("sync {}: {e}", tmp.display()))?;
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename {}: {e}", path.display())
    })
}

struct BridgeInner {
    app: AppHandle,
    data_dir: PathBuf,
    token: String,
    port: u16,
    app_version: String,
    enabled: AtomicBool,
    pending: Mutex<HashMap<String, mpsc::Sender<String>>>,
}

#[derive(Clone)]
pub struct McpBridge {
    inner: Arc<BridgeInner>,
}

impl McpBridge {
    pub fn start(app: AppHandle, data_dir: PathBuf) -> Result<Self, String> {
        let listener =
            TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("bind mcp bridge: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("bridge local addr: {e}"))?
            .port();
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let inner = Arc::new(BridgeInner {
            app,
            data_dir,
            token,
            port,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            enabled: AtomicBool::new(true),
            pending: Mutex::new(HashMap::new()),
        });
        let bridge = Self { inner };
        bridge.write_file()?;
        let thread_inner = bridge.inner.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(stream) => {
                        let nested = thread_inner.clone();
                        std::thread::spawn(move || {
                            let _ = handle_connection(&nested, stream);
                        });
                    }
                    Err(_) => continue,
                }
            }
        });
        Ok(bridge)
    }

    fn file_json(&self) -> String {
        json!({
            "version": 1,
            "port": self.inner.port,
            "token": self.inner.token,
            "pid": std::process::id(),
            "startedAt": now_ms(),
            "appVersion": self.inner.app_version,
        })
        .to_string()
    }

    fn write_file(&self) -> Result<(), String> {
        fs::create_dir_all(&self.inner.data_dir).map_err(|e| format!("create data dir: {e}"))?;
        write_atomic(
            &self.inner.data_dir.join(BRIDGE_FILE),
            self.file_json().as_bytes(),
        )
    }

    fn remove_file(&self) {
        let _ = fs::remove_file(self.inner.data_dir.join(BRIDGE_FILE));
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        self.inner.enabled.store(enabled, Ordering::SeqCst);
        if enabled {
            self.write_file()
        } else {
            self.remove_file();
            Ok(())
        }
    }

    pub fn status(&self) -> Value {
        let enabled = self.inner.enabled.load(Ordering::SeqCst);
        let path = self.inner.data_dir.join(BRIDGE_FILE);
        json!({
            "enabled": enabled,
            "running": enabled,
            "port": self.inner.port,
            "path": path.to_string_lossy(),
            "url": format!("http://127.0.0.1:{}", self.inner.port),
            "version": self.inner.app_version,
        })
    }

    pub fn respond(&self, id: &str, response_json: String) {
        if let Some(tx) = self
            .inner
            .pending
            .lock()
            .ok()
            .and_then(|mut map| map.remove(id))
        {
            let _ = tx.send(response_json);
        }
    }
}

#[tauri::command]
pub fn mcp_bridge_status(state: State<'_, McpBridge>) -> Value {
    state.status()
}

#[tauri::command]
pub fn mcp_sidecar_path() -> String {
    let name = if cfg!(windows) {
        "au-outline-mcp.exe"
    } else {
        "au-outline-mcp"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    name.to_string()
}

#[tauri::command]
pub fn mcp_bridge_set_enabled(enabled: bool, state: State<'_, McpBridge>) -> Result<Value, String> {
    state.set_enabled(enabled)?;
    Ok(state.status())
}

#[tauri::command]
pub fn mcp_bridge_respond(
    id: String,
    response_json: String,
    state: State<'_, McpBridge>,
) -> Result<(), String> {
    state.respond(&id, response_json);
    Ok(())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

type HttpRequestParts = (String, String, HashMap<String, String>, Vec<u8>);

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequestParts, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| format!("read timeout: {e}"))?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos + 4;
        }
        if buf.len() > MAX_HTTP_HEADER {
            return Err("headers too large".into());
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err("connection closed before headers".into()),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) => return Err(format!("read headers: {e}")),
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or("missing request line")?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or("missing method")?.to_string();
    let path = parts.next().ok_or("missing path")?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_HTTP_BODY {
        return Err("body too large".into());
    }
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_length {
        let remaining = content_length - body.len();
        let want = remaining.min(chunk.len());
        match stream.read(&mut chunk[..want]) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(e) => return Err(format!("read body: {e}")),
        }
    }
    body.truncate(content_length);
    Ok((method, path, headers, body))
}

fn write_http_response(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn request_token(headers: &HashMap<String, String>) -> Option<&str> {
    if let Some(token) = headers.get("x-au-bridge-token") {
        return Some(token.as_str());
    }
    headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
}

fn handle_connection(inner: &Arc<BridgeInner>, mut stream: TcpStream) -> Result<(), String> {
    let (method, path, headers, body) = read_http_request(&mut stream)?;
    if !inner.enabled.load(Ordering::SeqCst) {
        write_http_response(
            &mut stream,
            503,
            "Service Unavailable",
            &json!({"ok": false, "error": {"code": "bridge_unavailable", "message": "Bridge disabled in Settings"}}).to_string(),
        );
        return Ok(());
    }
    let token = request_token(&headers).unwrap_or("");
    if !constant_time_eq(token.as_bytes(), inner.token.as_bytes()) {
        write_http_response(
            &mut stream,
            401,
            "Unauthorized",
            &json!({"ok": false, "error": {"code": "bridge_unavailable", "message": "Invalid bridge token"}}).to_string(),
        );
        return Ok(());
    }
    if method == "GET" && path == "/health" {
        write_http_response(
            &mut stream,
            200,
            "OK",
            &json!({"ok": true, "version": inner.app_version}).to_string(),
        );
        return Ok(());
    }
    if method != "POST" || path != "/op" {
        write_http_response(
            &mut stream,
            404,
            "Not Found",
            &json!({"ok": false, "error": {"code": "storage_error", "message": "Not found"}})
                .to_string(),
        );
        return Ok(());
    }
    let payload: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            write_http_response(
                &mut stream,
                400,
                "Bad Request",
                &json!({"ok": false, "error": {"code": "invalid_argument", "message": "Invalid JSON body"}}).to_string(),
            );
            return Ok(());
        }
    };
    let operation = payload
        .get("operation")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if operation.is_empty() {
        write_http_response(
            &mut stream,
            400,
            "Bad Request",
            &json!({"ok": false, "error": {"code": "invalid_argument", "message": "Missing operation"}}).to_string(),
        );
        return Ok(());
    }
    let args = payload.get("args").cloned().unwrap_or_else(|| json!({}));
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel::<String>();
    inner
        .pending
        .lock()
        .map_err(|_| "pending lock poisoned".to_string())?
        .insert(id.clone(), tx);
    let event = json!({"id": id, "operation": operation, "args": args});
    if let Err(error) = inner.app.emit("mcp_bridge_request", event) {
        if let Ok(mut map) = inner.pending.lock() {
            map.remove(&id);
        }
        write_http_response(
            &mut stream,
            500,
            "Internal Server Error",
            &json!({"ok": false, "error": {"code": "storage_error", "message": format!("emit failed: {error}")}}).to_string(),
        );
        return Ok(());
    }
    match rx.recv_timeout(Duration::from_secs(30)) {
        Ok(response) => write_http_response(&mut stream, 200, "OK", &response),
        Err(_) => {
            if let Ok(mut map) = inner.pending.lock() {
                map.remove(&id);
            }
            write_http_response(
                &mut stream,
                504,
                "Gateway Timeout",
                &json!({"ok": false, "error": {"code": "bridge_unavailable", "message": "App did not answer the bridge request"}}).to_string(),
            );
        }
    }
    Ok(())
}

// ---- app outline lock -------------------------------------------------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OutlineLockFile {
    version: u8,
    outline_id: String,
    owner: String,
    pid: u32,
    token: String,
    acquired_at: u64,
    heartbeat_at: u64,
    expires_at: u64,
}

#[derive(Default)]
pub struct AppOutlineLock {
    current: Mutex<Option<(String, String)>>,
}

fn valid_outline_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn lock_path(data_dir: &Path, id: &str) -> PathBuf {
    data_dir.join("outlines").join(id).join("outline.lock")
}

fn read_lock(path: &Path) -> Option<OutlineLockFile> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice::<OutlineLockFile>(&bytes).ok()
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        false
    } else {
        unsafe {
            CloseHandle(handle);
        }
        true
    }
}

#[cfg(not(windows))]
fn process_alive(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn lock_is_stale(lock: &OutlineLockFile, now: u64) -> bool {
    if lock.expires_at <= now {
        return true;
    }
    if lock.pid == std::process::id() {
        return false;
    }
    !process_alive(lock.pid)
}

#[tauri::command]
pub fn outline_lock_acquire(
    id: String,
    dir: State<'_, DataDir>,
    state: State<'_, AppOutlineLock>,
) -> Result<(), String> {
    if !valid_outline_id(&id) {
        return Err("invalid outline id".into());
    }
    let outline_dir = dir.0.join("outlines").join(&id);
    if !outline_dir.is_dir() {
        return Err(format!("outline not found: {id}"));
    }
    let path = lock_path(&dir.0, &id);
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let deadline = now_ms() + 5_000;
    loop {
        let now = now_ms();
        let lock = OutlineLockFile {
            version: 1,
            outline_id: id.clone(),
            owner: "app".into(),
            pid: std::process::id(),
            token: token.clone(),
            acquired_at: now,
            heartbeat_at: now,
            expires_at: now + LOCK_LEASE_MS,
        };
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                let json = serde_json::to_string(&lock).map_err(|e| e.to_string())?;
                file.write_all(json.as_bytes())
                    .map_err(|e| format!("write lock: {e}"))?;
                file.sync_all().map_err(|e| format!("sync lock: {e}"))?;
                if let Ok(mut cur) = state.current.lock() {
                    *cur = Some((id.clone(), token.clone()));
                }
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let existing = read_lock(&path);
                if existing
                    .as_ref()
                    .map(|l| lock_is_stale(l, now))
                    .unwrap_or(true)
                {
                    let _ = fs::remove_file(&path);
                    continue;
                }
                if now >= deadline {
                    let owner = existing
                        .as_ref()
                        .map(|l| format!("{} pid {}", l.owner, l.pid))
                        .unwrap_or_else(|| "another process".into());
                    return Err(format!("outline_in_use: {owner}"));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => return Err(format!("create lock: {error}")),
        }
    }
}

#[tauri::command]
pub fn outline_lock_heartbeat(
    id: String,
    dir: State<'_, DataDir>,
    state: State<'_, AppOutlineLock>,
) -> Result<(), String> {
    let (current_id, token) = state
        .current
        .lock()
        .map_err(|_| "lock state poisoned".to_string())?
        .clone()
        .ok_or_else(|| "no lock held".to_string())?;
    if current_id != id {
        return Ok(());
    }
    let path = lock_path(&dir.0, &id);
    let now = now_ms();
    let lock = OutlineLockFile {
        version: 1,
        outline_id: id,
        owner: "app".into(),
        pid: std::process::id(),
        token,
        acquired_at: now,
        heartbeat_at: now,
        expires_at: now + LOCK_LEASE_MS,
    };
    let json = serde_json::to_string(&lock).map_err(|e| e.to_string())?;
    write_atomic(&path, json.as_bytes())
}

#[tauri::command]
pub fn outline_lock_release(
    id: String,
    dir: State<'_, DataDir>,
    state: State<'_, AppOutlineLock>,
) -> Result<(), String> {
    let held = state
        .current
        .lock()
        .ok()
        .and_then(|mut cur| cur.take())
        .filter(|(current_id, _)| current_id == &id);
    if let Some((_, token)) = held {
        let path = lock_path(&dir.0, &id);
        if let Some(existing) = read_lock(&path) {
            if existing.token == token {
                let _ = fs::remove_file(path);
            }
        }
    }
    Ok(())
}
