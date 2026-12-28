use keyring::{Entry, Error};

const SERVICE: &str = "au-outline";
const ACCOUNT: &str = "sync-token";
const E2E_ACCOUNT: &str = "sync-e2e-key";

fn entry_for(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|e| format!("keychain unavailable: {e}"))
}

fn entry() -> Result<Entry, String> {
    entry_for(ACCOUNT)
}

#[tauri::command]
pub fn sync_token_read() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("keychain read failed: {e}")),
    }
}

#[tauri::command]
pub fn sync_token_write(token: String) -> Result<(), String> {
    if token.is_empty() {
        return Err("sync token is empty".into());
    }
    entry()?
        .set_password(&token)
        .map_err(|e| format!("keychain write failed: {e}"))
}

#[tauri::command]
pub fn sync_token_delete() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("keychain delete failed: {e}")),
    }
}

#[tauri::command]
pub fn sync_e2e_key_read() -> Result<Option<String>, String> {
    match entry_for(E2E_ACCOUNT)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("keychain read failed: {e}")),
    }
}

#[tauri::command]
pub fn sync_e2e_key_write(key: String) -> Result<(), String> {
    if key.is_empty() {
        return Err("encryption key is empty".into());
    }
    entry_for(E2E_ACCOUNT)?
        .set_password(&key)
        .map_err(|e| format!("keychain write failed: {e}"))
}

#[tauri::command]
pub fn sync_e2e_key_delete() -> Result<(), String> {
    match entry_for(E2E_ACCOUNT)?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("keychain delete failed: {e}")),
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn keychain_roundtrip_without_touching_the_real_entry() {
        let service = format!("au-outline-selftest-{}", std::process::id());
        let e = Entry::new(&service, "token").unwrap();
        e.set_password("secret").unwrap();
        assert_eq!(e.get_password().unwrap(), "secret");
        e.delete_credential().unwrap();
        assert!(matches!(e.get_password(), Err(Error::NoEntry)));
    }
}
