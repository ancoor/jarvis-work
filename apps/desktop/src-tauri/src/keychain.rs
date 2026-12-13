//! OS keychain master key (spec 5.11, 12.6). Windows Credential Manager via the
//! `keyring` crate; macOS Keychain on mac. The 32-byte master key is created on
//! first run and never leaves the machine; it is handed to the API sidecar as
//! hex through an environment variable, and to the webview only on request so
//! the UI never needs it. @jarvis/secrets wraps every per-secret data key with it.

use keyring::Entry;
use rand::RngCore;

const SERVICE: &str = "jarvis";
const ACCOUNT: &str = "master-key";

/// Returns the 32-byte master key as lowercase hex, creating it on first run.
pub fn get_or_create_master_key_hex() -> Result<String, String> {
    let entry = Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("keychain open: {e}"))?;
    match entry.get_password() {
        Ok(hex) if is_valid_key_hex(&hex) => Ok(hex),
        Ok(_) => Err("stored master key is malformed; refusing to overwrite".into()),
        Err(keyring::Error::NoEntry) => {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            let hex = hex_encode(&key);
            entry
                .set_password(&hex)
                .map_err(|e| format!("keychain write: {e}"))?;
            Ok(hex)
        }
        Err(e) => Err(format!("keychain read: {e}")),
    }
}

/// Generates a fresh random API token (hex). The sidecar requires it on every
/// request; the webview reads it from the shell, never from disk.
pub fn new_api_token() -> String {
    let mut buf = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut buf);
    hex_encode(&buf)
}

fn is_valid_key_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// A 32-hex-character secret kept in the OS keychain under `account`, created on first use. Used for the
/// local database logins of an installed copy. Hex only, so it is safe in a URL and a SQL literal.
pub fn get_or_create_hex_secret(account: &str) -> Result<String, String> {
    let entry = Entry::new(SERVICE, account).map_err(|e| format!("keychain open: {e}"))?;
    match entry.get_password() {
        Ok(v) if v.len() == 32 && v.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) => Ok(v),
        Ok(_) => Err(format!("stored secret {account} is malformed; refusing to overwrite")),
        Err(keyring::Error::NoEntry) => {
            let mut key = [0u8; 16];
            rand::thread_rng().fill_bytes(&mut key);
            let hex = hex_encode(&key);
            entry.set_password(&hex).map_err(|e| format!("keychain write: {e}"))?;
            Ok(hex)
        }
        Err(e) => Err(format!("keychain read: {e}")),
    }
}

/// Service and account of the master key. One entry per OS user: the installed app, a source checkout's desktop
/// build, and a reinstall all read this same entry, so settings encrypted by one open in the others.
#[allow(dead_code)]
pub const MASTER_KEY_SERVICE: &str = SERVICE;
pub const MASTER_KEY_ACCOUNT: &str = ACCOUNT;

/// Any string kept under `account` (adopted logins can be any characters). None when there is no entry.
pub fn get_secret(account: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE, account).map_err(|e| format!("keychain open: {e}"))?;
    match entry.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("keychain read: {e}")),
    }
}

pub fn set_secret(account: &str, value: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE, account).map_err(|e| format!("keychain open: {e}"))?;
    entry.set_password(value).map_err(|e| format!("keychain write: {e}"))
}

/// Deletes an entry. Ok(true) when it existed, Ok(false) when there was nothing to delete.
pub fn delete_secret(account: &str) -> Result<bool, String> {
    let entry = Entry::new(SERVICE, account).map_err(|e| format!("keychain open: {e}"))?;
    match entry.delete_credential() {
        Ok(()) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(format!("keychain delete: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_master_key_lives_in_one_well_known_entry() {
        // The installed copy, a reinstall and a source checkout's desktop build all read this entry.
        assert_eq!((MASTER_KEY_SERVICE, MASTER_KEY_ACCOUNT), ("jarvis", "master-key"));
        assert!(is_valid_key_hex(&"ab".repeat(32)));
        assert!(!is_valid_key_hex("short"));
    }
}
