const ACCOUNT: &str = "sync-token";
const E2E_ACCOUNT: &str = "sync-e2e-key";

#[cfg(not(target_os = "android"))]
mod platform {
    use keyring::{Entry, Error};

    const SERVICE: &str = "au-outline";

    fn entry_for(account: &str) -> Result<Entry, String> {
        Entry::new(SERVICE, account).map_err(|e| format!("keychain unavailable: {e}"))
    }

    pub fn read(account: &str) -> Result<Option<String>, String> {
        match entry_for(account)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("keychain read failed: {e}")),
        }
    }

    pub fn write(account: &str, value: &str) -> Result<(), String> {
        entry_for(account)?
            .set_password(value)
            .map_err(|e| format!("keychain write failed: {e}"))
    }

    pub fn delete(account: &str) -> Result<(), String> {
        match entry_for(account)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("keychain delete failed: {e}")),
        }
    }
}

#[cfg(target_os = "android")]
mod platform {
    pub fn read(account: &str) -> Result<Option<String>, String> {
        crate::android::secret_read(account).map_err(|e| format!("keychain read failed: {e}"))
    }

    pub fn write(account: &str, value: &str) -> Result<(), String> {
        crate::android::secret_write(account, value)
            .map_err(|e| format!("keychain write failed: {e}"))
    }

    pub fn delete(account: &str) -> Result<(), String> {
        crate::android::secret_delete(account).map_err(|e| format!("keychain delete failed: {e}"))
    }
}

#[tauri::command]
pub fn sync_token_read() -> Result<Option<String>, String> {
    platform::read(ACCOUNT)
}

#[tauri::command]
pub fn sync_token_write(token: String) -> Result<(), String> {
    if token.is_empty() {
        return Err("sync token is empty".into());
    }
    platform::write(ACCOUNT, &token)
}

#[tauri::command]
pub fn sync_token_delete() -> Result<(), String> {
    platform::delete(ACCOUNT)
}

#[tauri::command]
pub fn sync_e2e_key_read() -> Result<Option<String>, String> {
    platform::read(E2E_ACCOUNT)
}

#[tauri::command]
pub fn sync_e2e_key_write(key: String) -> Result<(), String> {
    if key.is_empty() {
        return Err("encryption key is empty".into());
    }
    platform::write(E2E_ACCOUNT, &key)
}

#[tauri::command]
pub fn sync_e2e_key_delete() -> Result<(), String> {
    platform::delete(E2E_ACCOUNT)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use keyring::{Entry, Error};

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
