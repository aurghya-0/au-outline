use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use tauri::State;

/// App data directory, managed once during setup.
pub struct DataDir(pub PathBuf);

const HEADER: usize = 8;
const MAX_RECORD: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    snapshot_b64: Option<String>,
    records_b64: Vec<String>,
}

/// Frame an opaque update blob: u32 LE length | u32 LE crc32 | payload.
fn frame(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + HEADER);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&crc32fast::hash(payload).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

/// Parse records until EOF. A truncated or CRC-failing record (torn append on
/// crash) ends the log; every earlier record is kept.
fn parse_log(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + HEADER <= bytes.len() {
        let len = u32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        let crc = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        if len == 0 || len > MAX_RECORD {
            break;
        }
        let start = pos + HEADER;
        let end = start + len;
        if end > bytes.len() {
            break;
        }
        let payload = &bytes[start..end];
        if crc32fast::hash(payload) as usize != crc {
            break;
        }
        out.push(payload.to_vec());
        pos = end;
    }
    out
}

fn outline_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    let valid = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err(format!("invalid outline id: {id}"));
    }
    Ok(data_dir.join("outlines").join(id))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let mut f = File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    f.write_all(bytes)
        .map_err(|e| format!("write {}: {e}", tmp.display()))?;
    f.sync_all()
        .map_err(|e| format!("fsync {}: {e}", tmp.display()))?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("rename {}: {e}", path.display()))?;
    Ok(())
}

#[tauri::command]
pub fn outline_open(id: String, dir: State<'_, DataDir>) -> Result<OpenResult, String> {
    let d = outline_dir(&dir.0, &id)?;
    let snapshot_b64 = match fs::read(d.join("snap.loro")) {
        Ok(bytes) => Some(B64.encode(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("read snapshot: {e}")),
    };
    let records_b64 = match fs::read(d.join("log.bin")) {
        Ok(bytes) => parse_log(&bytes)
            .into_iter()
            .map(|r| B64.encode(r))
            .collect(),
        Err(e) if e.kind() == ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(format!("read log: {e}")),
    };
    Ok(OpenResult {
        snapshot_b64,
        records_b64,
    })
}

#[tauri::command]
pub fn outline_append(
    id: String,
    record_b64: String,
    dir: State<'_, DataDir>,
) -> Result<(), String> {
    let record = B64
        .decode(record_b64)
        .map_err(|e| format!("decode record: {e}"))?;
    if record.is_empty() || record.len() > MAX_RECORD {
        return Err("record size out of range".into());
    }
    let d = outline_dir(&dir.0, &id)?;
    fs::create_dir_all(&d).map_err(|e| format!("create dir: {e}"))?;
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(d.join("log.bin"))
        .map_err(|e| format!("open log: {e}"))?;
    f.write_all(&frame(&record))
        .map_err(|e| format!("append log: {e}"))?;
    f.sync_data().map_err(|e| format!("fsync log: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn outline_compact(
    id: String,
    snapshot_b64: String,
    dir: State<'_, DataDir>,
) -> Result<(), String> {
    let snapshot = B64
        .decode(snapshot_b64)
        .map_err(|e| format!("decode snapshot: {e}"))?;
    let d = outline_dir(&dir.0, &id)?;
    fs::create_dir_all(&d).map_err(|e| format!("create dir: {e}"))?;
    write_atomic(&d.join("snap.loro"), &snapshot)?;
    // Replaying the leftover log over the new snapshot is idempotent, so a crash
    // before this truncate loses nothing.
    write_atomic(&d.join("log.bin"), &[])?;
    Ok(())
}

#[tauri::command]
pub fn outline_delete(id: String, dir: State<'_, DataDir>) -> Result<(), String> {
    let d = outline_dir(&dir.0, &id)?;
    match fs::remove_dir_all(&d) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("delete outline: {e}")),
    }
}

#[tauri::command]
pub fn outline_trash(id: String, dir: State<'_, DataDir>) -> Result<String, String> {
    let d = outline_dir(&dir.0, &id)?;
    if !d.is_dir() {
        return Err(format!("outline not found: {id}"));
    }
    let trash = dir.0.join("trash");
    fs::create_dir_all(&trash).map_err(|e| format!("create trash: {e}"))?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let name = format!("{id}-{millis}-{}", std::process::id());
    fs::rename(&d, trash.join(&name)).map_err(|e| format!("trash outline: {e}"))?;
    Ok(format!("trash/{name}"))
}

#[tauri::command]
pub fn index_read(dir: State<'_, DataDir>) -> Result<Option<String>, String> {
    match fs::read_to_string(dir.0.join("index.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read index: {e}")),
    }
}

#[tauri::command]
pub fn index_write(json: String, dir: State<'_, DataDir>) -> Result<(), String> {
    fs::create_dir_all(&dir.0).map_err(|e| format!("create data dir: {e}"))?;
    write_atomic(&dir.0.join("index.json"), json.as_bytes())
}

#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return crate::android::write_uri(&path, &B64.encode(contents.as_bytes()));
    }
    fs::write(&path, contents).map_err(|e| format!("write {path}: {e}"))
}

/// Human-readable file name for paths returned by the open dialog. Android
/// Storage Access Framework URIs expose it through OpenableColumns.
#[tauri::command]
pub fn file_display_name(path: String) -> String {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        if let Ok(name) = crate::android::display_name(&path) {
            if !name.is_empty() {
                return name;
            }
        }
    }
    let without_suffix = path.split(['?', '#']).next().unwrap_or(&path);
    let name = without_suffix
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(without_suffix);
    name.to_string()
}

const MAX_IMPORT_FILE_BYTES: u64 = 5 * 1024 * 1024;

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        let encoded = crate::android::read_uri(&path)?;
        let bytes = B64
            .decode(encoded)
            .map_err(|e| format!("read {path}: {e}"))?;
        if bytes.len() as u64 > MAX_IMPORT_FILE_BYTES {
            return Err("import file is too large (limit 5 MB)".into());
        }
        return String::from_utf8(bytes).map_err(|e| format!("read {path}: {e}"));
    }
    let meta = fs::metadata(&path).map_err(|e| format!("read {path}: {e}"))?;
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err("import file is too large (limit 5 MB)".into());
    }
    fs::read_to_string(&path).map_err(|e| format!("read {path}: {e}"))
}

#[tauri::command]
pub fn settings_read(dir: State<'_, DataDir>) -> Result<Option<String>, String> {
    match fs::read_to_string(dir.0.join("settings.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read settings: {e}")),
    }
}

#[tauri::command]
pub fn settings_write(json: String, dir: State<'_, DataDir>) -> Result<(), String> {
    fs::create_dir_all(&dir.0).map_err(|e| format!("create data dir: {e}"))?;
    write_atomic(&dir.0.join("settings.json"), json.as_bytes())
}

#[tauri::command]
pub fn outline_history_read(id: String, dir: State<'_, DataDir>) -> Result<Option<String>, String> {
    let d = outline_dir(&dir.0, &id)?;
    match fs::read_to_string(d.join("history.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read history: {e}")),
    }
}

#[tauri::command]
pub fn outline_history_write(
    id: String,
    json: String,
    dir: State<'_, DataDir>,
) -> Result<(), String> {
    let d = outline_dir(&dir.0, &id)?;
    fs::create_dir_all(&d).map_err(|e| format!("create outline dir: {e}"))?;
    write_atomic(&d.join("history.json"), json.as_bytes())
}

#[tauri::command]
pub fn outline_sync_read(id: String, dir: State<'_, DataDir>) -> Result<Option<String>, String> {
    let d = outline_dir(&dir.0, &id)?;
    match fs::read_to_string(d.join("sync.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read sync state: {e}")),
    }
}

#[tauri::command]
pub fn outline_sync_write(id: String, json: String, dir: State<'_, DataDir>) -> Result<(), String> {
    let d = outline_dir(&dir.0, &id)?;
    fs::create_dir_all(&d).map_err(|e| format!("create outline dir: {e}"))?;
    write_atomic(&d.join("sync.json"), json.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("au-outline-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_text_files_with_size_limit() {
        let dir = tmp_dir("read-text");
        let path = dir.join("note.md");
        fs::write(&path, "- hello").unwrap();
        assert_eq!(
            read_text_file(path.to_string_lossy().into_owned()).unwrap(),
            "- hello"
        );
        let missing = dir.join("missing.md");
        assert!(read_text_file(missing.to_string_lossy().into_owned()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn frames_roundtrip_in_order() {
        let mut log = Vec::new();
        for p in [b"one".to_vec(), b"".to_vec(), vec![7u8; 5000]] {
            if p.is_empty() {
                continue;
            }
            log.extend(frame(&p));
        }
        assert_eq!(parse_log(&log), vec![b"one".to_vec(), vec![7u8; 5000]]);
    }

    #[test]
    fn torn_tail_and_bad_crc_stop_the_log() {
        let a = frame(b"first");
        let b = frame(b"second");
        // truncated second record
        let mut torn = a.clone();
        torn.extend(&b[..b.len() - 2]);
        assert_eq!(parse_log(&torn), vec![b"first".to_vec()]);

        // corrupted payload in second record
        let mut corrupt = a.clone();
        corrupt.extend(&b);
        let n = corrupt.len();
        corrupt[n - 2] ^= 0xff;
        assert_eq!(parse_log(&corrupt), vec![b"first".to_vec()]);

        // garbage tail after a valid record
        let mut garbage = a.clone();
        garbage.extend([0xff, 0x00, 0x01]);
        assert_eq!(parse_log(&garbage), vec![b"first".to_vec()]);
    }

    #[test]
    fn parses_shared_mcp_fixture_log() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/fixtures/mcp-storage/log.bin"
        );
        let bytes = fs::read(path).unwrap();
        assert_eq!(
            parse_log(&bytes),
            vec![b"hello".to_vec(), vec![0u8, 1, 2, 255]]
        );
    }

    #[test]
    fn rejects_bad_outline_ids() {
        assert!(outline_dir(Path::new("."), "../escape").is_err());
        assert!(outline_dir(Path::new("."), "").is_err());
        assert!(outline_dir(Path::new("."), "a/b").is_err());
        assert!(outline_dir(Path::new("."), "019a-bc_12").is_ok());
    }

    #[test]
    fn sync_state_and_settings_roundtrip() {
        let dir = tmp_dir("settings");
        let d = outline_dir(&dir, "o-1").unwrap();
        fs::create_dir_all(&d).unwrap();
        assert!(!d.join("sync.json").exists());
        write_atomic(&d.join("sync.json"), b"{\"deviceId\":\"d\"}").unwrap();
        assert_eq!(
            fs::read_to_string(d.join("sync.json")).unwrap(),
            "{\"deviceId\":\"d\"}"
        );
        write_atomic(&dir.join("settings.json"), b"{}").unwrap();
        assert_eq!(fs::read_to_string(dir.join("settings.json")).unwrap(), "{}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn append_open_compact_flow() {
        let dir = tmp_dir("flow");
        let state = DataDir(dir.clone());
        // simulate commands by calling inner logic through State is awkward; use helper fns directly
        let d = outline_dir(&state.0, "out-1").unwrap();
        fs::create_dir_all(&d).unwrap();
        let mut log = Vec::new();
        log.extend(frame(b"rec1"));
        log.extend(frame(b"rec2"));
        fs::write(d.join("log.bin"), &log).unwrap();
        let records = parse_log(&fs::read(d.join("log.bin")).unwrap());
        assert_eq!(records, vec![b"rec1".to_vec(), b"rec2".to_vec()]);

        write_atomic(&d.join("snap.loro"), b"snap").unwrap();
        write_atomic(&d.join("log.bin"), &[]).unwrap();
        assert_eq!(fs::read(d.join("snap.loro")).unwrap(), b"snap");
        assert!(fs::read(d.join("log.bin")).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
